package execution

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

// Compile-time check that Service implements domain.ExecutionService.
var _ domain.ExecutionService = (*Service)(nil)

// UpstreamProvidersFunc fetches provider entries from an upstream server for federation.
type UpstreamProvidersFunc func(context.Context) ([]domain.ProviderInfo, error)

// Option configures an execution Service.
type Option func(*Service)

// WithUpstreamProviders configures an upstream provider federation callback.
func WithUpstreamProviders(fn func(context.Context) ([]domain.ProviderInfo, error)) Option {
	return func(s *Service) {
		s.upstreamProviders = fn
	}
}

// WithKeychainMode sets the keychain backend mode ("mock", "macos", "custom").
func WithKeychainMode(mode string) Option {
	return func(s *Service) {
		s.keychainMode = mode
	}
}

// WithKeychainBackend injects a custom SecretBackend for credential resolution.
func WithKeychainBackend(backend SecretBackend) Option {
	return func(s *Service) {
		s.keychainBackend = backend
	}
}

// WithClock overrides the clock used for timestamps and lease expiry.
func WithClock(now func() time.Time) Option {
	return func(s *Service) {
		if now != nil {
			s.now = now
		}
	}
}

// WithDefaultLeaseTTL configures the default TTL for account and worktree leases.
func WithDefaultLeaseTTL(ttl time.Duration) Option {
	return func(s *Service) {
		if ttl > 0 {
			s.defaultLeaseTTL = ttl
		}
	}
}

// WithLookPath injects a binary lookup function for LocalCLIProvider CLI detection.
func WithLookPath(fn LookPathFunc) Option {
	return func(s *Service) {
		s.lookPath = fn
	}
}

// WithProviderHook registers a deterministic test/mock execution hook on a provider ID.
func WithProviderHook(provider string, hook ExecutionHook) Option {
	return func(s *Service) {
		if s.initialHooks == nil {
			s.initialHooks = make(map[string]ExecutionHook)
		}
		s.initialHooks[NormalizeProviderID(provider)] = hook
	}
}

// Service implements domain.ExecutionService, unifying KeychainValidator, SecretRedactor,
// AccountBroker, WorktreeLeaseManager, LocalCLIProvider registry, and HandoffService.
type Service struct {
	st        *store.Store
	validator *KeychainValidator
	redactor  *SecretRedactor
	keychain  *KeychainStore
	providers *ProviderRegistry
	accounts  *AccountBroker
	worktrees *WorktreeLeaseManager
	handoffs  *HandoffService

	keychainMode      string
	keychainBackend   SecretBackend
	defaultLeaseTTL   time.Duration
	lookPath          LookPathFunc
	now               func() time.Time
	initialHooks      map[string]ExecutionHook
	mu                sync.RWMutex
	upstreamProviders func(context.Context) ([]domain.ProviderInfo, error)
}

// NewService constructs a new execution Service.
func NewService(st *store.Store, opts ...Option) *Service {
	s := &Service{
		st:              st,
		validator:       NewKeychainValidator(),
		redactor:        NewSecretRedactor(),
		defaultLeaseTTL: defaultAccountLeaseTTL,
		now:             func() time.Time { return time.Now().UTC() },
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	s.keychain = NewKeychainStore(s.keychainMode, s.keychainBackend)
	s.providers = NewDefaultProviderRegistry(s.lookPath, s.now)
	for prov, hook := range s.initialHooks {
		if adapter, ok := s.providers.Get(prov); ok {
			adapter.SetHook(hook)
		}
	}
	s.accounts = NewAccountBroker(st, s.keychain, s.providers, s.defaultLeaseTTL, s.now)
	s.worktrees = NewWorktreeLeaseManager(st, s.defaultLeaseTTL, s.now)
	s.handoffs = NewHandoffService(st, s.accounts, s.worktrees, s.providers, s.keychain, s.now)
	return s
}

// SetUpstreamProviders sets or replaces the upstream provider federation callback.
func (s *Service) SetUpstreamProviders(fn func(context.Context) ([]domain.ProviderInfo, error)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.upstreamProviders = fn
}

// Validator returns the KeychainValidator instance.
func (s *Service) Validator() *KeychainValidator { return s.validator }

// Redactor returns the SecretRedactor instance.
func (s *Service) Redactor() *SecretRedactor { return s.redactor }

// Keychain returns the KeychainStore instance.
func (s *Service) Keychain() *KeychainStore { return s.keychain }

// Accounts returns the AccountBroker instance.
func (s *Service) Accounts() *AccountBroker { return s.accounts }

// Worktrees returns the WorktreeLeaseManager instance.
func (s *Service) Worktrees() *WorktreeLeaseManager { return s.worktrees }

// Providers returns the ProviderRegistry instance.
func (s *Service) Providers() *ProviderRegistry { return s.providers }

// Handoffs returns the HandoffService instance.
func (s *Service) Handoffs() *HandoffService { return s.handoffs }

// SetProviderHook sets or clears a deterministic test/mock execution hook on provider.
func (s *Service) SetProviderHook(provider string, hook ExecutionHook) error {
	adapter, ok := s.providers.Get(provider)
	if !ok {
		return domain.NewNotFoundError("provider %q not found", provider)
	}
	adapter.SetHook(hook)
	return nil
}

// SetSimulatedFailure injects or clears a simulated failure code on provider (optionally scoped to accountID).
func (s *Service) SetSimulatedFailure(provider, accountID, errorCode string) error {
	adapter, ok := s.providers.Get(provider)
	if !ok {
		return domain.NewNotFoundError("provider %q not found", provider)
	}
	adapter.SetSimulatedFailure(errorCode, accountID)
	return nil
}

// ListProviders returns local CLI providers merged with any upstream federated providers.
func (s *Service) ListProviders(ctx context.Context) ([]domain.ProviderInfo, error) {
	local := s.providers.ListProviders(ctx)

	s.mu.RLock()
	upstreamFn := s.upstreamProviders
	s.mu.RUnlock()

	if upstreamFn == nil {
		return local, nil
	}

	upstream, err := upstreamFn(ctx)
	if err != nil || len(upstream) == 0 {
		return local, nil
	}

	order := make([]string, 0, len(local)+len(upstream))
	merged := make(map[string]domain.ProviderInfo, len(local)+len(upstream))
	for _, item := range local {
		key := NormalizeProviderID(item.ID)
		if key == "" {
			key = NormalizeProviderID(item.Kind)
		}
		item.ID = key
		merged[key] = item
		order = append(order, key)
	}

	for _, up := range upstream {
		key := NormalizeProviderID(up.Kind)
		if key == "" {
			key = NormalizeProviderID(up.ID)
		}
		existing, ok := merged[key]
		if !ok {
			if up.ID == "" {
				up.ID = key
			}
			if up.Kind == "" {
				up.Kind = key
			}
			if up.Source == "" {
				up.Source = "upcomputer"
			}
			if up.Models == nil {
				up.Models = []string{}
			}
			if up.Capabilities == nil {
				up.Capabilities = []string{}
			}
			merged[key] = up
			order = append(order, key)
			continue
		}

		// Merge upstream models + status with local capabilities.
		models := mergeUniqueStrings(up.Models, existing.Models)
		caps := mergeUniqueStrings(existing.Capabilities, up.Capabilities)
		name := up.Name
		if name == "" {
			name = existing.Name
		}
		detail := up.Detail
		if detail == nil {
			detail = existing.Detail
		}
		defModel := up.DefaultModel
		if defModel == "" {
			defModel = existing.DefaultModel
		}
		merged[key] = domain.ProviderInfo{
			ID:            key,
			Name:          name,
			Kind:          key,
			Available:     up.Available || existing.Available,
			Authenticated: up.Authenticated || existing.Authenticated,
			Installed:     up.Installed || existing.Installed,
			Models:        models,
			Capabilities:  caps,
			DefaultModel:  defModel,
			Source:        "upcomputer",
			Detail:        detail,
		}
	}

	out := make([]domain.ProviderInfo, 0, len(order))
	for _, k := range order {
		out = append(out, merged[k])
	}
	return out, nil
}

// ListAccounts lists registered agent accounts, optionally filtered by provider.
func (s *Service) ListAccounts(ctx context.Context, provider string) ([]domain.AgentAccount, error) {
	return s.accounts.ListAccounts(ctx, provider)
}

// RegisterAccount registers a credential-ref account while rejecting plaintext secrets.
func (s *Service) RegisterAccount(ctx context.Context, input domain.RegisterAccountInput) (domain.AgentAccount, error) {
	return s.accounts.RegisterAccount(ctx, input)
}

// CheckAccountHealth evaluates an account's credential, provider health, and quota status.
func (s *Service) CheckAccountHealth(ctx context.Context, accountID string) (domain.AccountHealthCheckResult, error) {
	return s.accounts.CheckAccountHealth(ctx, accountID)
}

// GetUsageSummary aggregates global account, lease, quota, provider, and budget usage.
func (s *Service) GetUsageSummary(ctx context.Context) (domain.UsageSummary, error) {
	return s.accounts.GetUsageSummary(ctx)
}

// GetAccountUsage returns usage, quotas, and leases for a specific account.
func (s *Service) GetAccountUsage(ctx context.Context, accountID string) (domain.AccountUsageResult, error) {
	return s.accounts.GetAccountUsage(ctx, accountID)
}

// ReserveAccountLease reserves an account concurrency slot for runID.
func (s *Service) ReserveAccountLease(ctx context.Context, runID string, input domain.ReserveLeaseInput) (domain.AccountLease, error) {
	return s.accounts.ReserveLease(ctx, runID, input)
}

// ReleaseAccountLease releases a reserved account lease by leaseID.
func (s *Service) ReleaseAccountLease(ctx context.Context, leaseID string) (*domain.AccountLease, error) {
	return s.accounts.ReleaseLease(ctx, leaseID)
}

// StartRun selects an eligible account, acquires account & worktree leases, starts a provider run,
// handles automatic failover on quota/auth/start failures, and persists run events and task status.
func (s *Service) StartRun(ctx context.Context, input domain.StartRunInput) (domain.StartRunResult, error) {
	if strings.TrimSpace(input.TaskID) == "" {
		return domain.StartRunResult{}, domain.NewValidationError("taskId is required")
	}

	reqID := strings.TrimSpace(input.RequestID)
	if reqID != "" {
		if existing, err := getRunByRequestIDDB(ctx, s.st.DB(), reqID); err != nil {
			return domain.StartRunResult{}, err
		} else if existing != nil {
			acctLeases, _ := listAccountLeasesForRunDB(ctx, s.st.DB(), existing.ID)
			var acctLease domain.AccountLease
			if len(acctLeases) > 0 {
				acctLease = acctLeases[0]
			}
			var wtLease *domain.WorktreeLease
			if wtLeases, err := listWorktreeLeasesForRunDB(ctx, s.st.DB(), existing.ID); err == nil && len(wtLeases) > 0 {
				wtLease = &wtLeases[0]
			}
			events, _ := listRunEventsByRunDB(ctx, s.st.DB(), existing.ID)
			return domain.StartRunResult{
				Run:           *existing,
				AccountLease:  acctLease,
				WorktreeLease: wtLease,
				Events:        events,
				BudgetWarnings: []string{},
				IdempotentHit: true,
			}, nil
		}
	}

	convID := "conv_" + input.TaskID
	if input.ConversationID != nil && *input.ConversationID != "" {
		convID = *input.ConversationID
	}
	var projectID *string
	if input.ProjectID != nil && strings.TrimSpace(*input.ProjectID) != "" {
		p := strings.TrimSpace(*input.ProjectID)
		projectID = &p
	}
	var worktreeID *string
	if projectID != nil {
		wt := "default"
		if input.WorktreeID != nil && strings.TrimSpace(*input.WorktreeID) != "" {
			wt = strings.TrimSpace(*input.WorktreeID)
		}
		worktreeID = &wt
	}

	// Resolve workspacePath from projects table if projectID is provided and workspacePath omitted.
	workspacePath := input.WorkspacePath
	if (workspacePath == nil || *workspacePath == "") && projectID != nil {
		if rp, err := getProjectRealPathDB(ctx, s.st.DB(), *projectID); err == nil && rp != "" {
			workspacePath = &rp
		}
	}

	goal := strings.TrimSpace(input.Goal)
	if goal == "" {
		goal = "Execute task " + input.TaskID
	}

	autoComplete := input.AutoComplete != nil && *input.AutoComplete
	excludedAccounts := append([]string(nil), input.ExcludeAccountIDs...)
	requestedProvider := NormalizeProviderID(input.Provider)

	var failoverAttempted bool
	var lastErr error

	for attempt := 0; attempt < 3; attempt++ {
		runID := newID("run")
		var sel AccountSelectionResult
		var selErr error

		criteria := AccountSelectionCriteria{
			RunID:              runID,
			Provider:           requestedProvider,
			PreferredAccountID: input.PreferredAccountID,
			ExcludeAccountIDs:  excludedAccounts,
			Model:              input.Model,
			ProjectID:          strOrEmpty(projectID),
		}
		if attempt == 0 {
			sel, selErr = s.accounts.SelectAndReserveAccount(ctx, criteria)
		} else {
			failoverAttempted = true
			failedAcct := ""
			if len(excludedAccounts) > 0 {
				failedAcct = excludedAccounts[len(excludedAccounts)-1]
			}
			sel, selErr = s.accounts.SelectFailoverCandidate(ctx, failedAcct, requestedProvider, criteria)
		}
		if selErr != nil {
			if attempt == 0 {
				return domain.StartRunResult{}, selErr
			}
			if lastErr != nil {
				return domain.StartRunResult{}, lastErr
			}
			return domain.StartRunResult{}, selErr
		}

		var wtLease *domain.WorktreeLease
		if projectID != nil && worktreeID != nil {
			acquired, wtErr := s.worktrees.AcquireLease(ctx, AcquireWorktreeLeaseInput{
				ProjectID:    *projectID,
				WorktreeID:   *worktreeID,
				WorktreePath: workspacePath,
				RunID:        runID,
				TaskID:       input.TaskID,
				Mode:         "write",
			})
			if wtErr != nil {
				_, _ = s.accounts.ReleaseLeasesForRun(ctx, runID)
				return domain.StartRunResult{}, wtErr
			}
			wtLease = &acquired
		}

		var reqIDPtr *string
		if reqID != "" {
			r := reqID
			reqIDPtr = &r
		}
		nowISO := s.now().UTC().Format(time.RFC3339Nano)
		run := domain.Run{
			ID:             runID,
			TaskID:         input.TaskID,
			ConversationID: &convID,
			Provider:       sel.Provider,
			AccountID:      sel.Account.ID,
			Model:          sel.Model,
			WorktreeID:     worktreeID,
			Status:         "queued",
			ProjectID:      projectID,
			RequestID:      reqIDPtr,
			ExecutorSpec:   input.ExecutorSpec,
			CreatedAt:      nowISO,
			UpdatedAt:      nowISO,
		}
		if err := saveRunAndPublish(ctx, s.st, run, s.now()); err != nil {
			_, _ = s.accounts.ReleaseLeasesForRun(ctx, runID)
			_, _ = s.worktrees.ReleaseLeasesForRun(ctx, runID)
			return domain.StartRunResult{}, err
		}

		adapter, ok := s.providers.Get(sel.Provider)
		if !ok {
			_, _ = s.accounts.ReleaseLeasesForRun(ctx, runID)
			_, _ = s.worktrees.ReleaseLeasesForRun(ctx, runID)
			return domain.StartRunResult{}, domain.NewNotFoundError("provider %q not registered", sel.Provider)
		}

		knownSecrets := s.keychain.KnownMockSecrets()
		outcome, startErr := adapter.StartRun(ctx, ProviderRunRequest{
			RunID:          runID,
			TaskID:         input.TaskID,
			ConversationID: &convID,
			ProjectID:      projectID,
			AccountID:      sel.Account.ID,
			Model:          sel.Model,
			Goal:           goal,
			WorkspacePath:  workspacePath,
			WorktreeID:     worktreeID,
			ExecutionMode:  input.ExecutionMode,
			AutoComplete:   autoComplete,
			KnownSecrets:   knownSecrets,
		})

		if startErr != nil {
			_, _ = s.accounts.ReleaseLeasesForRun(ctx, runID)
			_, _ = s.worktrees.ReleaseLeasesForRun(ctx, runID)

			errCode := "start_failure"
			var pse *ProviderStartError
			if errors.As(startErr, &pse) && pse.Code != "" {
				errCode = pse.Code
			}
			redErr, _ := s.redactor.RedactString(startErr.Error(), knownSecrets...)
			willFailover := errCode == "quota_exhausted" || errCode == "auth_expired" || errCode == "start_failure"
			if willFailover {
				run.RequestID = nil
			}
			comp := s.now().UTC().Format(time.RFC3339Nano)
			run.Status = "failed"
			run.Error = &redErr
			run.ErrorCode = &errCode
			run.CompletedAt = &comp
			run.UpdatedAt = comp
			_ = saveRunAndPublish(ctx, s.st, run, s.now())
			_, _ = appendRunEventDB(ctx, s.st, s.redactor, knownSecrets, domain.RunEvent{
				RunID:          run.ID,
				TaskID:         run.TaskID,
				ConversationID: run.ConversationID,
				Type:           "run_failed",
				Provider:       run.Provider,
				AccountID:      run.AccountID,
				Message:        redErr,
				Payload:        map[string]any{"errorCode": errCode},
			}, s.now())

			if willFailover {
				s.applyAccountFailureSignal(ctx, run.AccountID, run.Provider, errCode)
				excludedAccounts = append(excludedAccounts, run.AccountID)
				lastErr = startErr
				continue
			}

			_ = updateTaskStatusDB(ctx, s.st, input.TaskID, "failed", true, redErr, s.now())
			return domain.StartRunResult{}, startErr
		}

		run.NativeSessionID = &outcome.NativeSessionID
		run.Status = outcome.Status
		stAt := outcome.StartedAt
		run.StartedAt = &stAt
		run.CompletedAt = outcome.CompletedAt
		run.Error = outcome.Error
		run.ErrorCode = outcome.ErrorCode
		if outcome.EstimatedCostUSD > 0 {
			c := outcome.EstimatedCostUSD
			run.EstimatedCost = &c
		}
		run.ToolCallCount = outcome.ToolCallCount
		run.ChangedFilesCount = outcome.ChangedFilesCount
		run.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)

		recordedEvents := make([]domain.RunEvent, 0, len(outcome.Events))
		for _, pe := range outcome.Events {
			ev, evErr := appendRunEventDB(ctx, s.st, s.redactor, knownSecrets, domain.RunEvent{
				RunID:          run.ID,
				TaskID:         run.TaskID,
				ConversationID: run.ConversationID,
				Type:           pe.Type,
				Provider:       run.Provider,
				AccountID:      run.AccountID,
				Message:        pe.Message,
				Payload:        pe.Payload,
			}, s.now())
			if evErr == nil {
				recordedEvents = append(recordedEvents, ev)
			}
		}

		if outcome.InputTokens > 0 || outcome.OutputTokens > 0 {
			_, _ = s.accounts.RecordUsage(
				ctx, run.AccountID, run.Provider, run.Model, run.ID,
				outcome.InputTokens, outcome.OutputTokens, outcome.EstimatedCostUSD,
				"", "", strOrEmpty(projectID),
			)
		}

		if run.Status == "failed" {
			errCode := strOrEmpty(run.ErrorCode)
			if errCode == "" {
				errCode = "unknown"
			}
			s.applyAccountFailureSignal(ctx, run.AccountID, run.Provider, errCode)
			_, _ = s.accounts.ReleaseLeasesForRun(ctx, run.ID)
			_, _ = s.worktrees.ReleaseLeasesForRun(ctx, run.ID)

			failoverEligible := errCode == "quota_exhausted" || errCode == "auth_expired" || errCode == "rate_limited"
			if failoverEligible && attempt < 2 {
				run.RequestID = nil
				_ = saveRunAndPublish(ctx, s.st, run, s.now())
				excludedAccounts = append(excludedAccounts, run.AccountID)
				lastErr = fmt.Errorf("%s", strOrEmpty(run.Error))
				continue
			}

			_ = saveRunAndPublish(ctx, s.st, run, s.now())
			_ = updateTaskStatusDB(ctx, s.st, input.TaskID, "failed", true, strOrEmpty(run.Error), s.now())
			insertAuditRecordDB(ctx, s.st, s.now(), "run.start", "orchestrator", input.TaskID, &run.ID, nil, projectID, worktreeID, &run.Provider, &run.AccountID, &run.Model, "failed", run.Error)
			return domain.StartRunResult{
				Run:               run,
				AccountLease:      sel.Lease,
				WorktreeLease:     wtLease,
				Events:            recordedEvents,
				BudgetWarnings:    sel.BudgetWarnings,
				RequiresApproval:  sel.RequiresApproval,
				FailoverAttempted: failoverAttempted,
			}, nil
		}

		if err := saveRunAndPublish(ctx, s.st, run, s.now()); err != nil {
			return domain.StartRunResult{}, err
		}

		if run.Status == "completed" {
			_, _ = s.accounts.ReleaseLeasesForRun(ctx, run.ID)
			_, _ = s.worktrees.ReleaseLeasesForRun(ctx, run.ID)
			_ = updateTaskStatusDB(ctx, s.st, input.TaskID, "to_verify", false, "run completed", s.now())
		} else {
			_ = updateTaskStatusDB(ctx, s.st, input.TaskID, "in_progress", false, "run started", s.now())
		}

		insertAuditRecordDB(ctx, s.st, s.now(), "run.start", "orchestrator", input.TaskID, &run.ID, nil, projectID, worktreeID, &run.Provider, &run.AccountID, &run.Model, "ok", nil)

		return domain.StartRunResult{
			Run:               run,
			AccountLease:      sel.Lease,
			WorktreeLease:     wtLease,
			Events:            recordedEvents,
			BudgetWarnings:    sel.BudgetWarnings,
			RequiresApproval:  sel.RequiresApproval,
			FailoverAttempted: failoverAttempted,
			IdempotentHit:     false,
		}, nil
	}

	if lastErr != nil {
		return domain.StartRunResult{}, lastErr
	}
	return domain.StartRunResult{}, &domain.AccountUnavailableError{
		Message: "failed to start run after failover attempts",
	}
}

func (s *Service) applyAccountFailureSignal(ctx context.Context, accountID, provider, errorCode string) {
	switch errorCode {
	case "auth_expired":
		_, _ = s.accounts.SetAccountHealth(ctx, accountID, "expired")
	case "quota_exhausted":
		rem := 0.0
		_, _ = s.accounts.RecordQuotaSnapshot(ctx, domain.QuotaSnapshot{
			AccountID:  accountID,
			Provider:   provider,
			Window:     "session",
			Remaining:  &rem,
			Confidence: "reported",
		})
		_, _ = s.accounts.SetAccountHealth(ctx, accountID, "degraded")
	}
}

// GetRun returns a single Run by ID, or nil if not found.
func (s *Service) GetRun(ctx context.Context, runID string) (*domain.Run, error) {
	return getRunDB(ctx, s.st.DB(), runID)
}

// ListRuns lists runs ordered newest first, optionally filtered by taskID.
func (s *Service) ListRuns(ctx context.Context, taskID string) ([]domain.Run, error) {
	var rows *sql.Rows
	var err error
	if strings.TrimSpace(taskID) != "" {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id,
				worktree_id, status, continues_run_id, started_at, completed_at, project_id,
				request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
				executor_spec_json, metrics, created_at, updated_at
			 FROM runs WHERE task_id = ? ORDER BY created_at DESC`,
			strings.TrimSpace(taskID),
		)
	} else {
		rows, err = s.st.DB().QueryContext(
			ctx,
			`SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id,
				worktree_id, status, continues_run_id, started_at, completed_at, project_id,
				request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
				executor_spec_json, metrics, created_at, updated_at
			 FROM runs ORDER BY created_at DESC`,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("list runs: %w", err)
	}
	defer rows.Close()

	out := []domain.Run{}
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// PauseRun pauses an active run on its provider and persists status="paused".
func (s *Service) PauseRun(ctx context.Context, runID string) (domain.Run, error) {
	run, err := getRunDB(ctx, s.st.DB(), runID)
	if err != nil {
		return domain.Run{}, err
	}
	if run == nil {
		return domain.Run{}, domain.NewNotFoundError("run %q not found", runID)
	}
	if adapter, ok := s.providers.Get(run.Provider); ok {
		_ = adapter.PauseRun(ctx, run.ID)
	}
	run.Status = "paused"
	run.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
	if err := saveRunAndPublish(ctx, s.st, *run, s.now()); err != nil {
		return domain.Run{}, err
	}
	_, _ = appendRunEventDB(ctx, s.st, s.redactor, s.keychain.KnownMockSecrets(), domain.RunEvent{
		RunID:          run.ID,
		TaskID:         run.TaskID,
		ConversationID: run.ConversationID,
		Type:           "run_paused",
		Provider:       run.Provider,
		AccountID:      run.AccountID,
		Message:        fmt.Sprintf("Run %s paused", run.ID),
	}, s.now())
	insertAuditRecordDB(ctx, s.st, s.now(), "run.pause", "user", run.TaskID, &run.ID, nil, run.ProjectID, run.WorktreeID, &run.Provider, &run.AccountID, &run.Model, "ok", nil)
	return *run, nil
}

// ResumeRun resumes a paused run using its native session and optional prompt.
func (s *Service) ResumeRun(ctx context.Context, runID string, prompt string) (domain.Run, error) {
	run, err := getRunDB(ctx, s.st.DB(), runID)
	if err != nil {
		return domain.Run{}, err
	}
	if run == nil {
		return domain.Run{}, domain.NewNotFoundError("run %q not found", runID)
	}
	if run.Status != "paused" {
		return domain.Run{}, domain.NewConflictError("cannot resume run %q in status %q", runID, run.Status)
	}

	// Ensure account/worktree leases are held while running.
	activeAcctLeases, _ := listAccountLeasesForRunDB(ctx, s.st.DB(), run.ID)
	hasUnreleasedAcct := false
	for _, l := range activeAcctLeases {
		if l.ReleasedAt == nil {
			hasUnreleasedAcct = true
			break
		}
	}
	if !hasUnreleasedAcct {
		if _, err := s.accounts.ReserveLease(ctx, run.ID, domain.ReserveLeaseInput{
			AccountID:     run.AccountID,
			EstimatedCost: run.EstimatedCost,
		}); err != nil {
			return domain.Run{}, err
		}
	}
	if run.ProjectID != nil && run.WorktreeID != nil {
		if _, err := s.worktrees.AcquireLease(ctx, AcquireWorktreeLeaseInput{
			ProjectID:  *run.ProjectID,
			WorktreeID: *run.WorktreeID,
			RunID:      run.ID,
			TaskID:     run.TaskID,
			Mode:       "write",
		}); err != nil {
			return domain.Run{}, err
		}
	}

	adapter, ok := s.providers.Get(run.Provider)
	if !ok {
		return domain.Run{}, domain.NewNotFoundError("provider %q not registered", run.Provider)
	}
	natSess := fmt.Sprintf("%s_sess_%s", run.Provider, run.ID)
	if run.NativeSessionID != nil && *run.NativeSessionID != "" {
		natSess = *run.NativeSessionID
	}
	resumed, err := adapter.ResumeRun(ctx, ProviderRunRequest{
		RunID:           run.ID,
		TaskID:          run.TaskID,
		ConversationID:  run.ConversationID,
		ProjectID:       run.ProjectID,
		AccountID:       run.AccountID,
		Model:           run.Model,
		NativeSessionID: &natSess,
		Prompt:          prompt,
		WorktreeID:      run.WorktreeID,
		KnownSecrets:    s.keychain.KnownMockSecrets(),
	})
	if err != nil {
		return domain.Run{}, err
	}

	run.NativeSessionID = &resumed.NativeSessionID
	run.Status = resumed.Status
	run.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
	if err := saveRunAndPublish(ctx, s.st, *run, s.now()); err != nil {
		return domain.Run{}, err
	}
	msg := fmt.Sprintf("Run %s resumed", run.ID)
	if prompt != "" {
		msg = fmt.Sprintf("Run %s resumed with prompt", run.ID)
	}
	_, _ = appendRunEventDB(ctx, s.st, s.redactor, s.keychain.KnownMockSecrets(), domain.RunEvent{
		RunID:          run.ID,
		TaskID:         run.TaskID,
		ConversationID: run.ConversationID,
		Type:           "run_resumed",
		Provider:       run.Provider,
		AccountID:      run.AccountID,
		Message:        msg,
		Payload:        map[string]any{"prompt": nullIfEmpty(prompt)},
	}, s.now())
	_ = updateTaskStatusDB(ctx, s.st, run.TaskID, "in_progress", false, msg, s.now())
	insertAuditRecordDB(ctx, s.st, s.now(), "run.resume", "user", run.TaskID, &run.ID, nil, run.ProjectID, run.WorktreeID, &run.Provider, &run.AccountID, &run.Model, "ok", nil)
	return *run, nil
}

// CompleteRun completes an active run (verifying worktree write lease), releases leases, and sets task to to_verify.
func (s *Service) CompleteRun(ctx context.Context, runID string, summary string) (domain.Run, error) {
	run, err := getRunDB(ctx, s.st.DB(), runID)
	if err != nil {
		return domain.Run{}, err
	}
	if run == nil {
		return domain.Run{}, domain.NewNotFoundError("run %q not found", runID)
	}
	if run.ProjectID != nil && run.WorktreeID != nil {
		if err := s.worktrees.AssertCanWrite(ctx, *run.ProjectID, *run.WorktreeID, run.ID); err != nil {
			return domain.Run{}, err
		}
	}
	if adapter, ok := s.providers.Get(run.Provider); ok {
		_ = adapter.CompleteRun(ctx, run.ID, summary)
	}
	comp := s.now().UTC().Format(time.RFC3339Nano)
	run.Status = "completed"
	run.CompletedAt = &comp
	run.UpdatedAt = comp
	if err := saveRunAndPublish(ctx, s.st, *run, s.now()); err != nil {
		return domain.Run{}, err
	}
	msg := summary
	if msg == "" {
		msg = fmt.Sprintf("Run %s completed", run.ID)
	}
	_, _ = appendRunEventDB(ctx, s.st, s.redactor, s.keychain.KnownMockSecrets(), domain.RunEvent{
		RunID:          run.ID,
		TaskID:         run.TaskID,
		ConversationID: run.ConversationID,
		Type:           "run_completed",
		Provider:       run.Provider,
		AccountID:      run.AccountID,
		Message:        msg,
	}, s.now())
	_, _ = s.accounts.ReleaseLeasesForRun(ctx, run.ID)
	_, _ = s.worktrees.ReleaseLeasesForRun(ctx, run.ID)
	_ = updateTaskStatusDB(ctx, s.st, run.TaskID, "to_verify", false, msg, s.now())
	insertAuditRecordDB(ctx, s.st, s.now(), "run.complete", "orchestrator", run.TaskID, &run.ID, nil, run.ProjectID, run.WorktreeID, &run.Provider, &run.AccountID, &run.Model, "ok", nil)
	return *run, nil
}

// CancelRun cancels a run, releases its account & worktree leases, and transitions the task to cancelled.
func (s *Service) CancelRun(ctx context.Context, runID string, reason string) (domain.Run, error) {
	run, err := getRunDB(ctx, s.st.DB(), runID)
	if err != nil {
		return domain.Run{}, err
	}
	if run == nil {
		return domain.Run{}, domain.NewNotFoundError("run %q not found", runID)
	}
	if strings.TrimSpace(reason) == "" {
		reason = "Cancelled by user"
	}
	if adapter, ok := s.providers.Get(run.Provider); ok {
		_ = adapter.CancelRun(ctx, run.ID)
	}
	comp := s.now().UTC().Format(time.RFC3339Nano)
	errCode := "cancelled"
	run.Status = "cancelled"
	run.Error = &reason
	run.ErrorCode = &errCode
	run.CompletedAt = &comp
	run.UpdatedAt = comp
	if err := saveRunAndPublish(ctx, s.st, *run, s.now()); err != nil {
		return domain.Run{}, err
	}
	_, _ = appendRunEventDB(ctx, s.st, s.redactor, s.keychain.KnownMockSecrets(), domain.RunEvent{
		RunID:          run.ID,
		TaskID:         run.TaskID,
		ConversationID: run.ConversationID,
		Type:           "run_cancelled",
		Provider:       run.Provider,
		AccountID:      run.AccountID,
		Message:        reason,
	}, s.now())
	_, _ = s.accounts.ReleaseLeasesForRun(ctx, run.ID)
	_, _ = s.worktrees.ReleaseLeasesForRun(ctx, run.ID)
	_ = updateTaskStatusDB(ctx, s.st, run.TaskID, "cancelled", false, reason, s.now())
	insertAuditRecordDB(ctx, s.st, s.now(), "run.cancel", "user", run.TaskID, &run.ID, nil, run.ProjectID, run.WorktreeID, &run.Provider, &run.AccountID, &run.Model, "ok", nil)
	return *run, nil
}

// ListTaskHandoffs returns all handoff records for taskID.
func (s *Service) ListTaskHandoffs(ctx context.Context, taskID string) ([]domain.HandoffRecord, error) {
	return s.handoffs.ListTaskHandoffs(ctx, taskID)
}

// CreateTaskHandoff performs a cross-provider or cross-account handoff on taskID,
// automatically starting an initial source run if the task has no run yet.
func (s *Service) CreateTaskHandoff(ctx context.Context, taskID string, input domain.CreateHandoffInput) (domain.HandoffResult, error) {
	taskRow, err := getTaskMetaDB(ctx, s.st.DB(), taskID)
	if err != nil {
		return domain.HandoffResult{}, err
	}
	if taskRow == nil {
		return domain.HandoffResult{}, domain.NewNotFoundError("task %q not found", taskID)
	}

	var wsPath *string
	if taskRow.PrimaryProjectID != nil && *taskRow.PrimaryProjectID != "" {
		if rp, pErr := getProjectRealPathDB(ctx, s.st.DB(), *taskRow.PrimaryProjectID); pErr == nil && rp != "" {
			wsPath = &rp
		}
	}

	sourceRunID := input.SourceRunID
	if sourceRunID == nil || strings.TrimSpace(*sourceRunID) == "" {
		runs, err := s.ListRuns(ctx, taskID)
		if err != nil {
			return domain.HandoffResult{}, err
		}
		if len(runs) > 0 {
			idCopy := runs[0].ID
			sourceRunID = &idCopy
		} else {
			initialProvider := "claude"
			if NormalizeProviderID(input.TargetProvider) == "claude" {
				initialProvider = "codex"
			}
			goal := strings.TrimSpace(input.Goal)
			if goal == "" {
				goal = taskRow.Title
			}
			started, startErr := s.StartRun(ctx, domain.StartRunInput{
				TaskID:         taskID,
				ConversationID: taskRow.SourceConversationID,
				ProjectID:      taskRow.PrimaryProjectID,
				WorkspacePath:  wsPath,
				Provider:       initialProvider,
				Goal:           goal,
			})
			if startErr != nil {
				return domain.HandoffResult{}, startErr
			}
			idCopy := started.Run.ID
			sourceRunID = &idCopy
		}
	}

	input.SourceRunID = sourceRunID
	if input.Goal == "" {
		input.Goal = taskRow.Title
	}
	return s.handoffs.ExecuteHandoff(ctx, taskID, input, HandoffRequestOptions{
		Trigger:       "manual",
		WorkspacePath: wsPath,
	})
}

// CreateTaskHandoffWithOptions exposes full handoff options (trigger, simulated target failure,
// known secrets, excluded accounts) for internal callers and tests.
func (s *Service) CreateTaskHandoffWithOptions(
	ctx context.Context,
	taskID string,
	input domain.CreateHandoffInput,
	opts HandoffRequestOptions,
) (domain.HandoffResult, error) {
	return s.handoffs.ExecuteHandoff(ctx, taskID, input, opts)
}

// --- Shared DB persistence helpers for execution ---

func saveRunAndPublish(ctx context.Context, st *store.Store, run domain.Run, now time.Time) error {
	var ev domain.DomainEvent
	err := st.InTx(ctx, func(tx *sql.Tx) error {
		if run.CreatedAt == "" {
			run.CreatedAt = now.UTC().Format(time.RFC3339Nano)
		}
		if run.UpdatedAt == "" {
			run.UpdatedAt = run.CreatedAt
		}
		metrics := run.Metrics
		if metrics == nil {
			metrics = map[string]any{}
		}
		metricsRaw, err := json.Marshal(metrics)
		if err != nil {
			return err
		}
		var estCost any
		if run.EstimatedCost != nil {
			estCost = *run.EstimatedCost
		}
		var execSpecRaw any
		if run.ExecutorSpec != nil {
			if b, mErr := json.Marshal(run.ExecutorSpec); mErr == nil {
				execSpecRaw = string(b)
			}
		}
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO runs (
				id, task_id, conversation_id, provider, account_id, model, native_session_id,
				worktree_id, status, continues_run_id, started_at, completed_at, project_id,
				request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
				executor_spec_json, metrics, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				native_session_id = excluded.native_session_id,
				status = excluded.status,
				started_at = excluded.started_at,
				completed_at = excluded.completed_at,
				request_id = excluded.request_id,
				error = excluded.error,
				error_code = excluded.error_code,
				estimated_cost = excluded.estimated_cost,
				tool_call_count = excluded.tool_call_count,
				changed_files_count = excluded.changed_files_count,
				executor_spec_json = COALESCE(excluded.executor_spec_json, runs.executor_spec_json),
				metrics = excluded.metrics,
				updated_at = excluded.updated_at`,
			run.ID, run.TaskID, nullStrPtr(run.ConversationID), run.Provider, run.AccountID,
			run.Model, nullStrPtr(run.NativeSessionID), nullStrPtr(run.WorktreeID), run.Status,
			nullStrPtr(run.ContinuesRunID), nullStrPtr(run.StartedAt), nullStrPtr(run.CompletedAt),
			nullStrPtr(run.ProjectID), nullStrPtr(run.RequestID), nullStrPtr(run.Error), nullStrPtr(run.ErrorCode),
			estCost, run.ToolCallCount, run.ChangedFilesCount, execSpecRaw, string(metricsRaw), run.CreatedAt, run.UpdatedAt,
		); err != nil {
			return fmt.Errorf("upsert run %q: %w", run.ID, err)
		}
		var evErr error
		ev, evErr = st.Events().AppendTx(ctx, tx, "run", run.ID, "run.saved", map[string]any{
			"run":    run,
			"taskId": run.TaskID,
		}, now)
		return evErr
	})
	if err != nil {
		return err
	}
	st.Events().Publish(ev)
	return nil
}

func saveHandoffAndPublish(ctx context.Context, st *store.Store, rec domain.HandoffRecord, now time.Time) error {
	var ev domain.DomainEvent
	err := st.InTx(ctx, func(tx *sql.Tx) error {
		ctxRaw, err := json.Marshal(rec.Context)
		if err != nil {
			return err
		}
		reqID := ""
		if rec.HandoffRequestID != nil {
			reqID = *rec.HandoffRequestID
		}
		if reqID == "" {
			reqID = rec.ID
		}
		convID := ""
		if rec.ConversationID != nil {
			convID = *rec.ConversationID
		}
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO handoffs (
				id, handoff_request_id, task_id, conversation_id, source_run_id, target_run_id,
				source_provider, target_provider, source_account_id, target_account_id, target_model,
				mode, trigger, status, reason, context_artifact_id, context, context_json, error,
				created_at, updated_at, completed_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				target_run_id = excluded.target_run_id,
				target_provider = excluded.target_provider,
				target_account_id = excluded.target_account_id,
				target_model = excluded.target_model,
				mode = excluded.mode,
				status = excluded.status,
				reason = excluded.reason,
				context_artifact_id = excluded.context_artifact_id,
				context = excluded.context,
				context_json = excluded.context_json,
				error = excluded.error,
				updated_at = excluded.updated_at,
				completed_at = excluded.completed_at`,
			rec.ID, reqID, rec.TaskID, convID, rec.SourceRunID, nullStrPtr(rec.TargetRunID),
			rec.SourceProvider, rec.TargetProvider, rec.SourceAccountID, nullStrPtr(rec.TargetAccountID),
			nullStrPtr(rec.TargetModel), rec.Mode, rec.Trigger, rec.Status, nullStrPtr(rec.Reason),
			nullStrPtr(rec.ContextArtifactID), string(ctxRaw), string(ctxRaw), nullStrPtr(rec.Error),
			rec.CreatedAt, rec.UpdatedAt, nullStrPtr(rec.CompletedAt),
		); err != nil {
			return fmt.Errorf("upsert handoff %q: %w", rec.ID, err)
		}
		var evErr error
		ev, evErr = st.Events().AppendTx(ctx, tx, "handoff", rec.ID, "handoff.updated", map[string]any{
			"handoff": rec,
			"taskId":  rec.TaskID,
			"status":  rec.Status,
		}, now)
		return evErr
	})
	if err != nil {
		return err
	}
	st.Events().Publish(ev)
	return nil
}

func appendRunEventDB(
	ctx context.Context,
	st *store.Store,
	redactor *SecretRedactor,
	knownSecrets []string,
	evt domain.RunEvent,
	now time.Time,
) (domain.RunEvent, error) {
	if evt.ID == "" {
		evt.ID = newID("revt")
	}
	evt.Message, _ = redactor.RedactString(evt.Message, knownSecrets...)
	evt.Payload, _ = redactor.RedactMap(evt.Payload, knownSecrets...)
	if evt.OccurredAt == "" {
		evt.OccurredAt = now.UTC().Format(time.RFC3339Nano)
	}
	payloadRaw, err := json.Marshal(evt.Payload)
	if err != nil {
		return domain.RunEvent{}, err
	}

	var domEv domain.DomainEvent
	err = st.InTx(ctx, func(tx *sql.Tx) error {
		var maxTaskSeq, maxConvSeq int
		_ = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(sequence), 0) FROM run_events WHERE task_id = ?", evt.TaskID).Scan(&maxTaskSeq)
		if evt.ConversationID != nil && *evt.ConversationID != "" {
			_ = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(sequence), 0) FROM run_events WHERE conversation_id = ?", *evt.ConversationID).Scan(&maxConvSeq)
		}
		seq := maxTaskSeq
		if maxConvSeq > seq {
			seq = maxConvSeq
		}
		evt.Sequence = seq + 1

		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO run_events (
				id, run_id, task_id, conversation_id, handoff_id, sequence, type,
				provider, account_id, message, payload_json, occurred_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			evt.ID, evt.RunID, evt.TaskID, nullStrPtr(evt.ConversationID), nullStrPtr(evt.HandoffID),
			evt.Sequence, evt.Type, evt.Provider, evt.AccountID, evt.Message, string(payloadRaw), evt.OccurredAt,
		); err != nil {
			return fmt.Errorf("insert run_event: %w", err)
		}
		var evErr error
		domEv, evErr = st.Events().AppendTx(ctx, tx, "run", evt.RunID, "run."+evt.Type, map[string]any{
			"runId":    evt.RunID,
			"taskId":   evt.TaskID,
			"message":  evt.Message,
			"provider": evt.Provider,
		}, now)
		return evErr
	})
	if err != nil {
		return domain.RunEvent{}, err
	}
	st.Events().Publish(domEv)
	return evt, nil
}

func updateTaskStatusDB(ctx context.Context, st *store.Store, taskID, nextStatus string, needsAction bool, reason string, now time.Time) error {
	var ev domain.DomainEvent
	var updated bool
	err := st.InTx(ctx, func(tx *sql.Tx) error {
		var curStatus string
		err := tx.QueryRowContext(ctx, "SELECT status FROM tasks WHERE id = ?", taskID).Scan(&curStatus)
		if errors.Is(err, sql.ErrNoRows) || err != nil {
			return err
		}
		if curStatus == nextStatus || curStatus == "done" || curStatus == "cancelled" {
			return nil
		}
		nowISO := now.UTC().Format(time.RFC3339Nano)
		var completedAt any
		if nextStatus == "done" || nextStatus == "cancelled" {
			completedAt = nowISO
		}
		if _, err := tx.ExecContext(
			ctx,
			"UPDATE tasks SET status = ?, needs_action = ?, updated_at = ?, completed_at = ? WHERE id = ?",
			nextStatus, boolInt(needsAction), nowISO, completedAt, taskID,
		); err != nil {
			return err
		}
		var evErr error
		ev, evErr = st.Events().AppendTx(ctx, tx, "task", taskID, "task.status_changed", map[string]any{
			"from":        curStatus,
			"to":          nextStatus,
			"needsAction": needsAction,
			"reason":      nullIfEmpty(reason),
			"updatedAt":   nowISO,
			"completedAt": completedAt,
		}, now)
		if evErr == nil {
			updated = true
		}
		return evErr
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if updated {
		st.Events().Publish(ev)
	}
	return nil
}

func insertAuditRecordDB(
	ctx context.Context,
	st *store.Store,
	now time.Time,
	action, actor, taskID string,
	runID, handoffID, projectID, worktreeID, provider, accountID, model *string,
	result string,
	errStr *string,
) {
	nowISO := now.UTC().Format(time.RFC3339Nano)
	_, _ = st.DB().ExecContext(
		ctx,
		`INSERT INTO audit_records (
			id, actor, bot_id, agent, project_id, worktree_id, provider, account_id, model,
			action, original_request, approved_by, approved_at, tool_calls, result, error,
			task_id, run_id, handoff_id, approval_id, created_at
		) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, '[]', ?, ?, ?, ?, ?, NULL, ?)
		ON CONFLICT(id) DO NOTHING`,
		newID("audit"), actor, nullStrPtr(projectID), nullStrPtr(worktreeID),
		nullStrPtr(provider), nullStrPtr(accountID), nullStrPtr(model),
		action, result, nullStrPtr(errStr), taskID, nullStrPtr(runID), nullStrPtr(handoffID), nowISO,
	)
}

func getRunDB(ctx context.Context, db *sql.DB, runID string) (*domain.Run, error) {
	row := db.QueryRowContext(
		ctx,
		`SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id,
			worktree_id, status, continues_run_id, started_at, completed_at, project_id,
			request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
			executor_spec_json, metrics, created_at, updated_at
		 FROM runs WHERE id = ?`,
		runID,
	)
	r, err := scanRun(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func getRunByRequestIDDB(ctx context.Context, db *sql.DB, requestID string) (*domain.Run, error) {
	row := db.QueryRowContext(
		ctx,
		`SELECT id, task_id, conversation_id, provider, account_id, model, native_session_id,
			worktree_id, status, continues_run_id, started_at, completed_at, project_id,
			request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
			executor_spec_json, metrics, created_at, updated_at
		 FROM runs WHERE request_id = ? LIMIT 1`,
		requestID,
	)
	r, err := scanRun(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

type taskMetaRow struct {
	ID                   string
	Title                string
	PrimaryProjectID     *string
	SourceConversationID *string
}

func getTaskMetaDB(ctx context.Context, db *sql.DB, taskID string) (*taskMetaRow, error) {
	var t taskMetaRow
	var pp, sc sql.NullString
	err := db.QueryRowContext(ctx, "SELECT id, title, primary_project_id, source_conversation_id FROM tasks WHERE id = ?", taskID).Scan(&t.ID, &t.Title, &pp, &sc)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	t.PrimaryProjectID = scanNullStr(pp)
	t.SourceConversationID = scanNullStr(sc)
	return &t, nil
}

func getProjectRealPathDB(ctx context.Context, db *sql.DB, projectID string) (string, error) {
	var rp string
	err := db.QueryRowContext(ctx, "SELECT real_path FROM projects WHERE id = ?", projectID).Scan(&rp)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return rp, err
}

func listAccountLeasesForRunDB(ctx context.Context, db *sql.DB, runID string) ([]domain.AccountLease, error) {
	rows, err := db.QueryContext(
		ctx,
		`SELECT id, account_id, run_id, reserved_at, expires_at, released_at, estimated_cost
		 FROM account_leases WHERE run_id = ?`,
		runID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAccountLeases(rows)
}

func listWorktreeLeasesForRunDB(ctx context.Context, db *sql.DB, runID string) ([]domain.WorktreeLease, error) {
	rows, err := db.QueryContext(
		ctx,
		`SELECT id, project_id, worktree_id, worktree_path, run_id, task_id, mode, write_blocked, acquired_at, expires_at, released_at
		 FROM worktree_leases WHERE run_id = ?`,
		runID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanWorktreeLeases(rows)
}

func listRunEventsByRunDB(ctx context.Context, db *sql.DB, runID string) ([]domain.RunEvent, error) {
	rows, err := db.QueryContext(
		ctx,
		`SELECT id, run_id, task_id, conversation_id, handoff_id, sequence, type,
			provider, account_id, message, payload_json, occurred_at
		 FROM run_events WHERE run_id = ? ORDER BY sequence ASC`,
		runID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.RunEvent{}
	for rows.Next() {
		var re domain.RunEvent
		var convID, handoffID, msg, payloadRaw sql.NullString
		if err := rows.Scan(
			&re.ID, &re.RunID, &re.TaskID, &convID, &handoffID, &re.Sequence, &re.Type,
			&re.Provider, &re.AccountID, &msg, &payloadRaw, &re.OccurredAt,
		); err != nil {
			return nil, err
		}
		re.ConversationID = scanNullStr(convID)
		re.HandoffID = scanNullStr(handoffID)
		if msg.Valid {
			re.Message = msg.String
		}
		re.Payload = map[string]any{}
		if payloadRaw.Valid && payloadRaw.String != "" {
			_ = json.Unmarshal([]byte(payloadRaw.String), &re.Payload)
		}
		out = append(out, re)
	}
	return out, rows.Err()
}

func scanRun(row rowScanner) (domain.Run, error) {
	var r domain.Run
	var convID, natSess, wtID, contID, startedAt, completedAt, projID, reqID, errStr, errCode, execSpecRaw, metricsRaw sql.NullString
	var estCost sql.NullFloat64
	if err := row.Scan(
		&r.ID, &r.TaskID, &convID, &r.Provider, &r.AccountID, &r.Model, &natSess,
		&wtID, &r.Status, &contID, &startedAt, &completedAt, &projID,
		&reqID, &errStr, &errCode, &estCost, &r.ToolCallCount, &r.ChangedFilesCount,
		&execSpecRaw, &metricsRaw, &r.CreatedAt, &r.UpdatedAt,
	); err != nil {
		return domain.Run{}, err
	}
	if execSpecRaw.Valid && strings.TrimSpace(execSpecRaw.String) != "" && execSpecRaw.String != "null" {
		var spec domain.DynamicExecutorSpec
		if json.Unmarshal([]byte(execSpecRaw.String), &spec) == nil {
			r.ExecutorSpec = &spec
		}
	}
	r.ConversationID = scanNullStr(convID)
	r.NativeSessionID = scanNullStr(natSess)
	r.WorktreeID = scanNullStr(wtID)
	r.ContinuesRunID = scanNullStr(contID)
	r.StartedAt = scanNullStr(startedAt)
	r.CompletedAt = scanNullStr(completedAt)
	r.ProjectID = scanNullStr(projID)
	r.RequestID = scanNullStr(reqID)
	r.Error = scanNullStr(errStr)
	r.ErrorCode = scanNullStr(errCode)
	if estCost.Valid {
		v := estCost.Float64
		r.EstimatedCost = &v
	}
	r.Metrics = map[string]any{}
	if metricsRaw.Valid && metricsRaw.String != "" {
		_ = json.Unmarshal([]byte(metricsRaw.String), &r.Metrics)
	}
	return r, nil
}
