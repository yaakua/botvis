package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

// AssetMirror maintains human-readable JSON/Markdown mirrors of bots, memories, and skills
// under <DataDir>/assets/ so user knowledge survives software upgrades and can rebuild SQLite.
type AssetMirror struct {
	assetsDir string
}

// NewAssetMirror constructs an AssetMirror rooted at assetsDir (no-op if empty).
func NewAssetMirror(assetsDir string) *AssetMirror {
	return &AssetMirror{assetsDir: strings.TrimSpace(assetsDir)}
}

// BaseDir returns the root assets directory path.
func (m *AssetMirror) BaseDir() string {
	if m == nil {
		return ""
	}
	return m.assetsDir
}

func (m *AssetMirror) enabled() bool {
	return m != nil && m.assetsDir != ""
}

func safeFileSegment(raw string) string {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return "unknown"
	}
	var b strings.Builder
	for _, r := range cleaned {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	out := strings.Trim(b.String(), ".")
	if out == "" {
		return "item"
	}
	return out
}

// SyncBot writes a readable JSON file to assets/bots/<id>.json.
func (m *AssetMirror) SyncBot(bot domain.BotProfile) error {
	if !m.enabled() || strings.TrimSpace(bot.ID) == "" {
		return nil
	}
	dir := filepath.Join(m.assetsDir, "bots")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create bots asset dir: %w", err)
	}
	raw, err := json.MarshalIndent(bot, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal bot asset: %w", err)
	}
	target := filepath.Join(dir, safeFileSegment(bot.ID)+".json")
	return writeFileAtomic(target, append(raw, '\n'), 0o600)
}

// DeleteBot removes the mirrored file for botID.
func (m *AssetMirror) DeleteBot(botID string) error {
	if !m.enabled() || strings.TrimSpace(botID) == "" {
		return nil
	}
	target := filepath.Join(m.assetsDir, "bots", safeFileSegment(botID)+".json")
	if err := os.Remove(target); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// SyncMemory writes a readable JSON + Markdown mirror to assets/memories/<botId>/<scope>/<id>.json & .md.
func (m *AssetMirror) SyncMemory(mem domain.BotMemoryEntry) error {
	if !m.enabled() || strings.TrimSpace(mem.ID) == "" || strings.TrimSpace(mem.BotID) == "" {
		return nil
	}
	scope := strings.TrimSpace(mem.Scope)
	if scope == "" || scope == "global" {
		scope = "bot"
	}
	dir := filepath.Join(m.assetsDir, "memories", safeFileSegment(mem.BotID), safeFileSegment(scope))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create memory asset dir: %w", err)
	}
	raw, err := json.MarshalIndent(mem, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal memory asset: %w", err)
	}
	base := filepath.Join(dir, safeFileSegment(mem.ID))
	if err := writeFileAtomic(base+".json", append(raw, '\n'), 0o600); err != nil {
		return err
	}
	md := fmt.Sprintf("# %s\n\n- id: %s\n- botId: %s\n- scope: %s\n- category: %s\n- recallMode: %s\n- topics: %s\n- linkedEntityIds: %s\n- status: %s\n- userLocked: %v\n- updatedAt: %s\n\n%s\n",
		nonEmptyStr(mem.Summary, mem.ID),
		mem.ID,
		mem.BotID,
		mem.Scope,
		nonEmptyStr(mem.Category, "fact"),
		mem.RecallMode.OrAuto(),
		mustJSONSlice(mem.Topics),
		mustJSONSlice(mem.LinkedEntityIDs),
		nonEmptyStr(mem.Status, "active"),
		mem.UserLocked,
		mem.UpdatedAt,
		mem.Content,
	)
	return writeFileAtomic(base+".md", []byte(md), 0o600)
}

// DeleteMemory removes mirrored files for a memory entry across all scope directories for botID.
func (m *AssetMirror) DeleteMemory(botID, memoryID string) error {
	if !m.enabled() || strings.TrimSpace(botID) == "" || strings.TrimSpace(memoryID) == "" {
		return nil
	}
	botMemRoot := filepath.Join(m.assetsDir, "memories", safeFileSegment(botID))
	scopes := []string{"bot", "global", "project", "conversation", "task"}
	seg := safeFileSegment(memoryID)
	for _, sc := range scopes {
		for _, ext := range []string{".json", ".md"} {
			p := filepath.Join(botMemRoot, sc, seg+ext)
			_ = os.Remove(p)
		}
	}
	return nil
}

// SyncSkill writes SKILL.md and skill.json under assets/skills/<botId>/<skillId>/.
func (m *AssetMirror) SyncSkill(skill domain.BotSkill) error {
	if !m.enabled() || strings.TrimSpace(skill.ID) == "" || strings.TrimSpace(skill.BotID) == "" {
		return nil
	}
	dir := filepath.Join(m.assetsDir, "skills", safeFileSegment(skill.BotID), safeFileSegment(skill.ID))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create skill asset dir: %w", err)
	}
	raw, err := json.MarshalIndent(skill, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal skill asset: %w", err)
	}
	if err := writeFileAtomic(filepath.Join(dir, "skill.json"), append(raw, '\n'), 0o600); err != nil {
		return err
	}
	md := fmt.Sprintf("---\nname: %s\nversion: %s\nenabled: %v\ntriggers: [%s]\n---\n\n# %s\n\n%s\n\n%s\n",
		skill.Name,
		nonEmptyStr(skill.Version, "1.0.0"),
		skill.Enabled,
		strings.Join(skill.Triggers, ", "),
		skill.Name,
		skill.Description,
		skill.Content,
	)
	return writeFileAtomic(filepath.Join(dir, "SKILL.md"), []byte(md), 0o600)
}

// DeleteSkill removes the skill asset directory under assets/skills/<botId>/<skillId>.
func (m *AssetMirror) DeleteSkill(botID, skillID string) error {
	if !m.enabled() || strings.TrimSpace(botID) == "" || strings.TrimSpace(skillID) == "" {
		return nil
	}
	dir := filepath.Join(m.assetsDir, "skills", safeFileSegment(botID), safeFileSegment(skillID))
	if err := os.RemoveAll(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// AssetRebuildReport reports how many records were restored into SQLite from readable asset files.
type AssetRebuildReport struct {
	Bots     int `json:"bots"`
	Memories int `json:"memories"`
	Skills   int `json:"skills"`
}

// RebuildFromAssets loads mirrored bots, memories, and skills from assets/ into SQLite.
func (s *Store) RebuildFromAssets(ctx context.Context) (AssetRebuildReport, error) {
	var report AssetRebuildReport
	if s.assets == nil || !s.assets.enabled() {
		return report, nil
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)

	err := s.InTx(ctx, func(tx *sql.Tx) error {
		// 1. Bots
		botsDir := filepath.Join(s.assets.assetsDir, "bots")
		if entries, err := os.ReadDir(botsDir); err == nil {
			for _, ent := range entries {
				if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".json") {
					continue
				}
				raw, readErr := os.ReadFile(filepath.Join(botsDir, ent.Name()))
				if readErr != nil {
					continue
				}
				var bot domain.BotProfile
				if json.Unmarshal(raw, &bot) != nil || strings.TrimSpace(bot.ID) == "" {
					continue
				}
				if err := upsertBotFromAssetTx(ctx, tx, bot, now); err != nil {
					return err
				}
				report.Bots++
			}
		}

		// 2. Memories
		memRoot := filepath.Join(s.assets.assetsDir, "memories")
		if err := filepath.WalkDir(memRoot, func(path string, d os.DirEntry, walkErr error) error {
			if walkErr != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".json") {
				return nil
			}
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return nil
			}
			var mem domain.BotMemoryEntry
			if json.Unmarshal(raw, &mem) != nil || strings.TrimSpace(mem.ID) == "" {
				return nil
			}
			if err := upsertMemoryFromAssetTx(ctx, tx, mem, now); err != nil {
				return err
			}
			report.Memories++
			return nil
		}); err != nil {
			return err
		}

		// 3. Skills
		skillRoot := filepath.Join(s.assets.assetsDir, "skills")
		_ = filepath.WalkDir(skillRoot, func(path string, d os.DirEntry, walkErr error) error {
			if walkErr != nil || d.IsDir() || d.Name() != "skill.json" {
				return nil
			}
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return nil
			}
			var skill domain.BotSkill
			if json.Unmarshal(raw, &skill) != nil || strings.TrimSpace(skill.ID) == "" {
				return nil
			}
			if err := upsertSkillFromAssetTx(ctx, tx, skill, now); err != nil {
				return err
			}
			report.Skills++
			return nil
		})

		return nil
	})
	return report, err
}

func upsertBotFromAssetTx(ctx context.Context, tx *sql.Tx, b domain.BotProfile, now string) error {
	scopeJSON := mustJSONObj(b.ProjectScope)
	policyJSON := mustJSONObj(b.MemoryPolicy)
	createdAt := nonEmptyStr(b.CreatedAt, now)
	updatedAt := nonEmptyStr(b.UpdatedAt, now)
	provider := nonEmptyStr(b.DefaultProvider, b.Provider)
	model := nonEmptyStr(b.DefaultModel, b.Model)
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bots (
			id, name, role, enabled, avatar, description, instructions, custom_role_label,
			project_scope_json, skill_ids, memory_policy_json, default_provider, default_model,
			policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags,
			tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			role = excluded.role,
			enabled = excluded.enabled,
			avatar = excluded.avatar,
			description = excluded.description,
			instructions = excluded.instructions,
			custom_role_label = excluded.custom_role_label,
			project_scope_json = excluded.project_scope_json,
			skill_ids = excluded.skill_ids,
			memory_policy_json = excluded.memory_policy_json,
			default_provider = excluded.default_provider,
			default_model = excluded.default_model,
			provider = excluded.provider,
			model = excluded.model,
			tool_whitelist = excluded.tool_whitelist,
			permission_mode = excluded.permission_mode,
			updated_at = excluded.updated_at`,
		b.ID, b.Name, b.Role, boolToInt(b.Enabled), nullStr(b.Avatar), nullIfEmpty(b.Description),
		nullIfEmpty(b.Instructions), nullStr(b.CustomRoleLabel), scopeJSON, mustJSONSlice(b.SkillIDs),
		policyJSON, nullIfEmpty(provider), nullIfEmpty(model), nullStr(b.PolicyRef),
		mustJSONSlice(b.Tags), mustJSONSlice(b.Capabilities), nullIfEmpty(provider), nullIfEmpty(model),
		mustJSONSlice(b.AllowedRootGroupIDs), mustJSONSlice(b.AllowedTags), mustJSONSlice(b.ToolWhitelist),
		mustJSONSlice(b.Skills), nullIfEmpty(b.PermissionMode), mustJSONSlice(b.TriggerStatuses),
		nullStr(b.FallbackBotID), createdAt, updatedAt,
	)
	return err
}

func upsertMemoryFromAssetTx(ctx context.Context, tx *sql.Tx, m domain.BotMemoryEntry, now string) error {
	category := nonEmptyStr(m.Category, "fact")
	status := nonEmptyStr(m.Status, "active")
	createdAt := nonEmptyStr(m.CreatedAt, now)
	updatedAt := nonEmptyStr(m.UpdatedAt, now)
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bot_memories (
			id, bot_id, owner_id, scope, project_id, task_id, conversation_id, category, recall_mode, summary,
			source_ref, content_ref, content, created_by, user_locked, status,
			supersedes_memory_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			scope = excluded.scope,
			category = excluded.category,
			recall_mode = excluded.recall_mode,
			summary = excluded.summary,
			content = excluded.content,
			user_locked = excluded.user_locked,
			status = excluded.status,
			supersedes_memory_id = excluded.supersedes_memory_id,
			updated_at = excluded.updated_at`,
		m.ID, m.BotID, nonEmptyStr(m.OwnerID, "local"), m.Scope, nullStr(m.ProjectID), nullStr(m.TaskID), nullStr(m.ConversationID),
		category, m.RecallMode.OrAuto(), m.Summary, nonEmptyStr(m.SourceRef, "asset-rebuild"), nonEmptyStr(m.ContentRef, "memory://"+m.ID),
		m.Content, nonEmptyStr(m.CreatedBy, "user"), boolToInt(m.UserLocked), status,
		nullStr(m.SupersedesMemoryID), createdAt, updatedAt,
	)
	if err != nil {
		return err
	}
	m.UpdatedAt = updatedAt
	return SyncMemoryLinksTx(ctx, tx, &m)
}

func upsertSkillFromAssetTx(ctx context.Context, tx *sql.Tx, sk domain.BotSkill, now string) error {
	paramsRaw := "{}"
	if sk.Parameters != nil {
		if b, err := json.Marshal(sk.Parameters); err == nil {
			paramsRaw = string(b)
		}
	}
	createdAt := nonEmptyStr(sk.CreatedAt, now)
	updatedAt := nonEmptyStr(sk.UpdatedAt, now)
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO bot_skills (
			id, bot_id, name, description, version, triggers, content_ref, content,
			parameters, secret_refs, enabled, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			description = excluded.description,
			version = excluded.version,
			triggers = excluded.triggers,
			content_ref = excluded.content_ref,
			content = excluded.content,
			parameters = excluded.parameters,
			secret_refs = excluded.secret_refs,
			enabled = excluded.enabled,
			updated_at = excluded.updated_at`,
		sk.ID, sk.BotID, sk.Name, sk.Description, nonEmptyStr(sk.Version, "1.0.0"),
		mustJSONSlice(sk.Triggers), nonEmptyStr(sk.ContentRef, "skill://"+sk.ID), sk.Content,
		paramsRaw, mustJSONSlice(sk.SecretRefs), boolToInt(sk.Enabled), createdAt, updatedAt,
	)
	return err
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	if err := os.Chmod(tmp, perm); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

func nonEmptyStr(val, fallback string) string {
	if strings.TrimSpace(val) != "" {
		return val
	}
	return fallback
}

func mustJSONObj(v any) string {
	if v == nil {
		return "{}"
	}
	b, err := json.Marshal(v)
	if err != nil || string(b) == "null" {
		return "{}"
	}
	return string(b)
}
