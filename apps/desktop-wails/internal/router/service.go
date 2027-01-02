package router

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

var _ domain.RouterService = (*Service)(nil)

var validPermissionModes = map[string]struct{}{
	"read_only":         {},
	"workspace_write":   {},
	"approval_required": {},
	"full":              {},
}

var validScopeModes = map[string]struct{}{
	"all":      {},
	"filter":   {},
	"explicit": {},
}

const (
	maxCustomBotAvatarURLLength = 2_400_000
	maxCustomBotAvatarSVGBytes  = 256 * 1024
	maxBuiltinBotAvatarLength   = 256
)

var (
	customBotAvatarDataURLRe = regexp.MustCompile(`^data:image/(png|webp|gif|jpeg|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$`)
	svgEnvelopeRe            = regexp.MustCompile(`(?is)<svg\b.*</svg>\s*$`)
	unsafeBotAvatarSVGRe     = []*regexp.Regexp{
		regexp.MustCompile(`(?i)<script\b`),
		regexp.MustCompile(`(?i)<foreignObject\b`),
		regexp.MustCompile(`(?i)<iframe\b`),
		regexp.MustCompile(`(?i)<object\b`),
		regexp.MustCompile(`(?i)<embed\b`),
		regexp.MustCompile(`(?i)\bon[a-z]+\s*=`),
		regexp.MustCompile(`(?i)(?:javascript|vbscript)\s*:`),
		regexp.MustCompile(`(?i)(?:xlink:href|href|src)\s*=\s*["']\s*(?:https?:|//)`),
		regexp.MustCompile(`(?i)url\(\s*["']?\s*(?:https?:|//)`),
		regexp.MustCompile(`(?i)@import\b`),
	}
)

func validateBotAvatar(avatar *string) error {
	if avatar == nil || *avatar == "" {
		return nil
	}
	val := *avatar
	if !strings.HasPrefix(strings.ToLower(val), "data:") {
		if len(val) > maxBuiltinBotAvatarLength {
			return domain.NewValidationError("Field 'avatar' exceeds maximum identifier length")
		}
		return nil
	}
	if len(val) > maxCustomBotAvatarURLLength {
		return domain.NewValidationError("Custom avatar image exceeds maximum allowed size")
	}
	matches := customBotAvatarDataURLRe.FindStringSubmatch(val)
	if len(matches) != 3 {
		return domain.NewValidationError("Custom avatar must be a base64 PNG, WebP, GIF, JPEG, or SVG data URL")
	}
	if matches[1] == "svg+xml" {
		decoded, err := base64.StdEncoding.DecodeString(matches[2])
		if err != nil {
			return domain.NewValidationError("Custom SVG avatar has invalid base64 encoding")
		}
		if len(decoded) > maxCustomBotAvatarSVGBytes {
			return domain.NewValidationError("Custom SVG avatar exceeds 256 KB limit")
		}
		markup := strings.TrimSpace(string(decoded))
		if !svgEnvelopeRe.MatchString(markup) {
			return domain.NewValidationError("Custom SVG avatar must be a complete <svg> document")
		}
		for _, re := range unsafeBotAvatarSVGRe {
			if re.MatchString(markup) {
				return domain.NewValidationError("Custom SVG avatar contains disallowed script, event handler, or external URL")
			}
		}
	}
	return nil
}

const botSelectCols = `id, name, role, enabled, avatar, description, instructions, chat_intro, starter_prompts, custom_role_label,
	project_scope_json, skill_ids, memory_policy_json, default_instance_id, default_provider, default_model, default_model_options_json,
	policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags,
	tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id, ui_surface_json, created_at, updated_at`

// Service implements domain.RouterService backed by store.Store and optional domain.DiscoveryService.
type Service struct {
	readingMu sync.Mutex
	st        *store.Store
	disc      domain.DiscoveryService
}

// NewService constructs a RouterService using st and disc (disc may be nil, falling back to SQLite).
func NewService(st *store.Store, disc domain.DiscoveryService) *Service {
	return &Service{
		st:   st,
		disc: disc,
	}
}

// ListBots returns all configured bot profiles ordered by creation time descending (newest first).
func (s *Service) ListBots(ctx context.Context) ([]domain.BotProfile, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT `+botSelectCols+` FROM bots ORDER BY created_at DESC, rowid DESC, name ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list bots: %w", err)
	}
	defer rows.Close()

	out := []domain.BotProfile{}
	for rows.Next() {
		b, err := scanBotRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// GetBot fetches a single bot profile by ID, returning nil if absent.
func (s *Service) GetBot(ctx context.Context, botID string) (*domain.BotProfile, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT `+botSelectCols+` FROM bots WHERE id = ?`,
		strings.TrimSpace(botID),
	)
	b, err := scanBotRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get bot %q: %w", botID, err)
	}
	return &b, nil
}

// CreateBot creates a new BotProfile with v0.2 defaults, mirrors it to assets/bots/, and emits bot.created.
func (s *Service) CreateBot(ctx context.Context, input domain.CreateBotInput) (domain.BotProfile, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return domain.BotProfile{}, domain.NewValidationError("bot name is required")
	}

	botID := strings.TrimSpace(input.ID)
	if botID == "" {
		botID = "bot_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
	}

	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}

	scope := domain.DefaultBotProjectScope()
	if input.ProjectScope != nil && strings.TrimSpace(input.ProjectScope.Mode) != "" {
		scope = *input.ProjectScope
	}
	if _, ok := validScopeModes[scope.Mode]; !ok {
		return domain.BotProfile{}, domain.NewValidationError("invalid projectScope mode %q", scope.Mode)
	}

	memPolicy := domain.DefaultBotMemoryPolicy()
	if input.MemoryPolicy != nil {
		memPolicy = *input.MemoryPolicy
	}

	permMode := strings.TrimSpace(input.PermissionMode)
	if permMode != "" {
		if _, ok := validPermissionModes[permMode]; !ok {
			return domain.BotProfile{}, domain.NewValidationError("invalid permissionMode %q", permMode)
		}
	}

	var defaultInstanceID *string
	if input.DefaultInstanceID != nil {
		if trimmed := strings.TrimSpace(*input.DefaultInstanceID); trimmed != "" {
			defaultInstanceID = &trimmed
		}
	}
	provider := firstNonEmptyStr(input.DefaultProvider, input.Provider)
	model := firstNonEmptyStr(input.DefaultModel, input.Model)

	bot := domain.BotProfile{
		ID:                  botID,
		Name:                name,
		Enabled:             enabled,
		Avatar:              input.Avatar,
		Description:         strings.TrimSpace(input.Description),
		Instructions:        strings.TrimSpace(input.Instructions),
		ChatIntro:           input.ChatIntro,
		StarterPrompts:      normalizeStarterPrompts(input.StarterPrompts),
		CustomRoleLabel:     input.CustomRoleLabel,
		Role:                strings.TrimSpace(input.Role),
		ProjectScope:        &scope,
		SkillIDs:            nonNilSlice(input.SkillIDs),
		MemoryPolicy:        &memPolicy,
		DefaultInstanceID:   defaultInstanceID,
		DefaultProvider:     provider,
		DefaultModel:        model,
		DefaultModelOptions: input.DefaultModelOptions,
		Provider:            provider,
		Model:               model,
		PermissionMode:      permMode,
		ToolWhitelist:       nonNilSlice(input.ToolWhitelist),
		Tags:                nonNilSlice(input.Tags),
		Capabilities:        nonNilSlice(input.Capabilities),
		AllowedRootGroupIDs: nonNilSlice(input.AllowedRootGroupIDs),
		AllowedTags:         nonNilSlice(input.AllowedTags),
		UISurface:           normalizeUISurfaceRaw(input.UISurface),
	}

	saved, err := s.SaveBot(ctx, bot)
	if err != nil {
		return domain.BotProfile{}, err
	}
	if ev, evErr := s.st.Events().Append(ctx, "bot", saved.ID, "bot.created", map[string]any{"bot": saved}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return saved, nil
}

// UpdateBot partially updates an existing BotProfile, mirrors it to assets/bots/, and emits bot.updated.
func (s *Service) UpdateBot(ctx context.Context, botID string, input domain.UpdateBotInput) (domain.BotProfile, error) {
	existing, err := s.GetBot(ctx, botID)
	if err != nil {
		return domain.BotProfile{}, err
	}
	if existing == nil {
		return domain.BotProfile{}, domain.NewNotFoundError("bot %q not found", botID)
	}

	updated := *existing
	if input.Name != nil {
		n := strings.TrimSpace(*input.Name)
		if n == "" {
			return domain.BotProfile{}, domain.NewValidationError("bot name cannot be empty")
		}
		updated.Name = n
	}
	if input.Enabled != nil {
		updated.Enabled = *input.Enabled
	}
	if input.Avatar != nil {
		updated.Avatar = input.Avatar
	}
	if input.Description != nil {
		updated.Description = strings.TrimSpace(*input.Description)
	}
	if input.Instructions != nil {
		updated.Instructions = strings.TrimSpace(*input.Instructions)
	}
	if input.ChatIntro != nil {
		trimmedIntro := strings.TrimSpace(*input.ChatIntro)
		if trimmedIntro == "" {
			updated.ChatIntro = nil
		} else {
			updated.ChatIntro = &trimmedIntro
		}
	}
	if input.StarterPrompts != nil {
		updated.StarterPrompts = normalizeStarterPrompts(input.StarterPrompts)
	}
	if input.CustomRoleLabel != nil {
		updated.CustomRoleLabel = input.CustomRoleLabel
	}
	if input.Role != nil {
		updated.Role = strings.TrimSpace(*input.Role)
	}
	if input.ProjectScope != nil {
		if _, ok := validScopeModes[input.ProjectScope.Mode]; !ok {
			return domain.BotProfile{}, domain.NewValidationError("invalid projectScope mode %q", input.ProjectScope.Mode)
		}
		sc := *input.ProjectScope
		updated.ProjectScope = &sc
	}
	if input.SkillIDs != nil {
		updated.SkillIDs = nonNilSlice(input.SkillIDs)
	}
	if input.MemoryPolicy != nil {
		mp := *input.MemoryPolicy
		updated.MemoryPolicy = &mp
	}
	if input.DefaultInstanceID != nil {
		trimmed := strings.TrimSpace(*input.DefaultInstanceID)
		if trimmed == "" {
			updated.DefaultInstanceID = nil
		} else {
			updated.DefaultInstanceID = &trimmed
		}
	}
	if input.DefaultProvider != nil {
		updated.DefaultProvider = strings.TrimSpace(*input.DefaultProvider)
		updated.Provider = updated.DefaultProvider
	} else if input.Provider != nil {
		updated.Provider = strings.TrimSpace(*input.Provider)
		updated.DefaultProvider = updated.Provider
	}
	if input.DefaultModel != nil {
		updated.DefaultModel = strings.TrimSpace(*input.DefaultModel)
		updated.Model = updated.DefaultModel
	} else if input.Model != nil {
		updated.Model = strings.TrimSpace(*input.Model)
		updated.DefaultModel = updated.Model
	}
	if input.DefaultModelOptions != nil {
		updated.DefaultModelOptions = input.DefaultModelOptions
	}
	if input.PermissionMode != nil {
		pm := strings.TrimSpace(*input.PermissionMode)
		if pm != "" {
			if _, ok := validPermissionModes[pm]; !ok {
				return domain.BotProfile{}, domain.NewValidationError("invalid permissionMode %q", pm)
			}
		}
		updated.PermissionMode = pm
	}
	if input.ToolWhitelist != nil {
		updated.ToolWhitelist = nonNilSlice(input.ToolWhitelist)
	}
	if input.Tags != nil {
		updated.Tags = nonNilSlice(input.Tags)
	}
	if input.Capabilities != nil {
		updated.Capabilities = nonNilSlice(input.Capabilities)
	}
	if input.AllowedRootGroupIDs != nil {
		updated.AllowedRootGroupIDs = nonNilSlice(input.AllowedRootGroupIDs)
	}
	if input.AllowedTags != nil {
		updated.AllowedTags = nonNilSlice(input.AllowedTags)
	}
	if len(input.UISurface) > 0 {
		updated.UISurface = normalizeUISurfaceRaw(input.UISurface)
	}

	if input.ChatIntro == nil && input.StarterPrompts == nil && botResponsibilityChanged(*existing, updated) {
		updated.ChatIntro = nil
		updated.StarterPrompts = []domain.BotStarterPrompt{}
	}

	saved, err := s.SaveBot(ctx, updated)
	if err != nil {
		return domain.BotProfile{}, err
	}
	if prevName, nextName := strings.TrimSpace(existing.Name), strings.TrimSpace(saved.Name); prevName != "" && nextName != "" && prevName != nextName {
		_, _ = s.st.DB().ExecContext(
			ctx,
			`UPDATE conversations SET title = ? WHERE bot_id = ? AND trim(title) = ?`,
			nextName,
			saved.ID,
			prevName,
		)
	}
	if ev, evErr := s.st.Events().Append(ctx, "bot", saved.ID, "bot.updated", map[string]any{"bot": saved}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return saved, nil
}

func botResponsibilityChanged(prev, next domain.BotProfile) bool {
	if strings.TrimSpace(prev.Name) != strings.TrimSpace(next.Name) {
		return true
	}
	if strings.TrimSpace(prev.Description) != strings.TrimSpace(next.Description) {
		return true
	}
	if strings.TrimSpace(prev.Instructions) != strings.TrimSpace(next.Instructions) {
		return true
	}
	if strings.TrimSpace(derefStr(prev.CustomRoleLabel)) != strings.TrimSpace(derefStr(next.CustomRoleLabel)) {
		return true
	}
	if strings.TrimSpace(prev.Role) != strings.TrimSpace(next.Role) {
		return true
	}
	if !sameTrimmedStringSlice(prev.Capabilities, next.Capabilities, false) {
		return true
	}
	if !sameTrimmedStringSlice(prev.Tags, next.Tags, true) {
		return true
	}
	if !sameTrimmedStringSlice(prev.SkillIDs, next.SkillIDs, false) {
		return true
	}
	if botProjectScopeKey(prev.ProjectScope) != botProjectScopeKey(next.ProjectScope) {
		return true
	}
	return false
}

func derefStr(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func sameTrimmedStringSlice(a, b []string, excludeHostThread bool) bool {
	na := normalizeStringSliceForCompare(a, excludeHostThread)
	nb := normalizeStringSliceForCompare(b, excludeHostThread)
	if len(na) != len(nb) {
		return false
	}
	for i := range na {
		if na[i] != nb[i] {
			return false
		}
	}
	return true
}

func normalizeStringSliceForCompare(items []string, excludeHostThread bool) []string {
	out := make([]string, 0, len(items))
	for _, raw := range items {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		if excludeHostThread && strings.HasPrefix(t, "host-thread:") {
			continue
		}
		out = append(out, t)
	}
	return out
}

func botProjectScopeKey(scope *domain.BotProjectScope) string {
	if scope == nil {
		return "mode:all"
	}
	mode := strings.TrimSpace(scope.Mode)
	if mode == "" {
		mode = "all"
	}
	b, _ := json.Marshal(struct {
		Mode              string   `json:"mode"`
		ProjectIDs        []string `json:"projectIds"`
		Tags              []string `json:"tags"`
		RootGroupIDs      []string `json:"rootGroupIds"`
		ExcludeProjectIDs []string `json:"excludeProjectIds"`
	}{
		Mode:              mode,
		ProjectIDs:        normalizeStringSliceForCompare(scope.ProjectIDs, false),
		Tags:              normalizeStringSliceForCompare(scope.Tags, false),
		RootGroupIDs:      normalizeStringSliceForCompare(scope.RootGroupIDs, false),
		ExcludeProjectIDs: normalizeStringSliceForCompare(scope.ExcludeProjectIDs, false),
	})
	return string(b)
}

// SaveBot inserts or updates a bot profile in SQLite and mirrors it to assets/bots/.
func (s *Service) SaveBot(ctx context.Context, bot domain.BotProfile) (domain.BotProfile, error) {
	if strings.TrimSpace(bot.ID) == "" {
		bot.ID = "bot_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
	}
	if strings.TrimSpace(bot.Name) == "" {
		return domain.BotProfile{}, domain.NewValidationError("bot name is required")
	}
	if err := validateBotAvatar(bot.Avatar); err != nil {
		return domain.BotProfile{}, err
	}

	if bot.ProjectScope == nil || strings.TrimSpace(bot.ProjectScope.Mode) == "" {
		sc := domain.DefaultBotProjectScope()
		bot.ProjectScope = &sc
	}
	if _, ok := validScopeModes[bot.ProjectScope.Mode]; !ok {
		return domain.BotProfile{}, domain.NewValidationError("invalid projectScope mode %q", bot.ProjectScope.Mode)
	}
	if bot.MemoryPolicy == nil {
		mp := domain.DefaultBotMemoryPolicy()
		bot.MemoryPolicy = &mp
	}

	provider := firstNonEmptyStr(bot.DefaultProvider, bot.Provider)
	model := firstNonEmptyStr(bot.DefaultModel, bot.Model)
	bot.DefaultProvider = provider
	bot.Provider = provider
	bot.DefaultModel = model
	bot.Model = model

	now := nowISO()
	if bot.CreatedAt == "" {
		bot.CreatedAt = now
	}
	bot.UpdatedAt = now

	scopeJSON, _ := json.Marshal(bot.ProjectScope)
	policyJSON, _ := json.Marshal(bot.MemoryPolicy)
	starterPrompts := normalizeStarterPrompts(bot.StarterPrompts)
	bot.StarterPrompts = starterPrompts
	starterPromptsJSON, _ := json.Marshal(starterPrompts)
	modelOptionsJSON := "[]"
	if len(bot.DefaultModelOptions) > 0 {
		if encoded, marshalErr := json.Marshal(bot.DefaultModelOptions); marshalErr == nil {
			modelOptionsJSON = string(encoded)
		}
	}

	uiSurfaceArg := any(nil)
	if normalized := normalizeUISurfaceRaw(bot.UISurface); len(normalized) > 0 {
		bot.UISurface = normalized
		uiSurfaceArg = string(normalized)
	} else {
		bot.UISurface = nil
	}

	_, err := s.st.DB().ExecContext(
		ctx,
		`INSERT INTO bots (
			id, name, role, enabled, avatar, description, instructions, chat_intro, starter_prompts, custom_role_label,
			project_scope_json, skill_ids, memory_policy_json, default_instance_id, default_provider, default_model, default_model_options_json,
			policy_ref, tags, capabilities, provider, model, allowed_root_group_ids, allowed_tags,
			tool_whitelist, skills, permission_mode, trigger_statuses, fallback_bot_id, ui_surface_json, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			role = excluded.role,
			enabled = excluded.enabled,
			avatar = excluded.avatar,
			description = excluded.description,
			instructions = excluded.instructions,
			chat_intro = excluded.chat_intro,
			starter_prompts = excluded.starter_prompts,
			custom_role_label = excluded.custom_role_label,
			project_scope_json = excluded.project_scope_json,
			skill_ids = excluded.skill_ids,
			memory_policy_json = excluded.memory_policy_json,
			default_instance_id = excluded.default_instance_id,
			default_provider = excluded.default_provider,
			default_model = excluded.default_model,
			default_model_options_json = excluded.default_model_options_json,
			policy_ref = excluded.policy_ref,
			tags = excluded.tags,
			capabilities = excluded.capabilities,
			provider = excluded.provider,
			model = excluded.model,
			allowed_root_group_ids = excluded.allowed_root_group_ids,
			allowed_tags = excluded.allowed_tags,
			tool_whitelist = excluded.tool_whitelist,
			skills = excluded.skills,
			permission_mode = excluded.permission_mode,
			trigger_statuses = excluded.trigger_statuses,
			fallback_bot_id = excluded.fallback_bot_id,
			ui_surface_json = excluded.ui_surface_json,
			updated_at = excluded.updated_at`,
		bot.ID,
		bot.Name,
		bot.Role,
		boolToInt(bot.Enabled),
		nullPtrArg(bot.Avatar),
		nullStringArg(bot.Description),
		nullStringArg(bot.Instructions),
		nullPtrArg(bot.ChatIntro),
		string(starterPromptsJSON),
		nullPtrArg(bot.CustomRoleLabel),
		string(scopeJSON),
		mustMarshalStrings(bot.SkillIDs),
		string(policyJSON),
		nullPtrArg(bot.DefaultInstanceID),
		nullStringArg(bot.DefaultProvider),
		nullStringArg(bot.DefaultModel),
		modelOptionsJSON,
		nullPtrArg(bot.PolicyRef),
		mustMarshalStrings(bot.Tags),
		mustMarshalStrings(bot.Capabilities),
		nullStringArg(bot.Provider),
		nullStringArg(bot.Model),
		mustMarshalStrings(bot.AllowedRootGroupIDs),
		mustMarshalStrings(bot.AllowedTags),
		mustMarshalStrings(bot.ToolWhitelist),
		mustMarshalStrings(bot.Skills),
		nullStringArg(bot.PermissionMode),
		mustMarshalStrings(bot.TriggerStatuses),
		nullPtrArg(bot.FallbackBotID),
		uiSurfaceArg,
		bot.CreatedAt,
		bot.UpdatedAt,
	)
	if err != nil {
		return domain.BotProfile{}, fmt.Errorf("save bot %q: %w", bot.ID, err)
	}
	if s.st.Assets() != nil {
		_ = s.st.Assets().SyncBot(bot)
	}
	return bot, nil
}

// DeleteBot removes the Bot profile and its private memories. Shared scopes survive.
func (s *Service) DeleteBot(ctx context.Context, botID string) error {
	trimmed := strings.TrimSpace(botID)
	if trimmed == "" {
		return domain.NewValidationError("botId is required")
	}
	var private []string
	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		var tags string
		err := tx.QueryRowContext(ctx, "DELETE FROM bots WHERE id = ? RETURNING tags", trimmed).Scan(&tags)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.NewNotFoundError("bot %q not found", trimmed)
		}
		if err != nil {
			return fmt.Errorf("delete bot %q: %w", trimmed, err)
		}
		if slices.Contains(parseStrings(tags), "source:tasks-bot") {
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO app_metadata (key, value, updated_at) VALUES (?, '1', ?)
				 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
				"botvis:deleted-tasks-bot:"+trimmed, time.Now().UTC().Format(time.RFC3339Nano),
			); err != nil {
				return fmt.Errorf("record deleted tasks bot %q: %w", trimmed, err)
			}
		}
		rows, err := tx.QueryContext(ctx, "DELETE FROM bot_memories WHERE bot_id = ? AND scope = 'bot' RETURNING id", trimmed)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			private = append(private, id)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, id := range private {
			if err := store.ClearMemoryLinksTx(ctx, tx, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if s.st.Assets() != nil {
		_ = s.st.Assets().DeleteBot(trimmed)
		for _, id := range private {
			_ = s.st.Assets().DeleteMemory(trimmed, id)
		}
	}
	if ev, evErr := s.st.Events().Append(ctx, "bot", trimmed, "bot.deleted", map[string]any{"botId": trimmed}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return nil
}

// ListBotTemplates returns optional starter templates for UI/API bot creation (never auto-seeded).
func (s *Service) ListBotTemplates(_ context.Context) []domain.BotTemplate {
	return store.BotTemplates()
}

// ResolveBotProjects dynamically resolves all active projects governed by botID's projectScope.
func (s *Service) ResolveBotProjects(ctx context.Context, botID string) (domain.BotManagedProjectsResult, error) {
	bot, err := s.GetBot(ctx, botID)
	if err != nil {
		return domain.BotManagedProjectsResult{}, err
	}
	if bot == nil {
		return domain.BotManagedProjectsResult{}, domain.NewNotFoundError("bot %q not found", botID)
	}
	projects, err := s.loadProjects(ctx)
	if err != nil {
		return domain.BotManagedProjectsResult{}, err
	}
	scope := domain.DefaultBotProjectScope()
	if bot.ProjectScope != nil && bot.ProjectScope.Mode != "" {
		scope = *bot.ProjectScope
	}
	managed := ResolveProjectScope(&scope, projects)
	return domain.BotManagedProjectsResult{
		BotID:        bot.ID,
		ProjectScope: scope,
		Projects:     managed,
	}, nil
}

// ListBotRoster aggregates live unread, needsAction, pending approvals, active runs, and lastRunStatus
// from SQLite tables for each bot profile.
func (s *Service) ListBotRoster(ctx context.Context) ([]domain.BotRosterItem, error) {
	bots, err := s.ListBots(ctx)
	if err != nil {
		return nil, err
	}

	type taskSummary struct {
		id          string
		botID       string
		source      string
		status      string
		needsAction bool
		isRead      bool
	}

	tRows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT
		   t.id,
		   COALESCE(t.assigned_bot_id, ''),
		   COALESCE(t.source, ''),
		   t.status,
		   t.needs_action,
		   CASE WHEN rr.task_id IS NOT NULL THEN 1 ELSE 0 END AS is_read
		 FROM tasks t
		 LEFT JOIN read_receipts rr ON rr.task_id = t.id AND rr.user_id = 'local-user'
		 WHERE t.archived_at IS NULL AND t.assigned_bot_id IS NOT NULL AND t.assigned_bot_id != ''`,
	)
	if err != nil {
		return nil, fmt.Errorf("query tasks for bot roster: %w", err)
	}
	tasks := []taskSummary{}
	for tRows.Next() {
		var ts taskSummary
		var na, ir int
		if err := tRows.Scan(&ts.id, &ts.botID, &ts.source, &ts.status, &na, &ir); err != nil {
			tRows.Close()
			return nil, err
		}
		ts.needsAction = na != 0
		ts.isRead = ir != 0
		tasks = append(tasks, ts)
	}
	if err := tRows.Err(); err != nil {
		tRows.Close()
		return nil, err
	}
	tRows.Close()

	type approvalSummary struct {
		id     string
		taskID string
		botID  string
	}
	aRows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, task_id, COALESCE(bot_id, '') FROM approvals WHERE status = 'pending'`,
	)
	if err != nil {
		return nil, fmt.Errorf("query approvals for bot roster: %w", err)
	}
	pendingApprovals := []approvalSummary{}
	for aRows.Next() {
		var a approvalSummary
		if err := aRows.Scan(&a.id, &a.taskID, &a.botID); err != nil {
			aRows.Close()
			return nil, err
		}
		pendingApprovals = append(pendingApprovals, a)
	}
	if err := aRows.Err(); err != nil {
		aRows.Close()
		return nil, err
	}
	aRows.Close()

	type runSummary struct {
		taskID      string
		status      string
		sortKey     string
		completedAt string
	}
	runRows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT
		   r.task_id,
		   r.status,
		   COALESCE(NULLIF(r.updated_at, ''), NULLIF(r.started_at, ''), r.created_at),
		   COALESCE(NULLIF(r.completed_at, ''), NULLIF(r.updated_at, ''))
		 FROM runs r
		 INNER JOIN tasks t ON t.id = r.task_id
		 WHERE t.archived_at IS NULL AND t.assigned_bot_id IS NOT NULL AND t.assigned_bot_id != ''`,
	)
	if err != nil {
		return nil, fmt.Errorf("query runs for bot roster: %w", err)
	}
	runs := []runSummary{}
	for runRows.Next() {
		var r runSummary
		if err := runRows.Scan(&r.taskID, &r.status, &r.sortKey, &r.completedAt); err != nil {
			runRows.Close()
			return nil, err
		}
		runs = append(runs, r)
	}
	if err := runRows.Err(); err != nil {
		runRows.Close()
		return nil, err
	}
	runRows.Close()

	sort.SliceStable(runs, func(i, j int) bool {
		return runs[i].sortKey > runs[j].sortKey
	})

	tasksByBot := make(map[string][]taskSummary, len(bots))
	taskSetByBot := make(map[string]map[string]struct{}, len(bots))
	for _, t := range tasks {
		tasksByBot[t.botID] = append(tasksByBot[t.botID], t)
		if taskSetByBot[t.botID] == nil {
			taskSetByBot[t.botID] = make(map[string]struct{})
		}
		taskSetByBot[t.botID][t.id] = struct{}{}
	}

	watermarks, err := s.readOrSeedBotReadWatermarks(ctx)
	if err != nil {
		return nil, err
	}

	silentConvIDs, err := s.loadSilentScheduleConvIDs(ctx)
	if err != nil {
		return nil, err
	}

	convStatsByBot, err := s.loadBotConversationRosterStats(ctx, silentConvIDs)
	if err != nil {
		return nil, err
	}

	roster := make([]domain.BotRosterItem, 0, len(bots))
	for _, bot := range bots {
		botTasks := tasksByBot[bot.ID]
		botTaskSet := taskSetByBot[bot.ID]

		unread := 0
		needsAction := 0
		scheduledTaskIDs := make(map[string]struct{})
		for _, t := range botTasks {
			_, isSilentTask := silentConvIDs["conv_sched_"+t.id]
			isScheduledTask := t.source == "schedule" || isSilentTask
			if isScheduledTask {
				scheduledTaskIDs[t.id] = struct{}{}
			}
			if !isScheduledTask && !t.isRead {
				unread++
			}
			if t.needsAction {
				needsAction++
			}
		}

		approvalsCount := 0
		for _, a := range pendingApprovals {
			_, taskMatch := botTaskSet[a.taskID]
			if a.botID == bot.ID || taskMatch {
				approvalsCount++
			}
		}

		taskStatusByID := make(map[string]string, len(botTasks))
		for _, t := range botTasks {
			taskStatusByID[t.id] = t.status
		}

		runningCount := 0
		var lastRunStatus *string
		var lastCompletedAt *string
		for _, r := range runs {
			if _, ok := botTaskSet[r.taskID]; !ok {
				continue
			}
			if _, isScheduledTask := scheduledTaskIDs[r.taskID]; isScheduledTask {
				continue
			}
			if _, isSilentTask := silentConvIDs["conv_sched_"+r.taskID]; isSilentTask {
				continue
			}
			if lastRunStatus == nil {
				st := r.status
				lastRunStatus = &st
			}
			if r.status == "running" || r.status == "checkpointing" || r.status == "handoff" {
				tStatus := taskStatusByID[r.taskID]
				if tStatus != "done" && tStatus != "failed" && tStatus != "cancelled" {
					runningCount++
				}
			}
			if (r.status == "completed" || r.status == "failed") && isValidISOTimestamp(r.completedAt) {
				lastCompletedAt = pickLaterISOTimestamp(lastCompletedAt, &r.completedAt)
			}
		}

		var waitingCount int
		var pendingConfirmations int
		var pendingConfirmationConvIDs []string
		var lastMessagePreview *string
		var lastMessageAt *string
		if stats, ok := convStatsByBot[bot.ID]; ok {
			if stats.streamingCount > runningCount {
				runningCount = stats.streamingCount
			}
			waitingCount = stats.waitingCount
			pendingConfirmations = stats.pendingConfirmationCount
			pendingConfirmationConvIDs = stats.pendingConfirmationConvIDs
			lastMessagePreview = stats.lastMessagePreview
			lastMessageAt = stats.lastMessageAt
			if stats.lastCompletedAt != nil {
				lastCompletedAt = pickLaterISOTimestamp(lastCompletedAt, stats.lastCompletedAt)
			}
		}

		effectiveReadAt := effectiveBotReadAt(watermarks, bot.ID)
		hasUnreadCompletion := runningCount == 0 &&
			waitingCount == 0 &&
			pendingConfirmations == 0 &&
			lastCompletedAt != nil &&
			isISOTimestampAfter(*lastCompletedAt, effectiveReadAt)

		roster = append(roster, domain.BotRosterItem{
			BotProfile:                         bot,
			Unread:                             unread,
			NeedsAction:                        needsAction,
			Approvals:                          approvalsCount,
			PendingConfirmations:               pendingConfirmations,
			PendingConfirmationConversationIDs: pendingConfirmationConvIDs,
			Running:                            runningCount,
			Waiting:                            waitingCount,
			LastRunStatus:                      lastRunStatus,
			LastMessagePreview:                 lastMessagePreview,
			LastMessageAt:                      lastMessageAt,
			LastCompletedAt:                    lastCompletedAt,
			LastReadAt:                         effectiveReadAt,
			HasUnreadCompletion:                hasUnreadCompletion,
		})
	}

	return roster, nil
}

type botConversationRosterStats struct {
	streamingCount             int
	waitingCount               int
	pendingConfirmationCount   int
	pendingConfirmationConvIDs []string
	lastMessagePreview         *string
	lastMessageAt              *string
	lastCompletedAt            *string
}

func hasPendingChoiceCardMeta(meta map[string]any) bool {
	if meta == nil {
		return false
	}
	card, ok := meta["choiceCard"].(map[string]any)
	return ok && card != nil
}

func hasPendingProjectActionMeta(meta map[string]any) bool {
	if meta == nil {
		return false
	}
	action, ok := meta["projectAction"].(map[string]any)
	if !ok || action == nil {
		return false
	}
	status, _ := action["status"].(string)
	return status == "pending"
}

func hasPendingQuickCommandProposalMeta(meta map[string]any) bool {
	if meta == nil {
		return false
	}
	proposal, ok := meta["quickCommandProposal"].(map[string]any)
	if !ok || proposal == nil {
		return false
	}
	status, _ := proposal["status"].(string)
	return status == "pending"
}

var (
	rePreviewPrefix     = regexp.MustCompile(`(?m)^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+\.\s+)`)
	rePreviewFormatting = regexp.MustCompile("(?s)\\*\\*|__|~~|`")
	rePreviewWhitespace = regexp.MustCompile(`\s+`)
)

func formatBotRosterPreview(raw string, maxRunes int) string {
	cleaned := rePreviewPrefix.ReplaceAllString(raw, "")
	cleaned = rePreviewFormatting.ReplaceAllString(cleaned, "")
	cleaned = strings.TrimSpace(rePreviewWhitespace.ReplaceAllString(cleaned, " "))
	if cleaned == "" {
		return ""
	}
	if maxRunes > 0 {
		runes := []rune(cleaned)
		if len(runes) > maxRunes {
			return strings.TrimSpace(string(runes[:maxRunes-1])) + "…"
		}
	}
	return cleaned
}

func extractProcessStepPreviewFromMeta(meta map[string]any) string {
	rawProcess, ok := meta["process"].(map[string]any)
	if !ok {
		return ""
	}
	rawSteps, ok := rawProcess["steps"].([]any)
	if !ok || len(rawSteps) == 0 {
		return ""
	}
	formatStep := func(step any) string {
		rec, ok := step.(map[string]any)
		if !ok {
			return ""
		}
		if title, ok := rec["title"].(string); ok {
			if formatted := formatBotRosterPreview(title, 96); formatted != "" {
				return formatted
			}
		}
		if detail, ok := rec["detail"].(string); ok {
			if formatted := formatBotRosterPreview(detail, 96); formatted != "" {
				return formatted
			}
		}
		return ""
	}
	for i := len(rawSteps) - 1; i >= 0; i-- {
		rec, ok := rawSteps[i].(map[string]any)
		if !ok {
			continue
		}
		status, _ := rec["status"].(string)
		if status != "running" && status != "pending" {
			continue
		}
		if preview := formatStep(rec); preview != "" {
			return preview
		}
	}
	for i := len(rawSteps) - 1; i >= 0; i-- {
		if preview := formatStep(rawSteps[i]); preview != "" {
			return preview
		}
	}
	return ""
}

func (s *Service) loadSilentScheduleConvIDs(ctx context.Context) (map[string]struct{}, error) {
	silentSet := map[string]struct{}{}
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, root_task_id FROM schedule_occurrences WHERE silent = 1 AND status != 'failed'`,
	)
	if err != nil {
		return nil, fmt.Errorf("query silent schedule occurrences: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var occID, rootTaskID sql.NullString
		if err := rows.Scan(&occID, &rootTaskID); err != nil {
			return nil, err
		}
		if occID.Valid && strings.TrimSpace(occID.String) != "" {
			silentSet["conv_sched_occ_"+strings.TrimSpace(occID.String)] = struct{}{}
		}
		if rootTaskID.Valid && strings.TrimSpace(rootTaskID.String) != "" {
			silentSet["conv_sched_"+strings.TrimSpace(rootTaskID.String)] = struct{}{}
		}
	}
	return silentSet, rows.Err()
}

func (s *Service) loadBotConversationRosterStats(ctx context.Context, silentConvIDs map[string]struct{}) (map[string]*botConversationRosterStats, error) {
	result := map[string]*botConversationRosterStats{}
	type convRow struct {
		id        string
		botID     string
		updatedAt string
	}
	cRows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, bot_id, updated_at
		 FROM conversations
		 WHERE bot_id IS NOT NULL AND bot_id != '' AND archived_at IS NULL
		 ORDER BY updated_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("query conversations for bot roster: %w", err)
	}
	convsByBot := map[string][]convRow{}
	for cRows.Next() {
		var c convRow
		if err := cRows.Scan(&c.id, &c.botID, &c.updatedAt); err != nil {
			cRows.Close()
			return nil, err
		}
		if strings.HasPrefix(c.id, "conv_sched_") {
			continue
		}
		if _, isSilent := silentConvIDs[c.id]; isSilent {
			continue
		}
		if len(convsByBot[c.botID]) < 20 {
			convsByBot[c.botID] = append(convsByBot[c.botID], c)
		}
	}
	if err := cRows.Err(); err != nil {
		cRows.Close()
		return nil, err
	}
	cRows.Close()

	type msgRow struct {
		convID     string
		senderType string
		kind       string
		content    string
		metadata   string
		meta       map[string]any
		createdAt  string
	}

	allConvIDs := make([]string, 0, len(convsByBot)*4)
	for _, botConvs := range convsByBot {
		for _, conv := range botConvs {
			allConvIDs = append(allConvIDs, conv.id)
		}
	}

	// Batch-load up to 20 newest messages per conversation using a window query
	// instead of executing N+1 per-conversation SELECTs (up to 460 queries per /bots call).
	allMsgsByConv := make(map[string][]msgRow, len(allConvIDs))
	const batchChunkSize = 200
	for start := 0; start < len(allConvIDs); start += batchChunkSize {
		end := start + batchChunkSize
		if end > len(allConvIDs) {
			end = len(allConvIDs)
		}
		chunk := allConvIDs[start:end]
		placeholders := strings.TrimRight(strings.Repeat("?,", len(chunk)), ",")
		args := make([]any, 0, len(chunk)+1)
		for _, cid := range chunk {
			args = append(args, cid)
		}
		args = append(args, 20)
		q := fmt.Sprintf(
			`SELECT conversation_id, sender_type, kind, content_prefix, trimmed_metadata, created_at
			 FROM (
			   SELECT
			     conversation_id,
			     sender_type,
			     kind,
			     COALESCE(SUBSTR(content, 1, 2048), '') AS content_prefix,
			     CASE
			       WHEN content IS NOT NULL AND TRIM(content) != '' AND json_valid(metadata)
			       THEN COALESCE(json_remove(metadata, '$.process.steps'), '{}')
			       ELSE COALESCE(metadata, '{}')
			     END AS trimmed_metadata,
			     created_at,
			     ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY sequence DESC) AS rn
			   FROM conversation_messages
			   WHERE conversation_id IN (%s)
			 )
			 WHERE rn <= ?
			 ORDER BY conversation_id, rn ASC`,
			placeholders,
		)
		mRows, err := s.st.DB().QueryContext(ctx, q, args...)
		if err != nil {
			return nil, fmt.Errorf("query conversation messages for bot roster: %w", err)
		}
		for mRows.Next() {
			var m msgRow
			if err := mRows.Scan(&m.convID, &m.senderType, &m.kind, &m.content, &m.metadata, &m.createdAt); err != nil {
				mRows.Close()
				return nil, err
			}
			if trimmed := strings.TrimSpace(m.metadata); trimmed != "" && trimmed != "{}" {
				var parsed map[string]any
				if json.Unmarshal([]byte(trimmed), &parsed) == nil {
					m.meta = parsed
				}
			}
			allMsgsByConv[m.convID] = append(allMsgsByConv[m.convID], m)
		}
		if err := mRows.Err(); err != nil {
			mRows.Close()
			return nil, err
		}
		mRows.Close()
	}

	for botID, botConvs := range convsByBot {
		stats := &botConversationRosterStats{}
		streamingConvs := map[string]struct{}{}
		pendingConvs := map[string]struct{}{}

		for _, conv := range botConvs {
			msgs := allMsgsByConv[conv.id]
			if len(msgs) == 0 {
				continue
			}

			// msgs are ordered newest-first (sequence DESC). Once a newer bot reply
			// has settled, any older orphaned streaming/pending row is superseded.
			for _, m := range msgs {
				if m.senderType == "user" || m.senderType == "system" {
					continue
				}
				if m.kind == "status" || m.kind == "event" || m.kind == "task_card" {
					continue
				}
				status, _ := m.meta["status"].(string)
				switch status {
				case "streaming":
					streamingConvs[conv.id] = struct{}{}
				case "pending", "queued":
					pendingConvs[conv.id] = struct{}{}
				case "completed", "failed", "cancelled":
					goto doneConvStatus
				}
			}
		doneConvStatus:
		}

		stats.streamingCount = len(streamingConvs)
		for convID := range pendingConvs {
			if _, isStreaming := streamingConvs[convID]; !isStreaming {
				stats.waitingCount++
			}
		}

		orderedConvs := make([]convRow, 0, len(botConvs))
		if len(streamingConvs) > 0 {
			for _, conv := range botConvs {
				if _, ok := streamingConvs[conv.id]; ok {
					orderedConvs = append(orderedConvs, conv)
				}
			}
			for _, conv := range botConvs {
				if _, ok := streamingConvs[conv.id]; !ok {
					orderedConvs = append(orderedConvs, conv)
				}
			}
		} else {
			orderedConvs = botConvs
		}

		for _, conv := range orderedConvs {
			msgs := allMsgsByConv[conv.id]
			if len(msgs) == 0 {
				continue
			}

			_, isStreaming := streamingConvs[conv.id]
			_, isPending := pendingConvs[conv.id]
			convNeedsConfirm := false

			for idx, m := range msgs {
				meta := m.meta
				status, _ := meta["status"].(string)

				if !isStreaming && !isPending && !convNeedsConfirm && m.senderType != "user" {
					if idx == 0 &&
						status != "pending" &&
						status != "queued" &&
						status != "streaming" &&
						hasPendingChoiceCardMeta(meta) {
						convNeedsConfirm = true
					} else if hasPendingProjectActionMeta(meta) || hasPendingQuickCommandProposalMeta(meta) {
						convNeedsConfirm = true
					}
				}

				if stats.lastMessagePreview == nil &&
					m.senderType != "system" &&
					m.kind != "status" &&
					m.kind != "event" &&
					status != "cancelled" &&
					status != "steered" &&
					status != "queued" {
					preview := formatBotRosterPreview(m.content, 96)
					if preview == "" && m.senderType != "user" {
						preview = extractProcessStepPreviewFromMeta(meta)
					}
					if preview != "" {
						p := preview
						stats.lastMessagePreview = &p
						if isValidISOTimestamp(m.createdAt) {
							ts := m.createdAt
							stats.lastMessageAt = &ts
						}
					}
				}

				if m.senderType != "user" &&
					m.senderType != "system" &&
					m.kind != "status" &&
					status != "pending" &&
					status != "queued" &&
					status != "streaming" &&
					status != "cancelled" &&
					status != "steered" {
					if formatBotRosterPreview(m.content, 96) != "" ||
						status == "failed" ||
						hasPendingChoiceCardMeta(meta) ||
						hasPendingProjectActionMeta(meta) ||
						hasPendingQuickCommandProposalMeta(meta) {
						completedAt := m.createdAt
						if proc, ok := meta["process"].(map[string]any); ok {
							if procDone, ok := proc["completedAt"].(string); ok && isValidISOTimestamp(procDone) {
								completedAt = procDone
							}
						}
						if isValidISOTimestamp(completedAt) {
							ts := completedAt
							stats.lastCompletedAt = pickLaterISOTimestamp(stats.lastCompletedAt, &ts)
						}
					}
				}
			}

			if convNeedsConfirm {
				stats.pendingConfirmationCount++
				stats.pendingConfirmationConvIDs = append(stats.pendingConfirmationConvIDs, conv.id)
			}
		}

		result[botID] = stats
	}

	return result, nil
}

const botReadWatermarksMetaKey = "botvis:bot-read-watermarks:v1"

type botReadWatermarks struct {
	BaselineAt *string           `json:"baselineAt"`
	ByBotID    map[string]string `json:"byBotId"`
}

func parseISOTimestamp(raw string) (time.Time, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return t, true
	}
	if t, err := time.Parse(time.RFC3339, trimmed); err == nil {
		return t, true
	}
	return time.Time{}, false
}

func isValidISOTimestamp(raw string) bool {
	_, ok := parseISOTimestamp(raw)
	return ok
}

func pickLaterISOTimestamp(a, b *string) *string {
	if a == nil || !isValidISOTimestamp(*a) {
		if b != nil && isValidISOTimestamp(*b) {
			v := strings.TrimSpace(*b)
			return &v
		}
		return nil
	}
	if b == nil || !isValidISOTimestamp(*b) {
		v := strings.TrimSpace(*a)
		return &v
	}
	ta, _ := parseISOTimestamp(*a)
	tb, _ := parseISOTimestamp(*b)
	if tb.After(ta) {
		v := strings.TrimSpace(*b)
		return &v
	}
	v := strings.TrimSpace(*a)
	return &v
}

func isISOTimestampAfter(candidate string, baseline *string) bool {
	tc, ok := parseISOTimestamp(candidate)
	if !ok {
		return false
	}
	if baseline == nil {
		return true
	}
	tb, ok := parseISOTimestamp(*baseline)
	if !ok {
		return true
	}
	return tc.After(tb)
}

func effectiveBotReadAt(wm botReadWatermarks, botID string) *string {
	if ts, ok := wm.ByBotID[botID]; ok && isValidISOTimestamp(ts) {
		v := strings.TrimSpace(ts)
		return &v
	}
	if wm.BaselineAt != nil && isValidISOTimestamp(*wm.BaselineAt) {
		v := strings.TrimSpace(*wm.BaselineAt)
		return &v
	}
	return nil
}

func (s *Service) readOrSeedBotReadWatermarks(ctx context.Context) (botReadWatermarks, error) {
	raw, found, err := s.st.GetMeta(ctx, botReadWatermarksMetaKey)
	if err != nil {
		return botReadWatermarks{}, err
	}
	if !found {
		var hasConv int
		_ = s.st.DB().QueryRowContext(ctx, `SELECT 1 FROM conversations LIMIT 1`).Scan(&hasConv)
		initial := botReadWatermarks{
			ByBotID: map[string]string{},
		}
		if hasConv == 1 {
			nowISO := time.Now().UTC().Format(time.RFC3339Nano)
			initial.BaselineAt = &nowISO
		}
		if encoded, mErr := json.Marshal(initial); mErr == nil {
			_ = s.st.SetMeta(ctx, botReadWatermarksMetaKey, string(encoded))
		}
		return initial, nil
	}

	wm := botReadWatermarks{
		ByBotID: map[string]string{},
	}
	var parsed struct {
		BaselineAt *string           `json:"baselineAt"`
		ByBotID    map[string]string `json:"byBotId"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return wm, nil
	}
	if parsed.BaselineAt != nil && isValidISOTimestamp(*parsed.BaselineAt) {
		v := strings.TrimSpace(*parsed.BaselineAt)
		wm.BaselineAt = &v
	}
	for botID, ts := range parsed.ByBotID {
		if strings.TrimSpace(botID) != "" && isValidISOTimestamp(ts) {
			wm.ByBotID[botID] = strings.TrimSpace(ts)
		}
	}
	return wm, nil
}

// MarkBotRead persists a bot's completion read watermark in app_metadata so read state survives restarts.
func (s *Service) MarkBotRead(ctx context.Context, botID string, input domain.MarkBotReadInput) (domain.MarkBotReadResult, error) {
	trimmedID := strings.TrimSpace(botID)
	if trimmedID == "" {
		return domain.MarkBotReadResult{}, domain.NewValidationError("botId is required")
	}
	bot, err := s.GetBot(ctx, trimmedID)
	if err != nil {
		return domain.MarkBotReadResult{}, err
	}
	if bot == nil {
		return domain.MarkBotReadResult{}, domain.NewNotFoundError("bot %q not found", trimmedID)
	}
	if input.ReadAt != nil && strings.TrimSpace(*input.ReadAt) != "" && !isValidISOTimestamp(*input.ReadAt) {
		return domain.MarkBotReadResult{}, domain.NewValidationError("Field 'readAt' must be a valid ISO timestamp")
	}

	roster, err := s.ListBotRoster(ctx)
	if err != nil {
		return domain.MarkBotReadResult{}, err
	}
	var lastCompletedAt *string
	runningCount := 0
	for i := range roster {
		if roster[i].ID == trimmedID {
			lastCompletedAt = roster[i].LastCompletedAt
			runningCount = roster[i].Running
			break
		}
	}

	wm, err := s.readOrSeedBotReadWatermarks(ctx)
	if err != nil {
		return domain.MarkBotReadResult{}, err
	}
	if wm.ByBotID == nil {
		wm.ByBotID = map[string]string{}
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	if input.Unread {
		if lastCompletedAt != nil {
			if completedTime, ok := parseISOTimestamp(*lastCompletedAt); ok {
				wm.ByBotID[trimmedID] = completedTime.Add(-time.Second).UTC().Format(time.RFC3339Nano)
			} else {
				wm.ByBotID[trimmedID] = time.Unix(0, 0).UTC().Format(time.RFC3339Nano)
			}
		} else {
			wm.ByBotID[trimmedID] = time.Unix(0, 0).UTC().Format(time.RFC3339Nano)
		}
	} else {
		requested := nowISO
		if input.ReadAt != nil && isValidISOTimestamp(*input.ReadAt) {
			requested = strings.TrimSpace(*input.ReadAt)
		}
		next := pickLaterISOTimestamp(&requested, lastCompletedAt)
		if existing, ok := wm.ByBotID[trimmedID]; ok && isValidISOTimestamp(existing) {
			next = pickLaterISOTimestamp(next, &existing)
		}
		if next != nil {
			wm.ByBotID[trimmedID] = *next
		} else {
			wm.ByBotID[trimmedID] = nowISO
		}
	}

	encoded, err := json.Marshal(wm)
	if err != nil {
		return domain.MarkBotReadResult{}, fmt.Errorf("marshal bot read watermarks: %w", err)
	}
	if err := s.st.SetMeta(ctx, botReadWatermarksMetaKey, string(encoded)); err != nil {
		return domain.MarkBotReadResult{}, err
	}

	lastReadAt := effectiveBotReadAt(wm, trimmedID)
	hasUnreadCompletion := runningCount == 0 &&
		lastCompletedAt != nil &&
		isISOTimestampAfter(*lastCompletedAt, lastReadAt)

	if ev, evErr := s.st.Events().Append(ctx, "bot", trimmedID, "bot.read_updated", map[string]any{
		"botId":               trimmedID,
		"lastReadAt":          lastReadAt,
		"unread":              input.Unread,
		"hasUnreadCompletion": hasUnreadCompletion,
	}); evErr == nil {
		s.st.Events().Publish(ev)
	}

	return domain.MarkBotReadResult{
		BotID:               trimmedID,
		LastReadAt:          lastReadAt,
		HasUnreadCompletion: hasUnreadCompletion,
	}, nil
}

const botSidebarPreferencesMetaKey = "botvis:bot-sidebar-preferences:v1"
const defaultPinnedBotID = "bot-default"

func normalizePinnedBotIDs(ids []string) []string {
	seen := map[string]struct{}{defaultPinnedBotID: {}}
	out := []string{defaultPinnedBotID}
	for _, raw := range ids {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func normalizeBotSidebarLayout(in domain.BotSidebarLayout) domain.BotSidebarLayout {
	candidates := make([]domain.BotSidebarGroup, 0, len(in.Groups))
	seenGroupIDs := make(map[string]struct{}, len(in.Groups))
	for _, g := range in.Groups {
		id := strings.TrimSpace(g.ID)
		name := strings.TrimSpace(g.Name)
		if id == "" || name == "" {
			continue
		}
		if _, ok := seenGroupIDs[id]; ok {
			continue
		}
		seenGroupIDs[id] = struct{}{}
		var parentID *string
		if g.ParentID != nil {
			trimmedParent := strings.TrimSpace(*g.ParentID)
			if trimmedParent != "" {
				parentID = &trimmedParent
			}
		}
		candidates = append(candidates, domain.BotSidebarGroup{
			ID:        id,
			Name:      name,
			ParentID:  parentID,
			Collapsed: g.Collapsed,
		})
	}

	level1IDs := make(map[string]struct{}, len(candidates))
	for _, g := range candidates {
		if g.ParentID == nil {
			level1IDs[g.ID] = struct{}{}
		}
	}

	validGroups := make([]domain.BotSidebarGroup, 0, len(candidates))
	validGroupIDs := make(map[string]struct{}, len(candidates))
	for _, g := range candidates {
		if g.ParentID == nil {
			validGroups = append(validGroups, g)
			validGroupIDs[g.ID] = struct{}{}
		} else if *g.ParentID != g.ID {
			if _, ok := level1IDs[*g.ParentID]; ok {
				validGroups = append(validGroups, g)
				validGroupIDs[g.ID] = struct{}{}
			}
		}
	}

	botGroupByID := make(map[string]string, len(in.BotGroupByID))
	for botID, groupID := range in.BotGroupByID {
		trimmedBotID := strings.TrimSpace(botID)
		trimmedGroupID := strings.TrimSpace(groupID)
		if trimmedBotID == "" {
			continue
		}
		if _, ok := validGroupIDs[trimmedGroupID]; ok {
			botGroupByID[trimmedBotID] = trimmedGroupID
		}
	}

	botOrder := make([]string, 0, len(in.BotOrder))
	seenBotIDs := make(map[string]struct{}, len(in.BotOrder))
	for _, botID := range in.BotOrder {
		trimmed := strings.TrimSpace(botID)
		if trimmed == "" {
			continue
		}
		if _, ok := seenBotIDs[trimmed]; ok {
			continue
		}
		seenBotIDs[trimmed] = struct{}{}
		botOrder = append(botOrder, trimmed)
	}

	return domain.BotSidebarLayout{
		Groups:       validGroups,
		BotGroupByID: botGroupByID,
		BotOrder:     botOrder,
	}
}

func defaultBotSidebarAppearance() domain.BotSidebarAppearancePreferences {
	return domain.BotSidebarAppearancePreferences{
		BotLayout:             "hybrid",
		RecentSessionsEnabled: true,
		SessionCenterMode:     "status_bar",
		HostSwitcherEnabled:   false,
		ViewSwitcherEnabled:   false,
		HiddenViewModes:       []string{},
	}
}

func normalizeBotSidebarLayoutMode(raw string, fallback string) string {
	switch strings.TrimSpace(raw) {
	case "hybrid", "list", "cards":
		return strings.TrimSpace(raw)
	default:
		return fallback
	}
}

func isValidBotSidebarSessionCenterMode(raw string) bool {
	switch strings.TrimSpace(raw) {
	case "status_bar", "inline", "hidden":
		return true
	default:
		return false
	}
}

func normalizeBotSidebarSessionCenterMode(raw string, recentEnabled bool, fallback string) string {
	trimmed := strings.TrimSpace(raw)
	if isValidBotSidebarSessionCenterMode(trimmed) {
		return trimmed
	}
	if !recentEnabled {
		return "hidden"
	}
	if isValidBotSidebarSessionCenterMode(fallback) {
		return strings.TrimSpace(fallback)
	}
	return "status_bar"
}

func normalizeHiddenViewModes(modes []string) []string {
	out := make([]string, 0, len(modes))
	seen := make(map[string]struct{}, len(modes))
	for _, raw := range modes {
		trimmed := strings.TrimSpace(raw)
		switch trimmed {
		case "bots", "projects", "tasks":
			if _, ok := seen[trimmed]; !ok {
				seen[trimmed] = struct{}{}
				out = append(out, trimmed)
			}
		}
	}
	return out
}

func normalizeBotSidebarAppearance(in *domain.BotSidebarAppearancePreferences) *domain.BotSidebarAppearancePreferences {
	if in == nil {
		return nil
	}
	defaults := defaultBotSidebarAppearance()
	mode := normalizeBotSidebarSessionCenterMode(in.SessionCenterMode, in.RecentSessionsEnabled, defaults.SessionCenterMode)
	recentEnabled := in.RecentSessionsEnabled
	if isValidBotSidebarSessionCenterMode(in.SessionCenterMode) {
		recentEnabled = mode != "hidden"
	}
	normalized := domain.BotSidebarAppearancePreferences{
		BotLayout:             normalizeBotSidebarLayoutMode(in.BotLayout, defaults.BotLayout),
		SessionCenterMode:     mode,
		RecentSessionsEnabled: recentEnabled,
		HostSwitcherEnabled:   in.HostSwitcherEnabled,
		ViewSwitcherEnabled:   in.ViewSwitcherEnabled,
		HiddenViewModes:       normalizeHiddenViewModes(in.HiddenViewModes),
	}
	return &normalized
}

func applyBotSidebarAppearancePatch(current *domain.BotSidebarAppearancePreferences, patch *domain.BotSidebarAppearancePatch) *domain.BotSidebarAppearancePreferences {
	if patch == nil {
		return normalizeBotSidebarAppearance(current)
	}
	base := defaultBotSidebarAppearance()
	if current != nil {
		base = *normalizeBotSidebarAppearance(current)
	}
	if patch.BotLayout != nil {
		base.BotLayout = normalizeBotSidebarLayoutMode(*patch.BotLayout, base.BotLayout)
	}
	if patch.SessionCenterMode != nil && isValidBotSidebarSessionCenterMode(*patch.SessionCenterMode) {
		base.SessionCenterMode = strings.TrimSpace(*patch.SessionCenterMode)
		base.RecentSessionsEnabled = base.SessionCenterMode != "hidden"
	} else if patch.RecentSessionsEnabled != nil {
		base.RecentSessionsEnabled = *patch.RecentSessionsEnabled
		if !base.RecentSessionsEnabled {
			base.SessionCenterMode = "hidden"
		} else if base.SessionCenterMode == "hidden" || base.SessionCenterMode == "" {
			base.SessionCenterMode = "status_bar"
		}
	}
	if patch.HostSwitcherEnabled != nil {
		base.HostSwitcherEnabled = *patch.HostSwitcherEnabled
	}
	if patch.ViewSwitcherEnabled != nil {
		base.ViewSwitcherEnabled = *patch.ViewSwitcherEnabled
	}
	if patch.HiddenViewModes != nil {
		base.HiddenViewModes = normalizeHiddenViewModes(*patch.HiddenViewModes)
	}
	return &base
}

func defaultBotSidebarPreferences() domain.BotSidebarPreferences {
	return domain.BotSidebarPreferences{
		PinnedBotIDs: []string{defaultPinnedBotID},
		Layout: domain.BotSidebarLayout{
			Groups:       []domain.BotSidebarGroup{},
			BotGroupByID: map[string]string{},
			BotOrder:     []string{},
		},
		Appearance: nil,
		UpdatedAt:  nil,
	}
}

// GetBotSidebarPreferences reads the persisted pinned bots, directory layout, and UI appearance from app_metadata.
func (s *Service) GetBotSidebarPreferences(ctx context.Context) (domain.BotSidebarPreferences, error) {
	raw, found, err := s.st.GetMeta(ctx, botSidebarPreferencesMetaKey)
	if err != nil {
		return domain.BotSidebarPreferences{}, err
	}
	if !found || strings.TrimSpace(raw) == "" {
		return defaultBotSidebarPreferences(), nil
	}
	var parsed domain.BotSidebarPreferences
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return defaultBotSidebarPreferences(), nil
	}
	var updatedAt *string
	if parsed.UpdatedAt != nil && isValidISOTimestamp(*parsed.UpdatedAt) {
		ts := strings.TrimSpace(*parsed.UpdatedAt)
		updatedAt = &ts
	}
	return domain.BotSidebarPreferences{
		PinnedBotIDs: normalizePinnedBotIDs(parsed.PinnedBotIDs),
		Layout:       normalizeBotSidebarLayout(parsed.Layout),
		Appearance:   normalizeBotSidebarAppearance(parsed.Appearance),
		UpdatedAt:    updatedAt,
	}, nil
}

// UpdateBotSidebarPreferences persists pinned bots, directory layout, and UI appearance in app_metadata.
func (s *Service) UpdateBotSidebarPreferences(ctx context.Context, input domain.UpdateBotSidebarPreferencesInput) (domain.BotSidebarPreferences, error) {
	current, err := s.GetBotSidebarPreferences(ctx)
	if err != nil {
		return domain.BotSidebarPreferences{}, err
	}
	pinned := current.PinnedBotIDs
	if input.PinnedBotIDs != nil {
		pinned = normalizePinnedBotIDs(*input.PinnedBotIDs)
	}
	layout := current.Layout
	if input.Layout != nil {
		layout = normalizeBotSidebarLayout(*input.Layout)
	}
	appearance := applyBotSidebarAppearancePatch(current.Appearance, input.Appearance)
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	next := domain.BotSidebarPreferences{
		PinnedBotIDs: pinned,
		Layout:       layout,
		Appearance:   appearance,
		UpdatedAt:    &nowISO,
	}
	encoded, err := json.Marshal(next)
	if err != nil {
		return domain.BotSidebarPreferences{}, fmt.Errorf("marshal bot sidebar preferences: %w", err)
	}
	if err := s.st.SetMeta(ctx, botSidebarPreferencesMetaKey, string(encoded)); err != nil {
		return domain.BotSidebarPreferences{}, err
	}
	if ev, evErr := s.st.Events().Append(ctx, "bot", "sidebar-preferences", "bot.sidebar_preferences_updated", map[string]any{
		"pinnedCount":   len(next.PinnedBotIDs),
		"groupCount":    len(next.Layout.Groups),
		"hasAppearance": next.Appearance != nil,
		"updatedAt":     nowISO,
	}); evErr == nil {
		s.st.Events().Publish(ev)
	}
	return next, nil
}

// GetBotActivity returns a bot's roster summary along with its tasks, runs, approvals, conversations, and memories.
func (s *Service) GetBotActivity(ctx context.Context, botID string) (domain.BotActivity, error) {
	roster, err := s.ListBotRoster(ctx)
	if err != nil {
		return domain.BotActivity{}, err
	}
	var target *domain.BotRosterItem
	for i := range roster {
		if roster[i].ID == botID {
			target = &roster[i]
			break
		}
	}
	if target == nil {
		return domain.BotActivity{}, domain.NewNotFoundError("bot %q not found", botID)
	}

	tasks, err := s.loadBotTasks(ctx, botID, 200)
	if err != nil {
		return domain.BotActivity{}, err
	}
	taskSet := make(map[string]struct{}, len(tasks))
	for _, t := range tasks {
		taskSet[t.ID] = struct{}{}
	}

	runs, err := s.loadRunsForTaskSet(ctx, taskSet)
	if err != nil {
		return domain.BotActivity{}, err
	}
	approvals, err := s.loadBotApprovals(ctx, botID, taskSet)
	if err != nil {
		return domain.BotActivity{}, err
	}
	convs, err := s.loadBotConversations(ctx, botID)
	if err != nil {
		return domain.BotActivity{}, err
	}
	memories, err := s.loadBotMemories(ctx, botID)
	if err != nil {
		return domain.BotActivity{}, err
	}
	skills, err := s.loadBotSkills(ctx, botID)
	if err != nil {
		return domain.BotActivity{}, err
	}
	proposals, err := s.loadBotMemoryProposals(ctx, botID)
	if err != nil {
		return domain.BotActivity{}, err
	}
	schedules, err := s.loadBotSchedules(ctx, botID)
	if err != nil {
		return domain.BotActivity{}, err
	}
	managedRes, _ := s.ResolveBotProjects(ctx, botID)
	managedProjects := managedRes.Projects
	if managedProjects == nil {
		managedProjects = []domain.ProjectInstance{}
	}

	return domain.BotActivity{
		Bot:             *target,
		Tasks:           tasks,
		Runs:            runs,
		Approvals:       approvals,
		Conversations:   convs,
		Memories:        memories,
		Skills:          skills,
		Proposals:       proposals,
		Schedules:       schedules,
		ManagedProjects: managedProjects,
	}, nil
}

// PlanRoute resolves @Bot/@Project mentions, weighted project scoring, ambiguity detection,
// and single vs multi-project portfolio routing plans.
func (s *Service) PlanRoute(ctx context.Context, input domain.RouteInput) (domain.RoutePlan, error) {
	projects, err := s.loadProjects(ctx)
	if err != nil {
		return domain.RoutePlan{}, err
	}
	bots, err := s.ListBots(ctx)
	if err != nil {
		return domain.RoutePlan{}, err
	}
	healthMap, err := s.loadLatestHealthMap(ctx)
	if err != nil {
		return domain.RoutePlan{}, err
	}
	return BuildRoutePlan(input, projects, bots, PlanOptions{ProjectHealth: healthMap}), nil
}

// RouteTask assigns a task to projectId (and optionally botId), clears needs_user -> queued when confirmed,
// writes task_project_links, emits task.routed, and returns the updated InboxTask and RoutePlan.
func (s *Service) RouteTask(ctx context.Context, taskID string, input domain.RouteTaskInput) (domain.RouteTaskResult, error) {
	if strings.TrimSpace(input.ProjectID) == "" {
		return domain.RouteTaskResult{}, domain.NewValidationError("projectId is required")
	}

	task, err := s.getTask(ctx, taskID)
	if err != nil {
		return domain.RouteTaskResult{}, err
	}
	if task == nil {
		return domain.RouteTaskResult{}, domain.NewNotFoundError("task %q not found", taskID)
	}

	project, err := s.getProject(ctx, input.ProjectID)
	if err != nil {
		return domain.RouteTaskResult{}, err
	}
	if project == nil {
		return domain.RouteTaskResult{}, domain.NewNotFoundError("project %q not found", input.ProjectID)
	}

	assignedBotID := task.AssignedBotID
	if input.BotID != nil {
		trimmed := strings.TrimSpace(*input.BotID)
		if trimmed == "" {
			assignedBotID = nil
		} else {
			assignedBotID = &trimmed
		}
	}

	confirmed := input.Confirmed == nil || *input.Confirmed
	nextStatus := task.Status
	if task.Status == "needs_user" && confirmed {
		nextStatus = "queued"
	}
	needsAction := nextStatus == "needs_user" ||
		nextStatus == "approval" ||
		nextStatus == "blocked" ||
		nextStatus == "failed"

	now := nowISO()
	var ev domain.DomainEvent
	if err := s.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(
			ctx,
			`UPDATE tasks
			 SET scope = 'project',
			     primary_project_id = ?,
			     assigned_bot_id = ?,
			     status = ?,
			     needs_action = ?,
			     updated_at = ?
			 WHERE id = ?`,
			project.ID,
			nullPtrArg(assignedBotID),
			nextStatus,
			boolToInt(needsAction),
			now,
			taskID,
		); err != nil {
			return fmt.Errorf("update routed task %q: %w", taskID, err)
		}

		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO task_project_links (task_id, project_id, relation, display_order)
			 VALUES (?, ?, 'primary', 0)
			 ON CONFLICT(task_id, project_id, relation) DO UPDATE SET display_order = excluded.display_order`,
			taskID,
			project.ID,
		); err != nil {
			return fmt.Errorf("upsert task_project_links: %w", err)
		}

		var evErr error
		ev, evErr = s.st.Events().AppendTx(
			ctx,
			tx,
			"task",
			taskID,
			"task.routed",
			map[string]any{
				"taskId":        taskID,
				"projectId":     project.ID,
				"assignedBotId": assignedBotID,
				"status":        nextStatus,
				"confirmed":     confirmed,
			},
		)
		return evErr
	}); err != nil {
		return domain.RouteTaskResult{}, err
	}

	s.st.Events().Publish(ev)

	inboxTask, err := s.loadInboxTask(ctx, taskID)
	if err != nil {
		return domain.RouteTaskResult{}, err
	}

	bots, err := s.ListBots(ctx)
	if err != nil {
		return domain.RouteTaskResult{}, err
	}
	healthMap, err := s.loadLatestHealthMap(ctx)
	if err != nil {
		return domain.RouteTaskResult{}, err
	}

	plan := BuildRoutePlan(
		domain.RouteInput{
			Text:              inboxTask.Title,
			CurrentProjectID:  &project.ID,
			CurrentBotID:      assignedBotID,
			ConversationScope: "project",
		},
		[]domain.ProjectInstance{*project},
		bots,
		PlanOptions{ProjectHealth: healthMap},
	)

	return domain.RouteTaskResult{
		Task:      inboxTask,
		RoutePlan: plan,
	}, nil
}

// --- Internal DB Helpers ---

func (s *Service) loadProjects(ctx context.Context) ([]domain.ProjectInstance, error) {
	if s.disc != nil {
		return s.disc.SearchProjects(ctx, domain.ProjectSearchFilter{})
	}
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir,
		        remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases,
		        logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source,
		        health_summary, health_observed_at, last_seen_at, created_at, updated_at
		 FROM projects ORDER BY created_at DESC, rowid DESC, name ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list projects: %w", err)
	}
	defer rows.Close()

	out := []domain.ProjectInstance{}
	for rows.Next() {
		p, err := scanProjectRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Service) getProject(ctx context.Context, projectID string) (*domain.ProjectInstance, error) {
	if s.disc != nil {
		return s.disc.GetProject(ctx, projectID)
	}
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, root_group_id, host_id, stable_key, name, real_path, workspace_root, git_common_dir,
		        remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags, aliases,
		        logo_ref, user_logo_ref, logo_artifact_id, status, health_status, health_source,
		        health_summary, health_observed_at, last_seen_at, created_at, updated_at
		 FROM projects WHERE id = ?`,
		projectID,
	)
	p, err := scanProjectRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get project %q: %w", projectID, err)
	}
	return &p, nil
}

func (s *Service) loadLatestHealthMap(ctx context.Context) (map[string]domain.ProjectHealthObservation, error) {
	var list []domain.ProjectHealthObservation
	var err error
	if s.disc != nil {
		list, err = s.disc.ListProjectHealth(ctx, "", 500)
	} else {
		list, err = s.queryHealthList(ctx, 500)
	}
	if err != nil {
		return nil, err
	}
	out := make(map[string]domain.ProjectHealthObservation, len(list))
	for _, obs := range list {
		if _, exists := out[obs.ProjectID]; !exists {
			out[obs.ProjectID] = obs
		}
	}
	return out, nil
}

func (s *Service) queryHealthList(ctx context.Context, limit int) ([]domain.ProjectHealthObservation, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, project_id, source, health_status, observed_at, last_error, details_ref, summary, metadata
		 FROM project_health ORDER BY observed_at DESC, rowid DESC LIMIT ?`,
		limit,
	)
	if err != nil {
		return nil, fmt.Errorf("query project health: %w", err)
	}
	defer rows.Close()

	out := []domain.ProjectHealthObservation{}
	for rows.Next() {
		var obs domain.ProjectHealthObservation
		var lastErr, detailsRef, summary sql.NullString
		var metaRaw string
		if err := rows.Scan(
			&obs.ID, &obs.ProjectID, &obs.Source, &obs.HealthStatus, &obs.ObservedAt,
			&lastErr, &detailsRef, &summary, &metaRaw,
		); err != nil {
			return nil, err
		}
		obs.LastError = nullStrPtr(lastErr)
		obs.DetailsRef = nullStrPtr(detailsRef)
		obs.Summary = nullStrPtr(summary)
		obs.Metadata = map[string]any{}
		if metaRaw != "" {
			_ = json.Unmarshal([]byte(metaRaw), &obs.Metadata)
		}
		out = append(out, obs)
	}
	return out, rows.Err()
}

func (s *Service) getTask(ctx context.Context, taskID string) (*domain.Task, error) {
	row := s.st.DB().QueryRowContext(
		ctx,
		`SELECT id, title, description, scope, primary_project_id, parent_task_id,
		        source_conversation_id, schedule_id, occurrence_id, assigned_bot_id,
		        source, status, needs_action, priority, archived_at, metadata,
		        created_at, updated_at, completed_at
		 FROM tasks WHERE id = ?`,
		taskID,
	)
	t, err := scanTaskRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get task %q: %w", taskID, err)
	}
	return &t, nil
}

func (s *Service) loadInboxTask(ctx context.Context, taskID string) (domain.InboxTask, error) {
	t, err := s.getTask(ctx, taskID)
	if err != nil {
		return domain.InboxTask{}, err
	}
	if t == nil {
		return domain.InboxTask{}, domain.NewNotFoundError("task %q not found", taskID)
	}

	var readAtStr string
	var readAtPtr *string
	isRead := false
	err = s.st.DB().QueryRowContext(
		ctx,
		`SELECT read_at FROM read_receipts WHERE task_id = ? AND user_id = 'local-user'`,
		taskID,
	).Scan(&readAtStr)
	if err == nil {
		isRead = true
		readAtPtr = &readAtStr
	}

	lRows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT project_id FROM task_project_links WHERE task_id = ? ORDER BY display_order ASC`,
		taskID,
	)
	if err != nil {
		return domain.InboxTask{}, err
	}
	linked := []string{}
	for lRows.Next() {
		var pid string
		if err := lRows.Scan(&pid); err != nil {
			lRows.Close()
			return domain.InboxTask{}, err
		}
		if !containsString(linked, pid) {
			linked = append(linked, pid)
		}
	}
	lRows.Close()
	if len(linked) == 0 && t.PrimaryProjectID != nil && *t.PrimaryProjectID != "" {
		linked = []string{*t.PrimaryProjectID}
	}

	var childCount, activeRuns, pendingApprovals int
	_ = s.st.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM tasks WHERE parent_task_id = ?`, taskID).Scan(&childCount)
	_ = s.st.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM runs WHERE task_id = ? AND status IN ('queued','running','checkpointing','handoff')`, taskID).Scan(&activeRuns)
	_ = s.st.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM approvals WHERE task_id = ? AND status = 'pending'`, taskID).Scan(&pendingApprovals)

	return domain.InboxTask{
		Task:                 *t,
		IsRead:               isRead,
		ReadAt:               readAtPtr,
		LinkedProjectIds:     linked,
		ChildCount:           childCount,
		ActiveRunCount:       activeRuns,
		PendingApprovalCount: pendingApprovals,
	}, nil
}

func (s *Service) loadBotTasks(ctx context.Context, botID string, limit int) ([]domain.Task, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, title, description, scope, primary_project_id, parent_task_id,
		        source_conversation_id, schedule_id, occurrence_id, assigned_bot_id,
		        source, status, needs_action, priority, archived_at, metadata,
		        created_at, updated_at, completed_at
		 FROM tasks
		 WHERE assigned_bot_id = ? AND archived_at IS NULL
		 ORDER BY updated_at DESC
		 LIMIT ?`,
		botID,
		limit,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot tasks: %w", err)
	}
	defer rows.Close()

	out := []domain.Task{}
	for rows.Next() {
		t, err := scanTaskRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Service) loadRunsForTaskSet(ctx context.Context, taskSet map[string]struct{}) ([]domain.Run, error) {
	if len(taskSet) == 0 {
		return []domain.Run{}, nil
	}
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id,
		        worktree_id, status, continues_run_id, started_at, completed_at, project_id,
		        request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
		        metrics, created_at, updated_at
		 FROM runs ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot runs: %w", err)
	}
	defer rows.Close()

	out := []domain.Run{}
	for rows.Next() {
		var r domain.Run
		var convID, nativeSess, wtID, contRun, startedAt, completedAt, projID, reqID, errStr, errCode sql.NullString
		var estCost sql.NullFloat64
		var metricsRaw string
		if err := rows.Scan(
			&r.ID, &r.TaskID, &convID, &r.Provider, &r.AccountID, &r.Model, &nativeSess,
			&wtID, &r.Status, &contRun, &startedAt, &completedAt, &projID,
			&reqID, &errStr, &errCode, &estCost, &r.ToolCallCount, &r.ChangedFilesCount,
			&metricsRaw, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if _, ok := taskSet[r.TaskID]; !ok {
			continue
		}
		r.ConversationID = nullStrPtr(convID)
		r.NativeSessionID = nullStrPtr(nativeSess)
		r.WorktreeID = nullStrPtr(wtID)
		r.ContinuesRunID = nullStrPtr(contRun)
		r.StartedAt = nullStrPtr(startedAt)
		r.CompletedAt = nullStrPtr(completedAt)
		r.ProjectID = nullStrPtr(projID)
		r.RequestID = nullStrPtr(reqID)
		r.Error = nullStrPtr(errStr)
		r.ErrorCode = nullStrPtr(errCode)
		if estCost.Valid {
			v := estCost.Float64
			r.EstimatedCost = &v
		}
		r.Metrics = map[string]any{}
		if metricsRaw != "" {
			_ = json.Unmarshal([]byte(metricsRaw), &r.Metrics)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Service) loadBotApprovals(ctx context.Context, botID string, taskSet map[string]struct{}) ([]domain.ApprovalRequest, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, task_id, run_id, conversation_id, project_id, worktree_id, bot_id, provider,
		        account_id, model, actor, action, risk_level, status, summary, request_payload,
		        untrusted_source, decided_by, decision_note, decided_at, created_at, updated_at
		 FROM approvals ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot approvals: %w", err)
	}
	defer rows.Close()

	out := []domain.ApprovalRequest{}
	for rows.Next() {
		var a domain.ApprovalRequest
		var runID, convID, projID, wtID, aBotID, provider, acctID, model, decidedBy, decNote, decAt sql.NullString
		var payloadRaw string
		var untrusted int
		if err := rows.Scan(
			&a.ID, &a.TaskID, &runID, &convID, &projID, &wtID, &aBotID, &provider,
			&acctID, &model, &a.Actor, &a.Action, &a.RiskLevel, &a.Status, &a.Summary,
			&payloadRaw, &untrusted, &decidedBy, &decNote, &decAt, &a.CreatedAt, &a.UpdatedAt,
		); err != nil {
			return nil, err
		}
		a.RunID = nullStrPtr(runID)
		a.ConversationID = nullStrPtr(convID)
		a.ProjectID = nullStrPtr(projID)
		a.WorktreeID = nullStrPtr(wtID)
		a.BotID = nullStrPtr(aBotID)
		a.Provider = nullStrPtr(provider)
		a.AccountID = nullStrPtr(acctID)
		a.Model = nullStrPtr(model)
		a.UntrustedSource = untrusted != 0
		a.DecidedBy = nullStrPtr(decidedBy)
		a.DecisionNote = nullStrPtr(decNote)
		a.DecidedAt = nullStrPtr(decAt)
		a.RequestPayload = map[string]any{}
		if payloadRaw != "" {
			_ = json.Unmarshal([]byte(payloadRaw), &a.RequestPayload)
		}
		_, taskMatch := taskSet[a.TaskID]
		if (a.BotID != nil && *a.BotID == botID) || taskMatch {
			out = append(out, a)
		}
	}
	return out, rows.Err()
}

func (s *Service) loadBotConversations(ctx context.Context, botID string) ([]domain.Conversation, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, bot_id, title, scope, project_id, created_at, updated_at
		 FROM conversations WHERE bot_id = ? ORDER BY updated_at DESC`,
		botID,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot conversations: %w", err)
	}
	defer rows.Close()

	out := []domain.Conversation{}
	for rows.Next() {
		var c domain.Conversation
		var bID, pID sql.NullString
		if err := rows.Scan(&c.ID, &bID, &c.Title, &c.Scope, &pID, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		c.BotID = nullStrPtr(bID)
		c.ProjectID = nullStrPtr(pID)
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Service) loadBotMemories(ctx context.Context, botID string) ([]domain.BotMemoryEntry, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		store.SelectBotMemories+" WHERE bot_id = ? ORDER BY updated_at DESC",
		botID,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot memories: %w", err)
	}
	defer rows.Close()

	out := []domain.BotMemoryEntry{}
	for rows.Next() {
		m, err := store.ScanBotMemory(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Service) loadBotSkills(ctx context.Context, botID string) ([]domain.BotSkill, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, bot_id, name, description, version, triggers, content_ref, content,
		        parameters, secret_refs, enabled, created_at, updated_at
		 FROM bot_skills WHERE bot_id = ? ORDER BY updated_at DESC`,
		botID,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot skills: %w", err)
	}
	defer rows.Close()

	out := []domain.BotSkill{}
	for rows.Next() {
		var sk domain.BotSkill
		var triggersRaw, paramsRaw, refsRaw string
		var enabled int
		if err := rows.Scan(
			&sk.ID, &sk.BotID, &sk.Name, &sk.Description, &sk.Version, &triggersRaw,
			&sk.ContentRef, &sk.Content, &paramsRaw, &refsRaw, &enabled, &sk.CreatedAt, &sk.UpdatedAt,
		); err != nil {
			return nil, err
		}
		sk.Triggers = parseStrings(triggersRaw)
		sk.SecretRefs = parseStrings(refsRaw)
		sk.Enabled = enabled != 0
		sk.Parameters = map[string]string{}
		if paramsRaw != "" {
			_ = json.Unmarshal([]byte(paramsRaw), &sk.Parameters)
		}
		out = append(out, sk)
	}
	return out, rows.Err()
}

func (s *Service) loadBotMemoryProposals(ctx context.Context, botID string) ([]domain.MemoryProposal, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, bot_id, conversation_id, task_id, action, target_scope, target_project_id,
		        target_memory_id, target_skill_id, proposed_content, proposed_summary,
		        proposed_skill_name, category, reason, status, created_at, resolved_at
		 FROM bot_memory_proposals WHERE bot_id = ? ORDER BY created_at DESC`,
		botID,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot memory proposals: %w", err)
	}
	defer rows.Close()

	out := []domain.MemoryProposal{}
	for rows.Next() {
		var p domain.MemoryProposal
		var convID, taskID, projID, memID, skillID, propSum, propSkill, resolvedAt sql.NullString
		if err := rows.Scan(
			&p.ID, &p.BotID, &convID, &taskID, &p.Action, &p.TargetScope, &projID,
			&memID, &skillID, &p.ProposedContent, &propSum, &propSkill,
			&p.Category, &p.Reason, &p.Status, &p.CreatedAt, &resolvedAt,
		); err != nil {
			return nil, err
		}
		p.ConversationID = nullStrPtr(convID)
		p.TaskID = nullStrPtr(taskID)
		p.TargetProjectID = nullStrPtr(projID)
		p.TargetMemoryID = nullStrPtr(memID)
		p.TargetSkillID = nullStrPtr(skillID)
		p.ProposedSummary = nullStrPtr(propSum)
		p.ProposedSkillName = nullStrPtr(propSkill)
		p.ResolvedAt = nullStrPtr(resolvedAt)
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Service) loadBotSchedules(ctx context.Context, botID string) ([]domain.Schedule, error) {
	rows, err := s.st.DB().QueryContext(
		ctx,
		`SELECT id, name, prompt_template, cron, timezone, enabled, target_scope,
		        project_scope_mode, filter_tags, target_project_ids, bot_id,
		        inherit_bot_memory, inherit_bot_skills, executor_override_json, report_conversation_id,
		        notify_policy, concurrency_policy, misfire_policy, max_active_occurrences,
		        next_run_at, last_run_at, created_at, updated_at
		 FROM schedules WHERE bot_id = ? ORDER BY created_at DESC`,
		botID,
	)
	if err != nil {
		return nil, fmt.Errorf("load bot schedules: %w", err)
	}
	defer rows.Close()

	out := []domain.Schedule{}
	for rows.Next() {
		var sc domain.Schedule
		var enabled, inhMem, inhSkills int
		var filterTagsRaw, targetProjsRaw string
		var execOverRaw, repConv, nextRun, lastRun sql.NullString
		if err := rows.Scan(
			&sc.ID, &sc.Name, &sc.PromptTemplate, &sc.Cron, &sc.Timezone, &enabled, &sc.TargetScope,
			&sc.ProjectScopeMode, &filterTagsRaw, &targetProjsRaw, &sc.BotID,
			&inhMem, &inhSkills, &execOverRaw, &repConv,
			&sc.NotifyPolicy, &sc.ConcurrencyPolicy, &sc.MisfirePolicy, &sc.MaxActiveOccurrences,
			&nextRun, &lastRun, &sc.CreatedAt, &sc.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if sc.NotifyPolicy != "on_report" && sc.NotifyPolicy != "on_failure" {
			sc.NotifyPolicy = "always"
		}
		sc.Enabled = enabled != 0
		sc.InheritBotMemory = inhMem != 0
		sc.InheritBotSkills = inhSkills != 0
		sc.FilterTags = parseStrings(filterTagsRaw)
		sc.TargetProjectIDs = parseStrings(targetProjsRaw)
		sc.ReportConversationID = nullStrPtr(repConv)
		sc.NextRunAt = nullStrPtr(nextRun)
		sc.LastRunAt = nullStrPtr(lastRun)
		if execOverRaw.Valid && strings.TrimSpace(execOverRaw.String) != "" && execOverRaw.String != "null" {
			var spec domain.DynamicExecutorSpec
			if json.Unmarshal([]byte(execOverRaw.String), &spec) == nil {
				sc.ExecutorOverride = &spec
			}
		}
		out = append(out, sc)
	}
	return out, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func normalizeStarterPrompts(in []domain.BotStarterPrompt) []domain.BotStarterPrompt {
	out := []domain.BotStarterPrompt{}
	for _, item := range in {
		label := strings.TrimSpace(item.Label)
		prompt := strings.TrimSpace(item.Prompt)
		if label == "" || prompt == "" {
			continue
		}
		out = append(out, domain.BotStarterPrompt{Label: label, Prompt: prompt})
		if len(out) >= 4 {
			break
		}
	}
	return out
}

func normalizeUISurfaceRaw(raw json.RawMessage) json.RawMessage {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" || !json.Valid([]byte(trimmed)) {
		return nil
	}
	return json.RawMessage(trimmed)
}

func scanBotRow(row rowScanner) (domain.BotProfile, error) {
	var b domain.BotProfile
	var enabledInt int
	var avatar, desc, instructions, chatIntro, customRole, defInstanceID, defProvider, defModel, policyRef, provider, model, permMode, fallback, uiSurfaceRaw sql.NullString
	var starterPromptsRaw, scopeRaw, skillIDsRaw, memPolicyRaw, defModelOptsRaw, tagsRaw, capsRaw, allowedGroupsRaw, allowedTagsRaw, whitelistRaw, skillsRaw, triggerRaw string
	if err := row.Scan(
		&b.ID, &b.Name, &b.Role, &enabledInt, &avatar, &desc, &instructions, &chatIntro, &starterPromptsRaw, &customRole,
		&scopeRaw, &skillIDsRaw, &memPolicyRaw, &defInstanceID, &defProvider, &defModel, &defModelOptsRaw,
		&policyRef, &tagsRaw, &capsRaw,
		&provider, &model, &allowedGroupsRaw, &allowedTagsRaw, &whitelistRaw, &skillsRaw,
		&permMode, &triggerRaw, &fallback, &uiSurfaceRaw, &b.CreatedAt, &b.UpdatedAt,
	); err != nil {
		return domain.BotProfile{}, err
	}
	b.Enabled = enabledInt != 0
	b.Avatar = nullStrPtr(avatar)
	if desc.Valid {
		b.Description = desc.String
	}
	if instructions.Valid {
		b.Instructions = instructions.String
	}
	b.ChatIntro = nullStrPtr(chatIntro)
	var parsedPrompts []domain.BotStarterPrompt
	if strings.TrimSpace(starterPromptsRaw) != "" {
		_ = json.Unmarshal([]byte(starterPromptsRaw), &parsedPrompts)
	}
	b.StarterPrompts = normalizeStarterPrompts(parsedPrompts)
	b.CustomRoleLabel = nullStrPtr(customRole)
	sc := domain.DefaultBotProjectScope()
	if strings.TrimSpace(scopeRaw) != "" {
		_ = json.Unmarshal([]byte(scopeRaw), &sc)
	}
	if sc.Mode == "" {
		sc.Mode = "all"
	}
	b.ProjectScope = &sc

	b.SkillIDs = parseStrings(skillIDsRaw)

	mp := domain.DefaultBotMemoryPolicy()
	if strings.TrimSpace(memPolicyRaw) != "" {
		_ = json.Unmarshal([]byte(memPolicyRaw), &mp)
	}
	b.MemoryPolicy = &mp

	b.PolicyRef = nullStrPtr(policyRef)
	b.Tags = parseStrings(tagsRaw)
	b.Capabilities = parseStrings(capsRaw)
	b.DefaultInstanceID = nullStrPtr(defInstanceID)
	pVal := firstNonEmptyStr(defProvider.String, provider.String)
	mVal := firstNonEmptyStr(defModel.String, model.String)
	b.DefaultProvider = pVal
	b.Provider = pVal
	b.DefaultModel = mVal
	b.Model = mVal
	if strings.TrimSpace(defModelOptsRaw) != "" {
		var opts []domain.BotModelOption
		if jsonErr := json.Unmarshal([]byte(defModelOptsRaw), &opts); jsonErr == nil && len(opts) > 0 {
			b.DefaultModelOptions = opts
		}
	}
	b.AllowedRootGroupIDs = parseStrings(allowedGroupsRaw)
	b.AllowedTags = parseStrings(allowedTagsRaw)
	b.ToolWhitelist = parseStrings(whitelistRaw)
	b.Skills = parseStrings(skillsRaw)
	if permMode.Valid {
		b.PermissionMode = permMode.String
	}
	b.TriggerStatuses = parseStrings(triggerRaw)
	b.FallbackBotID = nullStrPtr(fallback)
	if uiSurfaceRaw.Valid {
		b.UISurface = normalizeUISurfaceRaw(json.RawMessage(uiSurfaceRaw.String))
	}
	return b, nil
}

func nonNilSlice(s []string) []string {
	if s == nil {
		return []string{}
	}
	cp := make([]string, len(s))
	copy(cp, s)
	return cp
}

func scanProjectRow(row rowScanner) (domain.ProjectInstance, error) {
	var p domain.ProjectInstance
	var gitCommon, remoteURL, defBranch, logoRef, userLogoRef, logoArtID sql.NullString
	var healthSource, healthSummary, healthObsAt, lastSeenAt sql.NullString
	var derivedRaw, userTagsRaw, aliasesRaw string
	if err := row.Scan(
		&p.ID, &p.RootGroupID, &p.HostID, &p.StableKey, &p.Name, &p.RealPath, &p.WorkspaceRoot,
		&gitCommon, &remoteURL, &defBranch, &p.ScanFingerprint, &p.Kind,
		&derivedRaw, &userTagsRaw, &aliasesRaw, &logoRef, &userLogoRef, &logoArtID,
		&p.Status, &p.HealthStatus, &healthSource, &healthSummary, &healthObsAt,
		&lastSeenAt, &p.CreatedAt, &p.UpdatedAt,
	); err != nil {
		return domain.ProjectInstance{}, err
	}
	p.GitCommonDir = nullStrPtr(gitCommon)
	p.RemoteURL = nullStrPtr(remoteURL)
	p.DefaultBranch = nullStrPtr(defBranch)
	p.LogoRef = nullStrPtr(logoRef)
	p.UserLogoRef = nullStrPtr(userLogoRef)
	p.LogoArtifactID = nullStrPtr(logoArtID)
	p.HealthSource = nullStrPtr(healthSource)
	p.HealthSummary = nullStrPtr(healthSummary)
	p.HealthObservedAt = nullStrPtr(healthObsAt)
	p.LastSeenAt = nullStrPtr(lastSeenAt)
	p.DerivedTags = parseStrings(derivedRaw)
	p.UserTags = parseStrings(userTagsRaw)
	p.Aliases = parseStrings(aliasesRaw)
	return p, nil
}

func scanTaskRow(row rowScanner) (domain.Task, error) {
	var t domain.Task
	var primaryProj, parentTask, sourceConv, schedID, occID, botID, archivedAt, completedAt sql.NullString
	var needsActionInt int
	var metaRaw string
	if err := row.Scan(
		&t.ID, &t.Title, &t.Description, &t.Scope, &primaryProj, &parentTask,
		&sourceConv, &schedID, &occID, &botID, &t.Source, &t.Status,
		&needsActionInt, &t.Priority, &archivedAt, &metaRaw, &t.CreatedAt, &t.UpdatedAt, &completedAt,
	); err != nil {
		return domain.Task{}, err
	}
	t.PrimaryProjectID = nullStrPtr(primaryProj)
	t.ParentTaskID = nullStrPtr(parentTask)
	t.SourceConversationID = nullStrPtr(sourceConv)
	t.ScheduleID = nullStrPtr(schedID)
	t.OccurrenceID = nullStrPtr(occID)
	t.AssignedBotID = nullStrPtr(botID)
	t.NeedsAction = needsActionInt != 0
	t.ArchivedAt = nullStrPtr(archivedAt)
	t.CompletedAt = nullStrPtr(completedAt)
	t.Metadata = map[string]any{}
	if metaRaw != "" {
		_ = json.Unmarshal([]byte(metaRaw), &t.Metadata)
	}
	return t, nil
}

func parseStrings(raw string) []string {
	out := []string{}
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	if out == nil {
		return []string{}
	}
	return out
}

func mustMarshalStrings(s []string) string {
	if s == nil {
		return "[]"
	}
	b, err := json.Marshal(s)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func nullStrPtr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}

func nullPtrArg(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullStringArg(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}
