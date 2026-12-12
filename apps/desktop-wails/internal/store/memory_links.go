package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"golang.org/x/text/unicode/norm"
)

// Keep the path rules in sync with @botvis/contracts/memory-topics.
func normalizeMemoryTopic(topic string) (string, error) {
	path := norm.NFKC.String(topic)
	parts := strings.Split(path, "/")
	if len(parts) > 4 || strings.ContainsAny(path, "\\\u2028\u2029") || strings.IndexFunc(path, unicode.IsControl) >= 0 {
		return "", domain.NewValidationError("invalid memory topic path")
	}
	for i, part := range parts {
		part = strings.TrimFunc(part, func(r rune) bool { return unicode.IsSpace(r) || r == '\ufeff' })
		if part == "" || part == "." || part == ".." || utf8.RuneCountInString(part) > 48 {
			return "", domain.NewValidationError("invalid memory topic segment")
		}
		parts[i] = part
	}
	return strings.Join(parts, "/"), nil
}

func ClearMemoryLinksTx(ctx context.Context, tx *sql.Tx, memoryID string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM memory_topic_links WHERE memory_id = ?", memoryID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM memory_entity_links WHERE memory_id = ?", memoryID)
	return err
}

// A missing array keeps links from newer clients. An explicit empty array clears them.
func SyncMemoryLinksTx(ctx context.Context, tx *sql.Tx, m *domain.BotMemoryEntry) error {
	if m.Status != "" && m.Status != "active" {
		m.Topics, m.LinkedEntityIDs = []string{}, []string{}
		return ClearMemoryLinksTx(ctx, tx, m.ID)
	}
	if m.Topics != nil {
		if len(m.Topics) > 12 {
			return domain.NewValidationError("at most 12 memory topics are allowed")
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM memory_topic_links WHERE memory_id = ?", m.ID); err != nil {
			return err
		}
		for _, topic := range m.Topics {
			path, err := normalizeMemoryTopic(topic)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO memory_topic_links (memory_id, topic, created_at) VALUES (?, ?, ?)", m.ID, path, m.UpdatedAt); err != nil {
				return err
			}
		}
	}
	if m.LinkedEntityIDs != nil {
		if err := syncMemoryEntitiesTx(ctx, tx, m); err != nil {
			return err
		}
	}
	saved, err := ScanBotMemory(tx.QueryRowContext(ctx, SelectBotMemories+" WHERE id = ?", m.ID))
	if err != nil {
		return err
	}
	*m = saved
	return nil
}

func syncMemoryEntitiesTx(ctx context.Context, tx *sql.Tx, m *domain.BotMemoryEntry) error {
	ids := make([]string, len(m.LinkedEntityIDs))
	for i, raw := range m.LinkedEntityIDs {
		ids[i] = strings.TrimSpace(raw)
		if ids[i] == "" {
			return domain.NewValidationError("linkedEntityIds must contain non-empty entity IDs")
		}
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM memory_entity_links WHERE memory_id = ?
		AND entity_id NOT IN (SELECT value FROM json_each(?))`, m.ID, string(raw)); err != nil || len(ids) == 0 {
		return err
	}

	// A standalone Go database has no ontology. Preserve its IDs across export and restore.
	hasOntology, err := HasOntologyEntities(ctx, tx)
	if err != nil {
		return err
	}
	if hasOntology {
		var invalid bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM json_each(?) AS requested
			WHERE NOT EXISTS (SELECT 1 FROM memory_entity_links WHERE memory_id = ? AND entity_id = requested.value)
			AND NOT EXISTS (SELECT 1 FROM ontology_entities WHERE id = requested.value
				AND owner_id = (SELECT owner_id FROM bot_memories WHERE id = ?)
				AND (status = 'active' OR EXISTS (SELECT 1 FROM memory_entity_links
					WHERE memory_id = ? AND entity_id = requested.value))))`,
			string(raw), m.ID, m.ID, m.SupersedesMemoryID).Scan(&invalid); err != nil {
			return err
		}
		if invalid {
			return domain.NewValidationError("linked entity not found or inactive")
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO memory_entity_links (memory_id, entity_id, role, created_at)
		SELECT ?, value, COALESCE((SELECT role FROM memory_entity_links WHERE memory_id = ? AND entity_id = value), 'subject'), ?
		FROM json_each(?)`, m.ID, m.SupersedesMemoryID, m.UpdatedAt, string(raw))
	return err
}

func HasOntologyEntities(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}) (bool, error) {
	var exists bool
	err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ontology_entities')").Scan(&exists)
	return exists, err
}
