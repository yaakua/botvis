package execution

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

const (
	defaultAccountLeaseTTL    = 30 * time.Minute
	defaultStaleQuotaDuration = 60 * time.Minute
)

// NormalizeProviderID maps known provider aliases to canonical Botvis provider IDs.
func NormalizeProviderID(provider string) string {
	lower := strings.ToLower(strings.TrimSpace(provider))
	switch lower {
	case "claudeagent", "claude-agent", "claude-code":
		return "claude"
	case "openai-codex", "codex-cli":
		return "codex"
	case "cursor-agent":
		return "cursor"
	case "agy":
		return "antigravity"
	case "kiro-cli":
		return "kiro"
	default:
		return lower
	}
}

// AccountSelectionCriteria drives account selection, budget enforcement, and atomic lease reservation.
type AccountSelectionCriteria struct {
	RunID               string
	Provider            string
	PreferredAccountID  string
	ExcludeAccountIDs   []string
	Model               string
	RequiredTools       []string
	RequireNativeResume bool
	EstimatedCostUSD    float64
	WorkspaceID         string
	BotID               string
	ProjectID           string
	TTL                 time.Duration
}

// AccountSelectionResult captures the selected account, lease, resolved model, and budget flags.
type AccountSelectionResult struct {
	Account          domain.AgentAccount
	Lease            domain.AccountLease
	Provider         string
	Model            string
	BudgetWarnings   []string
	RequiresApproval bool
}

// BudgetCheckResult reports whether a projected spend satisfies all matching BudgetPolicies.
type BudgetCheckResult struct {
	Allowed          bool
	RequiresApproval bool
	Violations       []string
	Warnings         []string
}

// AccountBroker manages credential-ref accounts, concurrency leases, quotas, budgets, and failover.
type AccountBroker struct {
	st                  *store.Store
	keychain            *KeychainStore
	validator           *KeychainValidator
	providers           *ProviderRegistry
	defaultLeaseTTL     time.Duration
	staleQuotaThreshold time.Duration
	now                 func() time.Time
}

// NewAccountBroker constructs an AccountBroker backed by st.
func NewAccountBroker(
	st *store.Store,
	keychain *KeychainStore,
	providers *ProviderRegistry,
	defaultLeaseTTL time.Duration,
	now func() time.Time,
) *AccountBroker {
	if defaultLeaseTTL <= 0 {
		defaultLeaseTTL = defaultAccountLeaseTTL
	}
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	if keychain == nil {
		keychain = NewKeychainStore("", nil)
	}
	return &AccountBroker{
		st:                  st,
		keychain:            keychain,
		validator:           NewKeychainValidator(),
		providers:           providers,
		defaultLeaseTTL:     defaultLeaseTTL,
		staleQuotaThreshold: defaultStaleQuotaDuration,
		now:                 now,
	}
}

// RegisterAccount validates credentialRef/displayName against plaintext secrets and persists the account.
func (b *AccountBroker) RegisterAccount(ctx context.Context, input domain.RegisterAccountInput) (domain.AgentAccount, error) {
	provider := NormalizeProviderID(input.Provider)
	if provider == "" {
		return domain.AgentAccount{}, domain.NewValidationError("provider is required")
	}
	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		return domain.AgentAccount{}, domain.NewValidationError("displayName is required")
	}
	if ContainsPlaintextSecret(displayName) {
		return domain.AgentAccount{}, &domain.PlaintextSecretError{
			Message: "displayName must not contain plaintext secrets",
		}
	}
	if err := b.validator.ValidateCredentialRef(input.CredentialRef); err != nil {
		return domain.AgentAccount{}, err
	}

	maxRuns := input.MaxConcurrentRuns
	if maxRuns == 0 {
		maxRuns = 1
	}
	if maxRuns < 1 {
		return domain.AgentAccount{}, domain.NewValidationError("maxConcurrentRuns must be >= 1")
	}

	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	health := "healthy"
	if !enabled {
		health = "disabled"
	}
	hostID := strings.TrimSpace(input.HostID)
	if hostID == "" {
		hostID = "local"
	}
	acctID := strings.TrimSpace(input.ID)
	if acctID == "" {
		acctID = newID("acct")
	}
	models := []string{}
	if len(input.Models) > 0 {
		models = make([]string, len(input.Models))
		copy(models, input.Models)
	}

	nowTS := b.now().UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)
	acct := domain.AgentAccount{
		ID:                acctID,
		Provider:          provider,
		DisplayName:       displayName,
		CredentialRef:     strings.TrimSpace(input.CredentialRef),
		HostID:            hostID,
		Enabled:           enabled,
		Health:            health,
		MaxConcurrentRuns: maxRuns,
		Models:            models,
		Priority:          input.Priority,
		CreatedAt:         nowISO,
		UpdatedAt:         nowISO,
	}

	var ev domain.DomainEvent
	err := b.st.InTx(ctx, func(tx *sql.Tx) error {
		if err := upsertAccountTx(ctx, tx, acct); err != nil {
			return err
		}
		var appendErr error
		ev, appendErr = b.st.Events().AppendTx(ctx, tx, "account", acct.ID, "account.created", map[string]any{
			"accountId": acct.ID,
			"provider":  acct.Provider,
		}, nowTS)
		return appendErr
	})
	if err != nil {
		return domain.AgentAccount{}, err
	}
	b.st.Events().Publish(ev)
	return acct, nil
}

// GetAccount loads an account by ID, returning nil if not found.
func (b *AccountBroker) GetAccount(ctx context.Context, accountID string) (*domain.AgentAccount, error) {
	row := b.st.DB().QueryRowContext(
		ctx,
		`SELECT id, provider, display_name, credential_ref, host_id, enabled, health,
			max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at
		 FROM accounts WHERE id = ?`,
		accountID,
	)
	a, err := scanAccount(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get account %q: %w", accountID, err)
	}
	return &a, nil
}

// ListAccounts returns accounts ordered by priority descending then id ascending, optionally filtered by provider.
func (b *AccountBroker) ListAccounts(ctx context.Context, provider string) ([]domain.AgentAccount, error) {
	normProv := NormalizeProviderID(provider)
	var rows *sql.Rows
	var err error
	if normProv != "" {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, provider, display_name, credential_ref, host_id, enabled, health,
				max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at
			 FROM accounts WHERE provider = ? ORDER BY priority DESC, id ASC`,
			normProv,
		)
	} else {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, provider, display_name, credential_ref, host_id, enabled, health,
				max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at
			 FROM accounts ORDER BY priority DESC, id ASC`,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list accounts: %w", err)
	}
	defer rows.Close()

	out := []domain.AgentAccount{}
	for rows.Next() {
		a, err := scanAccount(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// SetAccountEnabled enables or disables an account.
func (b *AccountBroker) SetAccountEnabled(ctx context.Context, accountID string, enabled bool) (domain.AgentAccount, error) {
	acct, err := b.GetAccount(ctx, accountID)
	if err != nil {
		return domain.AgentAccount{}, err
	}
	if acct == nil {
		return domain.AgentAccount{}, &domain.AccountUnavailableError{AccountID: accountID, NotFound: true}
	}
	acct.Enabled = enabled
	if !enabled {
		acct.Health = "disabled"
	} else if acct.Health == "disabled" {
		acct.Health = "healthy"
	}
	acct.UpdatedAt = b.now().UTC().Format(time.RFC3339Nano)
	err = b.st.InTx(ctx, func(tx *sql.Tx) error {
		return upsertAccountTx(ctx, tx, *acct)
	})
	return *acct, err
}

// SetAccountHealth updates the health status of an account.
func (b *AccountBroker) SetAccountHealth(ctx context.Context, accountID string, health string) (domain.AgentAccount, error) {
	acct, err := b.GetAccount(ctx, accountID)
	if err != nil {
		return domain.AgentAccount{}, err
	}
	if acct == nil {
		return domain.AgentAccount{}, &domain.AccountUnavailableError{AccountID: accountID, NotFound: true}
	}
	acct.Health = health
	if health == "disabled" {
		acct.Enabled = false
	}
	acct.UpdatedAt = b.now().UTC().Format(time.RFC3339Nano)
	err = b.st.InTx(ctx, func(tx *sql.Tx) error {
		return upsertAccountTx(ctx, tx, *acct)
	})
	return *acct, err
}

// RecordQuotaSnapshot records a new QuotaSnapshot for an account.
func (b *AccountBroker) RecordQuotaSnapshot(ctx context.Context, snap domain.QuotaSnapshot) (domain.QuotaSnapshot, error) {
	if strings.TrimSpace(snap.ID) == "" {
		snap.ID = newID("qsnap")
	}
	if strings.TrimSpace(snap.Provider) == "" {
		if acct, err := b.GetAccount(ctx, snap.AccountID); err == nil && acct != nil {
			snap.Provider = acct.Provider
		} else {
			snap.Provider = "unknown"
		}
	} else {
		snap.Provider = NormalizeProviderID(snap.Provider)
	}
	if snap.ObservedAt == "" {
		snap.ObservedAt = b.now().UTC().Format(time.RFC3339Nano)
	}
	if snap.Confidence == "" {
		snap.Confidence = "reported"
	}
	if snap.Window == "" {
		snap.Window = "session"
	}

	var rem any
	if snap.Remaining != nil {
		rem = *snap.Remaining
	}
	_, err := b.st.DB().ExecContext(
		ctx,
		`INSERT INTO quota_snapshots (id, account_id, provider, model, window, remaining, reset_at, observed_at, confidence)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
			remaining = excluded.remaining,
			reset_at = excluded.reset_at,
			observed_at = excluded.observed_at,
			confidence = excluded.confidence`,
		snap.ID, snap.AccountID, snap.Provider, nullStrPtr(snap.Model),
		snap.Window, rem, nullStrPtr(snap.ResetAt), snap.ObservedAt, snap.Confidence,
	)
	if err != nil {
		return domain.QuotaSnapshot{}, fmt.Errorf("save quota snapshot: %w", err)
	}
	return snap, nil
}

// ListQuotaSnapshots returns quota snapshots ordered newest first, optionally filtered by accountID.
func (b *AccountBroker) ListQuotaSnapshots(ctx context.Context, accountID string) ([]domain.QuotaSnapshot, error) {
	var rows *sql.Rows
	var err error
	if strings.TrimSpace(accountID) != "" {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, account_id, provider, model, window, remaining, reset_at, observed_at, confidence
			 FROM quota_snapshots WHERE account_id = ? ORDER BY observed_at DESC`,
			accountID,
		)
	} else {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, account_id, provider, model, window, remaining, reset_at, observed_at, confidence
			 FROM quota_snapshots ORDER BY observed_at DESC`,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list quota snapshots: %w", err)
	}
	defer rows.Close()

	out := []domain.QuotaSnapshot{}
	for rows.Next() {
		q, err := scanQuotaSnapshot(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, q)
	}
	return out, rows.Err()
}

// GetLatestQuotaSnapshots returns the latest snapshot per (window, model) for accountID,
// marking old snapshots as "stale".
func (b *AccountBroker) GetLatestQuotaSnapshots(ctx context.Context, accountID string) ([]domain.QuotaSnapshot, error) {
	all, err := b.ListQuotaSnapshots(ctx, accountID)
	if err != nil {
		return nil, err
	}
	nowTS := b.now().UTC()
	latestByKey := map[string]domain.QuotaSnapshot{}
	var keys []string
	for _, snap := range all {
		modelKey := "*"
		if snap.Model != nil && *snap.Model != "" {
			modelKey = *snap.Model
		}
		k := snap.Window + ":" + modelKey
		existing, ok := latestByKey[k]
		if !ok {
			latestByKey[k] = snap
			keys = append(keys, k)
		} else if snap.ObservedAt >= existing.ObservedAt {
			latestByKey[k] = snap
		}
	}
	out := make([]domain.QuotaSnapshot, 0, len(keys))
	for _, k := range keys {
		s := latestByKey[k]
		if obsTS, err := parseTS(s.ObservedAt); err == nil {
			if nowTS.Sub(obsTS) > b.staleQuotaThreshold && s.Confidence != "stale" {
				s.Confidence = "stale"
			}
		}
		out = append(out, s)
	}
	return out, nil
}

// IsAccountQuotaExhausted reports whether any active latest snapshot reports remaining <= 0.
func (b *AccountBroker) IsAccountQuotaExhausted(ctx context.Context, accountID string, model string) (bool, error) {
	latest, err := b.GetLatestQuotaSnapshots(ctx, accountID)
	if err != nil {
		return false, err
	}
	nowISO := b.now().UTC().Format(time.RFC3339Nano)
	for _, snap := range latest {
		if snap.Model != nil && *snap.Model != "" && model != "" && *snap.Model != model {
			continue
		}
		if snap.ResetAt != nil && *snap.ResetAt != "" && *snap.ResetAt <= nowISO {
			continue
		}
		if snap.Remaining != nil && *snap.Remaining <= 0 {
			return true, nil
		}
	}
	return false, nil
}

func (b *AccountBroker) remainingQuotaScore(ctx context.Context, accountID, model string) float64 {
	latest, err := b.GetLatestQuotaSnapshots(ctx, accountID)
	if err != nil {
		return math.MaxFloat64
	}
	nowISO := b.now().UTC().Format(time.RFC3339Nano)
	minRemaining := math.MaxFloat64
	found := false
	for _, snap := range latest {
		if snap.Model != nil && *snap.Model != "" && model != "" && *snap.Model != model {
			continue
		}
		if snap.ResetAt != nil && *snap.ResetAt != "" && *snap.ResetAt <= nowISO {
			continue
		}
		if snap.Remaining != nil {
			if !found || *snap.Remaining < minRemaining {
				minRemaining = *snap.Remaining
				found = true
			}
		}
	}
	if !found {
		return math.MaxFloat64
	}
	return minRemaining
}

// SetBudgetPolicy creates or updates a BudgetPolicy for (scope, scopeId).
func (b *AccountBroker) SetBudgetPolicy(ctx context.Context, policy domain.BudgetPolicy) (domain.BudgetPolicy, error) {
	if strings.TrimSpace(policy.Scope) == "" || strings.TrimSpace(policy.ScopeID) == "" {
		return domain.BudgetPolicy{}, domain.NewValidationError("budget scope and scopeId are required")
	}
	if policy.Period == "" {
		policy.Period = "monthly"
	}
	if policy.ID == "" {
		existing, err := b.getBudget(ctx, policy.Scope, policy.ScopeID)
		if err != nil {
			return domain.BudgetPolicy{}, err
		}
		if existing != nil {
			policy.ID = existing.ID
		} else {
			policy.ID = newID("budget")
		}
	}
	policy.UpdatedAt = b.now().UTC().Format(time.RFC3339Nano)

	var reqAbove any
	if policy.RequireApprovalAboveUSD != nil {
		reqAbove = *policy.RequireApprovalAboveUSD
	}
	_, err := b.st.DB().ExecContext(
		ctx,
		`INSERT INTO budgets (id, scope, scope_id, limit_usd, spent_usd, period, hard_limit, require_approval_above_usd, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(scope, scope_id) DO UPDATE SET
			limit_usd = excluded.limit_usd,
			spent_usd = excluded.spent_usd,
			period = excluded.period,
			hard_limit = excluded.hard_limit,
			require_approval_above_usd = excluded.require_approval_above_usd,
			updated_at = excluded.updated_at`,
		policy.ID, policy.Scope, policy.ScopeID, policy.LimitUSD, policy.SpentUSD,
		policy.Period, boolInt(policy.HardLimit), reqAbove, policy.UpdatedAt,
	)
	if err != nil {
		return domain.BudgetPolicy{}, fmt.Errorf("save budget policy: %w", err)
	}
	return policy, nil
}

// ListBudgetPolicies returns all persisted BudgetPolicies.
func (b *AccountBroker) ListBudgetPolicies(ctx context.Context) ([]domain.BudgetPolicy, error) {
	rows, err := b.st.DB().QueryContext(
		ctx,
		`SELECT id, scope, scope_id, limit_usd, spent_usd, period, hard_limit, require_approval_above_usd, updated_at
		 FROM budgets ORDER BY scope ASC, scope_id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list budgets: %w", err)
	}
	defer rows.Close()

	out := []domain.BudgetPolicy{}
	for rows.Next() {
		bp, err := scanBudgetPolicy(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, bp)
	}
	return out, rows.Err()
}

func (b *AccountBroker) getBudget(ctx context.Context, scope, scopeID string) (*domain.BudgetPolicy, error) {
	row := b.st.DB().QueryRowContext(
		ctx,
		`SELECT id, scope, scope_id, limit_usd, spent_usd, period, hard_limit, require_approval_above_usd, updated_at
		 FROM budgets WHERE scope = ? AND scope_id = ?`,
		scope, scopeID,
	)
	bp, err := scanBudgetPolicy(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &bp, nil
}

// CheckBudgets evaluates estimatedCostUSD against global, workspace, bot, and project budgets.
func (b *AccountBroker) CheckBudgets(ctx context.Context, estimatedCostUSD float64, workspaceID, botID, projectID string) (BudgetCheckResult, error) {
	type scopeTarget struct{ scope, scopeID string }
	targets := []scopeTarget{{scope: "global", scopeID: "global"}}
	if workspaceID != "" {
		targets = append(targets, scopeTarget{scope: "workspace", scopeID: workspaceID})
	}
	if botID != "" {
		targets = append(targets, scopeTarget{scope: "bot", scopeID: botID})
	}
	if projectID != "" {
		targets = append(targets, scopeTarget{scope: "project", scopeID: projectID})
	}

	res := BudgetCheckResult{
		Allowed:    true,
		Violations: []string{},
		Warnings:   []string{},
	}

	for _, t := range targets {
		policy, err := b.getBudget(ctx, t.scope, t.scopeID)
		if err != nil {
			return res, err
		}
		if policy == nil {
			continue
		}

		projected := policy.SpentUSD + estimatedCostUSD
		if policy.RequireApprovalAboveUSD != nil && estimatedCostUSD >= *policy.RequireApprovalAboveUSD {
			res.RequiresApproval = true
			res.Warnings = append(res.Warnings, fmt.Sprintf(
				"Estimated cost $%.4f reaches approval threshold ($%.2f) on %s:%s",
				estimatedCostUSD, *policy.RequireApprovalAboveUSD, policy.Scope, policy.ScopeID,
			))
		}

		if projected > policy.LimitUSD {
			msg := fmt.Sprintf("%s:%s budget exceeded ($%.4f / $%.2f)", policy.Scope, policy.ScopeID, projected, policy.LimitUSD)
			if policy.HardLimit {
				res.Allowed = false
				res.Violations = append(res.Violations, msg)
			} else {
				res.RequiresApproval = true
				res.Warnings = append(res.Warnings, msg)
			}
		} else if policy.LimitUSD > 0 && projected >= policy.LimitUSD*0.85 {
			res.Warnings = append(res.Warnings, fmt.Sprintf(
				"%s:%s budget at %d%%", policy.Scope, policy.ScopeID, int(math.Round((projected/policy.LimitUSD)*100)),
			))
		}
	}
	return res, nil
}

// RecordSpend increments spent_usd on matching budget policies.
func (b *AccountBroker) RecordSpend(ctx context.Context, amountUSD float64, workspaceID, botID, projectID string) error {
	if amountUSD <= 0 {
		return nil
	}
	type scopeTarget struct{ scope, scopeID string }
	targets := []scopeTarget{{scope: "global", scopeID: "global"}}
	if workspaceID != "" {
		targets = append(targets, scopeTarget{scope: "workspace", scopeID: workspaceID})
	}
	if botID != "" {
		targets = append(targets, scopeTarget{scope: "bot", scopeID: botID})
	}
	if projectID != "" {
		targets = append(targets, scopeTarget{scope: "project", scopeID: projectID})
	}
	nowISO := b.now().UTC().Format(time.RFC3339Nano)
	return b.st.InTx(ctx, func(tx *sql.Tx) error {
		for _, t := range targets {
			if _, err := tx.ExecContext(
				ctx,
				"UPDATE budgets SET spent_usd = ROUND(spent_usd + ?, 6), updated_at = ? WHERE scope = ? AND scope_id = ?",
				amountUSD, nowISO, t.scope, t.scopeID,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

// CleanupExpiredLeases releases expired account leases and returns the number updated.
func (b *AccountBroker) CleanupExpiredLeases(ctx context.Context) (int64, error) {
	nowISO := b.now().UTC().Format(time.RFC3339Nano)
	res, err := b.st.DB().ExecContext(
		ctx,
		"UPDATE account_leases SET released_at = ? WHERE released_at IS NULL AND expires_at <= ?",
		nowISO, nowISO,
	)
	if err != nil {
		return 0, fmt.Errorf("cleanup expired account leases: %w", err)
	}
	return res.RowsAffected()
}

// ListActiveLeases returns active (unreleased, unexpired) account leases, optionally filtered by accountID.
func (b *AccountBroker) ListActiveLeases(ctx context.Context, accountID string) ([]domain.AccountLease, error) {
	nowISO := b.now().UTC().Format(time.RFC3339Nano)
	var rows *sql.Rows
	var err error
	if strings.TrimSpace(accountID) != "" {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, account_id, run_id, reserved_at, expires_at, released_at, estimated_cost
			 FROM account_leases WHERE account_id = ? AND released_at IS NULL AND expires_at > ?
			 ORDER BY reserved_at DESC`,
			accountID, nowISO,
		)
	} else {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, account_id, run_id, reserved_at, expires_at, released_at, estimated_cost
			 FROM account_leases WHERE released_at IS NULL AND expires_at > ?
			 ORDER BY reserved_at DESC`,
			nowISO,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list active account leases: %w", err)
	}
	defer rows.Close()
	return scanAccountLeases(rows)
}

func (b *AccountBroker) listLeasesForAccount(ctx context.Context, accountID string) ([]domain.AccountLease, error) {
	rows, err := b.st.DB().QueryContext(
		ctx,
		`SELECT id, account_id, run_id, reserved_at, expires_at, released_at, estimated_cost
		 FROM account_leases WHERE account_id = ? ORDER BY reserved_at DESC`,
		accountID,
	)
	if err != nil {
		return nil, fmt.Errorf("list account leases: %w", err)
	}
	defer rows.Close()
	return scanAccountLeases(rows)
}

// ReserveLease atomically checks account availability and maxConcurrentRuns before inserting a lease.
func (b *AccountBroker) ReserveLease(ctx context.Context, runID string, input domain.ReserveLeaseInput) (domain.AccountLease, error) {
	if strings.TrimSpace(input.AccountID) == "" {
		return domain.AccountLease{}, domain.NewValidationError("accountId is required")
	}
	if strings.TrimSpace(runID) == "" {
		return domain.AccountLease{}, domain.NewValidationError("runId is required")
	}

	nowTS := b.now().UTC()
	nowISO := nowTS.Format(time.RFC3339Nano)
	ttl := b.defaultLeaseTTL
	if input.TTLMs > 0 {
		ttl = time.Duration(input.TTLMs) * time.Millisecond
	}
	expiresAt := nowTS.Add(ttl).Format(time.RFC3339Nano)

	var lease domain.AccountLease
	err := b.st.InTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(
			ctx,
			"UPDATE account_leases SET released_at = ? WHERE released_at IS NULL AND expires_at <= ?",
			nowISO, nowISO,
		); err != nil {
			return err
		}

		var enabled int
		var health string
		var maxRuns int
		err := tx.QueryRowContext(
			ctx,
			"SELECT enabled, health, max_concurrent_runs FROM accounts WHERE id = ?",
			input.AccountID,
		).Scan(&enabled, &health, &maxRuns)
		if errors.Is(err, sql.ErrNoRows) {
			return &domain.AccountUnavailableError{
				AccountID: input.AccountID,
				NotFound:  true,
				Message:   fmt.Sprintf("account %q not found", input.AccountID),
			}
		}
		if err != nil {
			return err
		}
		if enabled != 1 || health == "disabled" || health == "expired" {
			return &domain.AccountUnavailableError{
				AccountID: input.AccountID,
				Message:   fmt.Sprintf("account %q is unavailable (enabled=%v, health=%s)", input.AccountID, enabled == 1, health),
			}
		}

		var activeCount int
		if err := tx.QueryRowContext(
			ctx,
			"SELECT COUNT(*) FROM account_leases WHERE account_id = ? AND released_at IS NULL AND expires_at > ?",
			input.AccountID, nowISO,
		).Scan(&activeCount); err != nil {
			return err
		}
		if activeCount >= maxRuns {
			return &domain.AccountConcurrencyError{
				AccountID:         input.AccountID,
				ActiveCount:       activeCount,
				MaxConcurrentRuns: maxRuns,
			}
		}

		lease = domain.AccountLease{
			ID:            newID("alease"),
			AccountID:     input.AccountID,
			RunID:         runID,
			ReservedAt:    nowISO,
			ExpiresAt:     expiresAt,
			ReleasedAt:    nil,
			EstimatedCost: input.EstimatedCost,
		}
		var estCost any
		if lease.EstimatedCost != nil {
			estCost = *lease.EstimatedCost
		}
		_, err = tx.ExecContext(
			ctx,
			`INSERT INTO account_leases (id, account_id, run_id, reserved_at, expires_at, released_at, estimated_cost)
			 VALUES (?, ?, ?, ?, ?, NULL, ?)`,
			lease.ID, lease.AccountID, lease.RunID, lease.ReservedAt, lease.ExpiresAt, estCost,
		)
		return err
	})
	if err != nil {
		return domain.AccountLease{}, err
	}
	return lease, nil
}

// ReleaseLease marks a single account lease released; returns nil if not found.
func (b *AccountBroker) ReleaseLease(ctx context.Context, leaseID string) (*domain.AccountLease, error) {
	nowISO := b.now().UTC().Format(time.RFC3339Nano)
	var out *domain.AccountLease
	err := b.st.InTx(ctx, func(tx *sql.Tx) error {
		row := tx.QueryRowContext(
			ctx,
			`SELECT id, account_id, run_id, reserved_at, expires_at, released_at, estimated_cost
			 FROM account_leases WHERE id = ?`,
			leaseID,
		)
		l, err := scanAccountLease(row)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if l.ReleasedAt == nil {
			rel := nowISO
			l.ReleasedAt = &rel
			if _, err := tx.ExecContext(ctx, "UPDATE account_leases SET released_at = ? WHERE id = ?", rel, leaseID); err != nil {
				return err
			}
		}
		out = &l
		return nil
	})
	return out, err
}

// ReleaseLeasesForRun releases all active leases associated with runID.
func (b *AccountBroker) ReleaseLeasesForRun(ctx context.Context, runID string) (int64, error) {
	nowISO := b.now().UTC().Format(time.RFC3339Nano)
	res, err := b.st.DB().ExecContext(
		ctx,
		"UPDATE account_leases SET released_at = ? WHERE run_id = ? AND released_at IS NULL",
		nowISO, runID,
	)
	if err != nil {
		return 0, fmt.Errorf("release leases for run %q: %w", runID, err)
	}
	return res.RowsAffected()
}

// SelectAndReserveAccount evaluates budgets, provider capabilities, health, concurrency,
// and remaining quota, then atomically reserves a concurrency lease on the best account.
func (b *AccountBroker) SelectAndReserveAccount(ctx context.Context, criteria AccountSelectionCriteria) (AccountSelectionResult, error) {
	if _, err := b.CleanupExpiredLeases(ctx); err != nil {
		return AccountSelectionResult{}, err
	}

	budgetCheck, err := b.CheckBudgets(ctx, criteria.EstimatedCostUSD, criteria.WorkspaceID, criteria.BotID, criteria.ProjectID)
	if err != nil {
		return AccountSelectionResult{}, err
	}
	if !budgetCheck.Allowed {
		return AccountSelectionResult{}, &domain.BudgetExceededError{
			Violations: budgetCheck.Violations,
		}
	}

	excluded := make(map[string]bool, len(criteria.ExcludeAccountIDs))
	for _, id := range criteria.ExcludeAccountIDs {
		excluded[id] = true
	}

	requestedProvider := NormalizeProviderID(criteria.Provider)
	accounts, err := b.ListAccounts(ctx, requestedProvider)
	if err != nil {
		return AccountSelectionResult{}, err
	}

	type candidate struct {
		account     domain.AgentAccount
		activeCount int
		quotaScore  float64
		model       string
	}

	var eligible []candidate
	for _, acct := range accounts {
		if excluded[acct.ID] {
			continue
		}
		if requestedProvider != "" && acct.Provider != requestedProvider {
			continue
		}
		if !acct.Enabled || acct.Health == "disabled" || acct.Health == "expired" {
			continue
		}

		var caps *ProviderCapabilities
		if b.providers != nil {
			p, ok := b.providers.Get(acct.Provider)
			if !ok {
				continue
			}
			c := p.Capabilities()
			caps = &c
			if criteria.RequireNativeResume && !c.SupportsNativeResume {
				continue
			}
			if len(criteria.RequiredTools) > 0 {
				toolSet := make(map[string]bool, len(c.Tools))
				for _, t := range c.Tools {
					toolSet[t] = true
				}
				missing := false
				for _, reqTool := range criteria.RequiredTools {
					if !toolSet[reqTool] {
						missing = true
						break
					}
				}
				if missing {
					continue
				}
			}
		}

		// If account specifies explicit allowed models, filter by it; otherwise allow requested model (live upstream models).
		if criteria.Model != "" && len(acct.Models) > 0 {
			matched := false
			for _, m := range acct.Models {
				if m == criteria.Model {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}

		resolvedModel := strings.TrimSpace(criteria.Model)
		if resolvedModel == "" {
			if len(acct.Models) > 0 {
				resolvedModel = acct.Models[0]
			} else if caps != nil && caps.DefaultModel != "" {
				resolvedModel = caps.DefaultModel
			} else {
				resolvedModel = acct.Provider + "-default"
			}
		}

		activeLeases, err := b.ListActiveLeases(ctx, acct.ID)
		if err != nil {
			return AccountSelectionResult{}, err
		}
		if len(activeLeases) >= acct.MaxConcurrentRuns {
			continue
		}

		exhausted, err := b.IsAccountQuotaExhausted(ctx, acct.ID, resolvedModel)
		if err != nil {
			return AccountSelectionResult{}, err
		}
		if exhausted {
			continue
		}

		eligible = append(eligible, candidate{
			account:     acct,
			activeCount: len(activeLeases),
			quotaScore:  b.remainingQuotaScore(ctx, acct.ID, resolvedModel),
			model:       resolvedModel,
		})
	}

	if len(eligible) == 0 {
		msg := "No eligible account available"
		if requestedProvider != "" {
			msg += fmt.Sprintf(" for provider %q", requestedProvider)
		}
		if criteria.Model != "" {
			msg += fmt.Sprintf(" (model=%s)", criteria.Model)
		}
		return AccountSelectionResult{}, &domain.AccountUnavailableError{
			Message: msg,
		}
	}

	sort.SliceStable(eligible, func(i, j int) bool {
		a, bCand := eligible[i], eligible[j]
		if criteria.PreferredAccountID != "" {
			aPref := a.account.ID == criteria.PreferredAccountID
			bPref := bCand.account.ID == criteria.PreferredAccountID
			if aPref != bPref {
				return aPref
			}
		}
		aHealthy := a.account.Health == "healthy"
		bHealthy := bCand.account.Health == "healthy"
		if aHealthy != bHealthy {
			return aHealthy
		}
		if a.account.Priority != bCand.account.Priority {
			return a.account.Priority > bCand.account.Priority
		}
		if a.quotaScore != bCand.quotaScore {
			return a.quotaScore > bCand.quotaScore
		}
		if a.activeCount != bCand.activeCount {
			return a.activeCount < bCand.activeCount
		}
		return a.account.ID < bCand.account.ID
	})

	ttlMs := int64(0)
	if criteria.TTL > 0 {
		ttlMs = criteria.TTL.Milliseconds()
	}
	var estCostPtr *float64
	if criteria.EstimatedCostUSD > 0 {
		v := criteria.EstimatedCostUSD
		estCostPtr = &v
	}

	var lastErr error
	for _, cand := range eligible {
		lease, err := b.ReserveLease(ctx, criteria.RunID, domain.ReserveLeaseInput{
			AccountID:     cand.account.ID,
			EstimatedCost: estCostPtr,
			TTLMs:         ttlMs,
		})
		if err != nil {
			lastErr = err
			continue
		}
		return AccountSelectionResult{
			Account:          cand.account,
			Lease:            lease,
			Provider:         cand.account.Provider,
			Model:            cand.model,
			BudgetWarnings:   budgetCheck.Warnings,
			RequiresApproval: budgetCheck.RequiresApproval,
		}, nil
	}

	if lastErr != nil {
		return AccountSelectionResult{}, lastErr
	}
	return AccountSelectionResult{}, &domain.AccountUnavailableError{
		Message: "failed to reserve lease on any eligible account",
	}
}

// SelectFailoverCandidate tries another healthy account on the same provider first,
// then falls back across all providers.
func (b *AccountBroker) SelectFailoverCandidate(
	ctx context.Context,
	failedAccountID string,
	failedProvider string,
	criteria AccountSelectionCriteria,
) (AccountSelectionResult, error) {
	excludeSet := map[string]bool{}
	if failedAccountID != "" {
		excludeSet[failedAccountID] = true
	}
	for _, id := range criteria.ExcludeAccountIDs {
		excludeSet[id] = true
	}
	excluded := make([]string, 0, len(excludeSet))
	for id := range excludeSet {
		excluded = append(excluded, id)
	}
	criteria.ExcludeAccountIDs = excluded

	normFailed := NormalizeProviderID(failedProvider)
	if normFailed != "" {
		sameProv := criteria
		sameProv.Provider = normFailed
		res, err := b.SelectAndReserveAccount(ctx, sameProv)
		if err == nil {
			return res, nil
		}
		var budgetErr *domain.BudgetExceededError
		if errors.As(err, &budgetErr) {
			return AccountSelectionResult{}, err
		}
	}

	crossProv := criteria
	crossProv.Provider = ""
	return b.SelectAndReserveAccount(ctx, crossProv)
}

// CheckAccountHealth evaluates credential presence, provider health, and quota status,
// updating the account record and returning AccountHealthCheckResult.
func (b *AccountBroker) CheckAccountHealth(ctx context.Context, accountID string) (domain.AccountHealthCheckResult, error) {
	acct, err := b.GetAccount(ctx, accountID)
	if err != nil {
		return domain.AccountHealthCheckResult{}, err
	}
	if acct == nil {
		return domain.AccountHealthCheckResult{}, &domain.AccountUnavailableError{
			AccountID: accountID,
			NotFound:  true,
			Message:   fmt.Sprintf("account %q not found", accountID),
		}
	}

	checkedAt := b.now().UTC().Format(time.RFC3339Nano)
	previousHealth := acct.Health
	reasons := []string{}

	var providerStatus string
	var providerMessage string
	if b.providers != nil {
		if adapter, ok := b.providers.Get(acct.Provider); ok {
			info := adapter.HealthCheck(ctx)
			if !info.Available {
				providerStatus = "unavailable"
			} else if info.Authenticated {
				providerStatus = "healthy"
			} else {
				providerStatus = "degraded"
			}
			if info.Detail != nil {
				providerMessage = *info.Detail
			}
		}
	}

	credPresent, _ := b.keychain.HasSecret(ctx, acct.CredentialRef)
	quotaExhausted, _ := b.IsAccountQuotaExhausted(ctx, acct.ID, "")
	activeLeases, _ := b.ListActiveLeases(ctx, acct.ID)

	nextHealth := "healthy"
	switch {
	case !acct.Enabled:
		nextHealth = "disabled"
		reasons = append(reasons, "Account is disabled")
	case previousHealth == "expired" && !credPresent:
		nextHealth = "expired"
		reasons = append(reasons, "Account credential is expired or missing from Keychain")
	case providerStatus == "unavailable":
		nextHealth = "degraded"
		if providerMessage != "" {
			reasons = append(reasons, providerMessage)
		} else {
			reasons = append(reasons, fmt.Sprintf("Provider %s unavailable", acct.Provider))
		}
	case quotaExhausted:
		nextHealth = "degraded"
		reasons = append(reasons, "Latest quota snapshot reports 0 remaining")
	case !credPresent && (strings.HasPrefix(acct.CredentialRef, "env:") || strings.HasPrefix(acct.CredentialRef, "env://")):
		nextHealth = "degraded"
		reasons = append(reasons, fmt.Sprintf("Environment credential %s is not set", acct.CredentialRef))
	}

	acct.Health = nextHealth
	acct.LastHealthCheckAt = &checkedAt
	acct.UpdatedAt = checkedAt
	if err := b.st.InTx(ctx, func(tx *sql.Tx) error {
		return upsertAccountTx(ctx, tx, *acct)
	}); err != nil {
		return domain.AccountHealthCheckResult{}, err
	}

	latestQuotas, _ := b.GetLatestQuotaSnapshots(ctx, acct.ID)
	var latestQuotaPtr *domain.QuotaSnapshot
	if len(latestQuotas) > 0 {
		q := latestQuotas[0]
		latestQuotaPtr = &q
	}

	detail := strings.Join(reasons, "; ")
	if detail == "" {
		detail = "healthy"
	}

	return domain.AccountHealthCheckResult{
		Account: acct,
		Report: domain.AccountHealthCheckReport{
			AccountID:         acct.ID,
			Provider:          acct.Provider,
			PreviousHealth:    previousHealth,
			Health:            nextHealth,
			CredentialPresent: credPresent,
			Detail:            detail,
			CheckedAt:         checkedAt,
			Metadata: map[string]any{
				"quotaExhausted": quotaExhausted,
				"activeLeases":   len(activeLeases),
				"reasons":        reasons,
			},
		},
		QuotaSnapshot: latestQuotaPtr,
	}, nil
}

// RecordUsage appends a usage ledger entry and updates matching budget spend.
func (b *AccountBroker) RecordUsage(
	ctx context.Context,
	accountID, provider, model, runID string,
	inputTokens, outputTokens int,
	estimatedCostUSD float64,
	workspaceID, botID, projectID string,
) (domain.UsageLedgerEntry, error) {
	if provider == "" {
		if acct, err := b.GetAccount(ctx, accountID); err == nil && acct != nil {
			provider = acct.Provider
		} else {
			provider = "unknown"
		}
	} else {
		provider = NormalizeProviderID(provider)
	}
	var modelPtr, runIDPtr *string
	if model != "" {
		m := model
		modelPtr = &m
	}
	if runID != "" {
		r := runID
		runIDPtr = &r
	}
	entry := domain.UsageLedgerEntry{
		ID:               newID("usage"),
		AccountID:        accountID,
		Provider:         provider,
		Model:            modelPtr,
		RunID:            runIDPtr,
		InputTokens:      inputTokens,
		OutputTokens:     outputTokens,
		EstimatedCostUSD: estimatedCostUSD,
		RecordedAt:       b.now().UTC().Format(time.RFC3339Nano),
	}
	if _, err := b.st.DB().ExecContext(
		ctx,
		`INSERT INTO execution_usage_ledger (id, account_id, provider, model, run_id, input_tokens, output_tokens, estimated_cost_usd, recorded_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID, entry.AccountID, entry.Provider, nullStrPtr(entry.Model), nullStrPtr(entry.RunID),
		entry.InputTokens, entry.OutputTokens, entry.EstimatedCostUSD, entry.RecordedAt,
	); err != nil {
		return domain.UsageLedgerEntry{}, fmt.Errorf("insert usage ledger: %w", err)
	}
	if estimatedCostUSD > 0 {
		if err := b.RecordSpend(ctx, estimatedCostUSD, workspaceID, botID, projectID); err != nil {
			return entry, err
		}
	}
	return entry, nil
}

func (b *AccountBroker) listUsageEntries(ctx context.Context, accountID string) ([]domain.UsageLedgerEntry, error) {
	var rows *sql.Rows
	var err error
	if accountID != "" {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, account_id, provider, model, run_id, input_tokens, output_tokens, estimated_cost_usd, recorded_at
			 FROM execution_usage_ledger WHERE account_id = ? ORDER BY recorded_at DESC`,
			accountID,
		)
	} else {
		rows, err = b.st.DB().QueryContext(
			ctx,
			`SELECT id, account_id, provider, model, run_id, input_tokens, output_tokens, estimated_cost_usd, recorded_at
			 FROM execution_usage_ledger ORDER BY recorded_at DESC`,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list usage entries: %w", err)
	}
	defer rows.Close()

	out := []domain.UsageLedgerEntry{}
	for rows.Next() {
		var e domain.UsageLedgerEntry
		var model, runID sql.NullString
		if err := rows.Scan(&e.ID, &e.AccountID, &e.Provider, &model, &runID, &e.InputTokens, &e.OutputTokens, &e.EstimatedCostUSD, &e.RecordedAt); err != nil {
			return nil, err
		}
		e.Model = scanNullStr(model)
		e.RunID = scanNullStr(runID)
		out = append(out, e)
	}
	return out, rows.Err()
}

// GetAccountUsage returns usage, quotas, and leases for accountID.
func (b *AccountBroker) GetAccountUsage(ctx context.Context, accountID string) (domain.AccountUsageResult, error) {
	acct, err := b.GetAccount(ctx, accountID)
	if err != nil {
		return domain.AccountUsageResult{}, err
	}
	if acct == nil {
		return domain.AccountUsageResult{}, &domain.AccountUnavailableError{
			AccountID: accountID,
			NotFound:  true,
			Message:   fmt.Sprintf("account %q not found", accountID),
		}
	}
	entries, err := b.listUsageEntries(ctx, accountID)
	if err != nil {
		return domain.AccountUsageResult{}, err
	}
	latestQuotas, err := b.GetLatestQuotaSnapshots(ctx, accountID)
	if err != nil {
		return domain.AccountUsageResult{}, err
	}
	leases, err := b.listLeasesForAccount(ctx, accountID)
	if err != nil {
		return domain.AccountUsageResult{}, err
	}

	var totalTokens int
	var estimatedCost float64
	for _, e := range entries {
		totalTokens += e.InputTokens + e.OutputTokens
		estimatedCost += e.EstimatedCostUSD
	}
	estimatedCost = math.Round(estimatedCost*1e6) / 1e6

	return domain.AccountUsageResult{
		Account: acct,
		Usage: domain.AccountUsageSummary{
			AccountID:        accountID,
			Account:          acct,
			LatestQuotas:     latestQuotas,
			Entries:          entries,
			TotalTokens:      totalTokens,
			EstimatedCostUSD: estimatedCost,
		},
		QuotaSnapshots: latestQuotas,
		Leases:         leases,
	}, nil
}

// GetUsageSummary aggregates global account, lease, quota, provider, and budget usage.
func (b *AccountBroker) GetUsageSummary(ctx context.Context) (domain.UsageSummary, error) {
	accounts, err := b.ListAccounts(ctx, "")
	if err != nil {
		return domain.UsageSummary{}, err
	}
	activeLeases, err := b.ListActiveLeases(ctx, "")
	if err != nil {
		return domain.UsageSummary{}, err
	}
	allQuotas, err := b.ListQuotaSnapshots(ctx, "")
	if err != nil {
		return domain.UsageSummary{}, err
	}
	budgets, err := b.ListBudgetPolicies(ctx)
	if err != nil {
		return domain.UsageSummary{}, err
	}
	entries, err := b.listUsageEntries(ctx, "")
	if err != nil {
		return domain.UsageSummary{}, err
	}

	var totalRunsDB int
	_ = b.st.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM runs").Scan(&totalRunsDB)

	runCountByProvider := map[string]int{}
	if rows, qErr := b.st.DB().QueryContext(ctx, "SELECT provider, COUNT(*) FROM runs GROUP BY provider"); qErr == nil {
		for rows.Next() {
			var p string
			var cnt int
			if rows.Scan(&p, &cnt) == nil {
				runCountByProvider[p] = cnt
			}
		}
		_ = rows.Close()
	}

	tokensByAcct := map[string]int{}
	costByAcct := map[string]float64{}
	var totalTokens int
	var totalCost float64
	for _, e := range entries {
		tokensByAcct[e.AccountID] += e.InputTokens + e.OutputTokens
		costByAcct[e.AccountID] += e.EstimatedCostUSD
		totalTokens += e.InputTokens + e.OutputTokens
		totalCost += e.EstimatedCostUSD
	}

	activeByAcct := map[string]int{}
	for _, l := range activeLeases {
		activeByAcct[l.AccountID]++
	}

	bucketMap := map[string]*domain.ProviderUsageBucket{}
	var providerOrder []string
	for _, a := range accounts {
		bucket, ok := bucketMap[a.Provider]
		if !ok {
			bucket = &domain.ProviderUsageBucket{
				Provider: a.Provider,
				RunCount: runCountByProvider[a.Provider],
			}
			bucketMap[a.Provider] = bucket
			providerOrder = append(providerOrder, a.Provider)
		}
		bucket.AccountCount++
		if a.Enabled && a.Health == "healthy" {
			bucket.HealthyAccounts++
		}
		bucket.ActiveLeases += activeByAcct[a.ID]
		bucket.TotalTokens += tokensByAcct[a.ID]
		bucket.EstimatedCostUSD = math.Round((bucket.EstimatedCostUSD+costByAcct[a.ID])*1e6) / 1e6
	}

	byProvider := make([]domain.ProviderUsageBucket, 0, len(providerOrder))
	for _, p := range providerOrder {
		byProvider = append(byProvider, *bucketMap[p])
	}

	if totalRunsDB < len(entries) {
		totalRunsDB = len(entries)
	}

	return domain.UsageSummary{
		TotalRuns:          totalRunsDB,
		ActiveLeasesCount:  len(activeLeases),
		EstimatedCostTotal: math.Round(totalCost*1e6) / 1e6,
		TotalTokens:        totalTokens,
		Accounts:           accounts,
		Leases:             activeLeases,
		QuotaSnapshots:     allQuotas,
		ByProvider:         byProvider,
		Budgets:            budgets,
	}, nil
}

// --- SQLite helpers ---

func upsertAccountTx(ctx context.Context, tx *sql.Tx, a domain.AgentAccount) error {
	models := a.Models
	if models == nil {
		models = []string{}
	}
	modelsJSON, err := json.Marshal(models)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO accounts (
			id, provider, display_name, credential_ref, host_id, enabled, health,
			max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			provider = excluded.provider,
			display_name = excluded.display_name,
			credential_ref = excluded.credential_ref,
			host_id = excluded.host_id,
			enabled = excluded.enabled,
			health = excluded.health,
			max_concurrent_runs = excluded.max_concurrent_runs,
			models_json = excluded.models_json,
			priority = excluded.priority,
			last_health_check_at = excluded.last_health_check_at,
			updated_at = excluded.updated_at`,
		a.ID, a.Provider, a.DisplayName, a.CredentialRef, a.HostID, boolInt(a.Enabled), a.Health,
		a.MaxConcurrentRuns, string(modelsJSON), a.Priority, nullStrPtr(a.LastHealthCheckAt),
		a.CreatedAt, a.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("upsert account %q: %w", a.ID, err)
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanAccount(row rowScanner) (domain.AgentAccount, error) {
	var a domain.AgentAccount
	var enabled int
	var modelsJSON, lastCheck sql.NullString
	if err := row.Scan(
		&a.ID, &a.Provider, &a.DisplayName, &a.CredentialRef, &a.HostID, &enabled, &a.Health,
		&a.MaxConcurrentRuns, &modelsJSON, &a.Priority, &lastCheck, &a.CreatedAt, &a.UpdatedAt,
	); err != nil {
		return domain.AgentAccount{}, err
	}
	a.Enabled = enabled == 1
	a.LastHealthCheckAt = scanNullStr(lastCheck)
	a.Models = []string{}
	if modelsJSON.Valid && modelsJSON.String != "" {
		_ = json.Unmarshal([]byte(modelsJSON.String), &a.Models)
	}
	if a.Models == nil {
		a.Models = []string{}
	}
	return a, nil
}

func scanQuotaSnapshot(row rowScanner) (domain.QuotaSnapshot, error) {
	var q domain.QuotaSnapshot
	var model, resetAt sql.NullString
	var rem sql.NullFloat64
	if err := row.Scan(&q.ID, &q.AccountID, &q.Provider, &model, &q.Window, &rem, &resetAt, &q.ObservedAt, &q.Confidence); err != nil {
		return domain.QuotaSnapshot{}, err
	}
	q.Model = scanNullStr(model)
	q.ResetAt = scanNullStr(resetAt)
	if rem.Valid {
		v := rem.Float64
		q.Remaining = &v
	}
	return q, nil
}

func scanBudgetPolicy(row rowScanner) (domain.BudgetPolicy, error) {
	var bp domain.BudgetPolicy
	var hardLimit int
	var reqAbove sql.NullFloat64
	if err := row.Scan(&bp.ID, &bp.Scope, &bp.ScopeID, &bp.LimitUSD, &bp.SpentUSD, &bp.Period, &hardLimit, &reqAbove, &bp.UpdatedAt); err != nil {
		return domain.BudgetPolicy{}, err
	}
	bp.HardLimit = hardLimit == 1
	if reqAbove.Valid {
		v := reqAbove.Float64
		bp.RequireApprovalAboveUSD = &v
	}
	return bp, nil
}

func scanAccountLease(row rowScanner) (domain.AccountLease, error) {
	var l domain.AccountLease
	var releasedAt sql.NullString
	var estCost sql.NullFloat64
	if err := row.Scan(&l.ID, &l.AccountID, &l.RunID, &l.ReservedAt, &l.ExpiresAt, &releasedAt, &estCost); err != nil {
		return domain.AccountLease{}, err
	}
	l.ReleasedAt = scanNullStr(releasedAt)
	if estCost.Valid {
		v := estCost.Float64
		l.EstimatedCost = &v
	}
	return l, nil
}

func scanAccountLeases(rows *sql.Rows) ([]domain.AccountLease, error) {
	out := []domain.AccountLease{}
	for rows.Next() {
		l, err := scanAccountLease(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

func newID(prefix string) string {
	return prefix + "_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
}

func parseTS(s string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC(), nil
	}
	return time.Parse(time.RFC3339, s)
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func nullStrPtr(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func scanNullStr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}
