package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"golang.org/x/text/unicode/norm"
)

const memoryLinkColumns = `(SELECT json_group_array(topic ORDER BY rowid)
		FROM memory_topic_links WHERE memory_id = bot_memories.id AND bot_memories.status = 'active'),
	(SELECT json_group_array(entity_id ORDER BY rowid)
		FROM memory_entity_links WHERE memory_id = bot_memories.id AND bot_memories.status = 'active')`

const memoryColumns = `id, COALESCE(bot_id, ''), owner_id, scope, project_id, task_id, conversation_id,
	COALESCE(NULLIF(category, ''), 'fact'), recall_mode, COALESCE(summary, ''), source_ref,
	content_ref, COALESCE(content, ''), COALESCE(created_by, ''), user_locked,
	COALESCE(NULLIF(status, ''), 'active'), supersedes_memory_id, created_at, updated_at, ` + memoryLinkColumns

const SelectBotMemories = "SELECT " + memoryColumns + " FROM bot_memories"

func ScanBotMemory(row interface{ Scan(...any) error }, extra ...any) (domain.BotMemoryEntry, error) {
	var m domain.BotMemoryEntry
	var topics, entities []byte
	fields := []any{
		&m.ID, &m.BotID, &m.OwnerID, &m.Scope, &m.ProjectID, &m.TaskID, &m.ConversationID,
		&m.Category, &m.RecallMode, &m.Summary, &m.SourceRef, &m.ContentRef, &m.Content,
		&m.CreatedBy, &m.UserLocked, &m.Status, &m.SupersedesMemoryID, &m.CreatedAt, &m.UpdatedAt,
		&topics, &entities,
	}
	if err := row.Scan(append(fields, extra...)...); err != nil {
		return m, err
	}
	if err := json.Unmarshal(topics, &m.Topics); err != nil {
		return m, err
	}
	err := json.Unmarshal(entities, &m.LinkedEntityIDs)
	return m, err
}

var recallTokens = regexp.MustCompile(`[\p{Han}\p{Hiragana}\p{Katakana}]+|[\p{Latin}\p{N}]+`)

func recallTerms(message string) []any {
	const stop = " the an and or to of is in on at my me for from with use can how do you your are was it this that please help check show tell about what we our project bot hello hi thanks status now should have has 帮我 我们 请问 怎样 怎么 如何 什么 这个 一下 可以 需要 使用 记住 项目 相关 你好 今天 进行 "
	seen := make(map[string]bool)
	var terms []any
	add := func(term string) {
		if !seen[term] && !strings.Contains(stop, " "+term+" ") {
			terms = append(terms, term)
			seen[term] = true
		}
	}
	for _, token := range recallTokens.FindAllString(strings.ToLower(norm.NFKC.String(message)), 128) {
		if len(terms) >= 32 {
			break
		}
		runes := []rune(token)
		if len(runes) < 2 {
			continue
		}
		if unicode.In(runes[0], unicode.Han, unicode.Hiragana, unicode.Katakana) {
			for i := 1; i < len(runes) && len(terms) < 32; i++ {
				add(string(runes[i-1 : i+1]))
			}
		} else {
			add(token)
		}
	}
	return terms
}

// RecallMemories is the standalone fallback for both chat and scheduled tasks.
func RecallMemories(ctx context.Context, db interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, input domain.AssembleContextInput) ([]domain.BotMemoryEntry, error) {
	const priority = `CASE
		WHEN user_locked = 1 AND category = 'constraint' THEN 4
		WHEN recall_mode = 'on_demand' THEN 1
		WHEN user_locked = 1 OR category = 'constraint' THEN 3
		WHEN recall_mode = 'always' OR category = 'preference' THEN 2
		ELSE 1 END`
	terms := recallTerms(input.UserMessage)
	score := "0"
	if len(terms) > 0 {
		const hit = `(instr(lower(COALESCE(summary, '') || ' ' || COALESCE(content, content_ref)), ?) > 0)`
		const topicHit = `instr(lower(topic), ?) > 0`
		score = hit + strings.Repeat(" + "+hit, len(terms)-1) +
			` + EXISTS(SELECT 1 FROM memory_topic_links WHERE memory_id = bot_memories.id AND (` +
			topicHit + strings.Repeat(" OR "+topicHit, len(terms)-1) + "))"
		terms = append(terms, terms...)
	}
	query := `SELECT ` + memoryColumns + `, priority FROM (
		SELECT *, ` + priority + ` AS priority, ` + score + ` AS score
		FROM bot_memories WHERE bot_id = ? AND status = 'active'
		AND (scope IN ('bot','global') OR (scope = 'project' AND project_id = ?)
			OR (scope = 'conversation' AND conversation_id = ?) OR (scope = 'task' AND task_id = ?))
	) AS bot_memories WHERE priority > 1 OR score > 0
	ORDER BY priority DESC, CASE WHEN priority = 1 THEN score END DESC, updated_at DESC, id`
	args := append(terms, input.BotID, input.ProjectID, input.ConversationID, input.TaskID)
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []domain.BotMemoryEntry
	seen := make(map[string]bool)
	slots, budget := 4, 1400
	for rows.Next() {
		var rank int
		m, err := ScanBotMemory(rows, &rank)
		if err != nil {
			return nil, err
		}
		body := strings.TrimSpace(nonEmptyStr(m.Content, nonEmptyStr(m.Summary, m.ContentRef)))
		if body == "" || seen[body] {
			continue
		}
		if rank == 1 {
			size := utf8.RuneCountInString(body)
			if size > budget {
				continue
			}
			slots--
			budget -= size
		}
		seen[body] = true
		result = append(result, m)
		if slots == 0 || budget == 0 {
			break
		}
	}
	return result, rows.Err()
}
