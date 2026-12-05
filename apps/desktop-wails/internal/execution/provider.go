package execution

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

// LookPathFunc detects whether a CLI binary exists on PATH.
type LookPathFunc func(file string) (string, error)

// ExecutionHook allows deterministic test or custom in-process overrides for provider runs.
type ExecutionHook func(ctx context.Context, req ProviderRunRequest) (ProviderRunOutcome, error)

// ProviderCapabilities describes capabilities of a LocalCLIProvider.
type ProviderCapabilities struct {
	Provider             string
	DisplayName          string
	Models               []string
	DefaultModel         string
	Tools                []string
	SupportsNativeResume bool
	CLIBinaries          []string
	ExecutionModes       []string
}

// ProviderConfig configures a LocalCLIProvider.
type ProviderConfig struct {
	Provider             string
	DisplayName          string
	Models               []string
	DefaultModel         string
	Tools                []string
	CLIBinaries          []string
	CLIArgsBuilder       func(prompt string, req ProviderRunRequest) []string
	SupportsNativeResume bool
	DefaultMode          string // "deterministic" (default) or "cli"
	CostPer1kTokensUSD   float64
}

// ProviderRunRequest carries normalized inputs to start or resume a provider run.
type ProviderRunRequest struct {
	RunID              string
	TaskID             string
	ConversationID     *string
	ProjectID          *string
	AccountID          string
	Model              string
	NativeSessionID    *string
	Goal               string
	Prompt             string
	AcceptanceCriteria []string
	UserConstraints    []string
	PermissionMode     string
	WorkspacePath      *string
	WorktreeID         *string
	HandoffContext     *domain.HandoffContext
	ExecutionMode      string
	AutoComplete       bool
	SimulateFailure    string
	KnownSecrets       []string
	IsResume           bool
}

// ProviderRunEvent represents an event buffered during provider run execution.
type ProviderRunEvent struct {
	ID         string
	Type       string
	Message    string
	Payload    map[string]any
	OccurredAt string
}

// ProviderRunOutcome captures the outcome of starting, resuming, or completing a provider run.
type ProviderRunOutcome struct {
	RunID             string
	Provider          string
	AccountID         string
	Model             string
	NativeSessionID   string
	Status            string
	StartedAt         string
	CompletedAt       *string
	Error             *string
	ErrorCode         *string
	InputTokens       int
	OutputTokens      int
	EstimatedCostUSD  float64
	ToolCallCount     int
	ChangedFilesCount int
	Events            []ProviderRunEvent
}

// ContextSnapshot captures in-memory execution context for checkpointing/handoff.
type ContextSnapshot struct {
	RunID              string
	Provider           string
	NativeSessionID    *string
	Goal               string
	AcceptanceCriteria []string
	UserConstraints    []string
	Decisions          []string
	BaseCommit         *string
	DiffContent        *string
	TestOutput         *string
	ChangedFiles       []string
	RecentSummary      string
	OpenQuestions      []string
	NextActions        []string
	PermissionMode     string
	RiskFlags          []string
	ExcludedSecrets    []string
	CapturedAt         string
}

// ProviderStartError represents a start_failure raised by a provider before a run enters running state.
type ProviderStartError struct {
	Provider string
	Code     string
	Message  string
}

func (e *ProviderStartError) Error() string { return e.Message }

type internalRunState struct {
	outcome            ProviderRunOutcome
	goal               string
	acceptanceCriteria []string
	userConstraints    []string
	decisions          []string
	openQuestions      []string
	nextActions        []string
	permissionMode     string
	riskFlags          []string
	excludedSecrets    map[string]struct{}
	knownSecrets       []string
	workspacePath      *string
	worktreeID         *string
	baseCommit         *string
	diffContent        *string
	testOutput         *string
	changedFiles       []string
	recentSummary      string
	cancelFunc         context.CancelFunc
}

// LocalCLIProvider executes runs via deterministic workspace inspection or real CLI invocation,
// and detects installed CLI binaries cleanly.
type LocalCLIProvider struct {
	cfg      ProviderConfig
	lookPath LookPathFunc
	redactor *SecretRedactor
	now      func() time.Time

	mu                  sync.RWMutex
	runs                map[string]*internalRunState
	sessions            map[string]*internalRunState
	hook                ExecutionHook
	defaultSimFailure   string
	accountSimFailures  map[string]string
}

// NewLocalCLIProvider constructs a LocalCLIProvider.
func NewLocalCLIProvider(cfg ProviderConfig, lookPath LookPathFunc, now func() time.Time) *LocalCLIProvider {
	if lookPath == nil {
		lookPath = exec.LookPath
	}
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	if cfg.DefaultMode == "" {
		cfg.DefaultMode = "deterministic"
	}
	return &LocalCLIProvider{
		cfg:                cfg,
		lookPath:           lookPath,
		redactor:           NewSecretRedactor(),
		now:                now,
		runs:               make(map[string]*internalRunState),
		sessions:           make(map[string]*internalRunState),
		accountSimFailures: make(map[string]string),
	}
}

// SetHook registers or clears an ExecutionHook for deterministic test/mock execution.
func (p *LocalCLIProvider) SetHook(hook ExecutionHook) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.hook = hook
}

// SetSimulatedFailure injects or clears a simulated failure code (optionally scoped to accountID).
func (p *LocalCLIProvider) SetSimulatedFailure(errorCode string, accountID string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if accountID != "" {
		if errorCode == "" {
			delete(p.accountSimFailures, accountID)
		} else {
			p.accountSimFailures[accountID] = errorCode
		}
		return
	}
	p.defaultSimFailure = errorCode
}

func (p *LocalCLIProvider) resolveSimulatedFailure(accountID, explicit string) string {
	if explicit != "" {
		return explicit
	}
	p.mu.RLock()
	defer p.mu.RUnlock()
	if code, ok := p.accountSimFailures[accountID]; ok && code != "" {
		return code
	}
	return p.defaultSimFailure
}

// Capabilities returns static capabilities metadata for this provider.
func (p *LocalCLIProvider) Capabilities() ProviderCapabilities {
	modes := []string{"deterministic"}
	if len(p.cfg.CLIBinaries) > 0 {
		modes = append(modes, "cli")
	}
	return ProviderCapabilities{
		Provider:             p.cfg.Provider,
		DisplayName:          p.cfg.DisplayName,
		Models:               append([]string(nil), p.cfg.Models...),
		DefaultModel:         p.cfg.DefaultModel,
		Tools:                append([]string(nil), p.cfg.Tools...),
		SupportsNativeResume: p.cfg.SupportsNativeResume,
		CLIBinaries:          append([]string(nil), p.cfg.CLIBinaries...),
		ExecutionModes:       modes,
	}
}

// DetectBinary checks whether any configured CLI binary is installed on PATH.
func (p *LocalCLIProvider) DetectBinary() (installed bool, resolvedPath string) {
	if len(p.cfg.CLIBinaries) == 0 {
		return true, ""
	}
	for _, bin := range p.cfg.CLIBinaries {
		if path, err := p.lookPath(bin); err == nil && path != "" {
			return true, path
		}
	}
	return false, ""
}

// HealthCheck inspects CLI installation and returns ProviderInfo for ListProviders and AccountBroker.
func (p *LocalCLIProvider) HealthCheck(_ context.Context) domain.ProviderInfo {
	installed, path := p.DetectBinary()
	available := true
	authenticated := true
	var detail string

	if len(p.cfg.CLIBinaries) == 0 {
		detail = "Built-in local deterministic provider ready"
	} else if installed {
		detail = fmt.Sprintf("%s CLI detected at %s", p.cfg.DisplayName, path)
	} else if p.cfg.DefaultMode == "cli" {
		available = false
		authenticated = false
		detail = fmt.Sprintf("%s CLI not installed on PATH", p.cfg.CLIBinaries[0])
	} else {
		detail = fmt.Sprintf("%s CLI not installed; deterministic local execution mode active", p.cfg.CLIBinaries[0])
	}

	return domain.ProviderInfo{
		ID:            p.cfg.Provider,
		Name:          p.cfg.DisplayName,
		Kind:          p.cfg.Provider,
		Available:     available,
		Authenticated: authenticated,
		Installed:     installed,
		Models:        append([]string(nil), p.cfg.Models...),
		Capabilities:  append([]string(nil), p.cfg.Tools...),
		DefaultModel:  p.cfg.DefaultModel,
		Source:        "botvis",
		Detail:        &detail,
	}
}

// StartRun launches a new run in deterministic, hook, or CLI mode.
func (p *LocalCLIProvider) StartRun(ctx context.Context, req ProviderRunRequest) (ProviderRunOutcome, error) {
	if req.RunID == "" {
		req.RunID = newID("run")
	}
	if req.Model == "" {
		req.Model = p.cfg.DefaultModel
	}
	mode := req.ExecutionMode
	if mode == "" {
		mode = p.cfg.DefaultMode
	}

	if simFail := p.resolveSimulatedFailure(req.AccountID, req.SimulateFailure); simFail == "start_failure" {
		return ProviderRunOutcome{}, &ProviderStartError{
			Provider: p.cfg.Provider,
			Code:     "start_failure",
			Message:  fmt.Sprintf("Simulated start_failure on provider %s (account %s)", p.cfg.Provider, req.AccountID),
		}
	}

	p.mu.RLock()
	hook := p.hook
	p.mu.RUnlock()
	if hook != nil {
		out, err := hook(ctx, req)
		if err != nil {
			return out, err
		}
		if out.RunID == "" {
			out.RunID = req.RunID
		}
		if out.Provider == "" {
			out.Provider = p.cfg.Provider
		}
		if out.AccountID == "" {
			out.AccountID = req.AccountID
		}
		if out.Model == "" {
			out.Model = req.Model
		}
		if out.NativeSessionID == "" {
			out.NativeSessionID = fmt.Sprintf("%s_sess_%s", p.cfg.Provider, newID("s")[2:])
		}
		if out.StartedAt == "" {
			out.StartedAt = p.now().UTC().Format(time.RFC3339Nano)
		}
		if out.Status == "" {
			out.Status = "running"
		}
		p.storeHookState(req, out)
		return out, nil
	}

	return p.executeLocalRun(ctx, req, mode, false)
}

// ResumeRun resumes an existing native session (or continues via HandoffContext).
func (p *LocalCLIProvider) ResumeRun(ctx context.Context, req ProviderRunRequest) (ProviderRunOutcome, error) {
	if req.RunID == "" {
		req.RunID = newID("run")
	}
	if req.Model == "" {
		req.Model = p.cfg.DefaultModel
	}
	mode := req.ExecutionMode
	if mode == "" {
		mode = p.cfg.DefaultMode
	}

	if simFail := p.resolveSimulatedFailure(req.AccountID, req.SimulateFailure); simFail == "start_failure" {
		return ProviderRunOutcome{}, &ProviderStartError{
			Provider: p.cfg.Provider,
			Code:     "start_failure",
			Message:  fmt.Sprintf("Simulated resume start_failure on provider %s (account %s)", p.cfg.Provider, req.AccountID),
		}
	}

	p.mu.RLock()
	hook := p.hook
	p.mu.RUnlock()
	if hook != nil {
		req.IsResume = true
		out, err := hook(ctx, req)
		if err != nil {
			return out, err
		}
		if out.RunID == "" {
			out.RunID = req.RunID
		}
		if out.Provider == "" {
			out.Provider = p.cfg.Provider
		}
		if out.AccountID == "" {
			out.AccountID = req.AccountID
		}
		if out.Model == "" {
			out.Model = req.Model
		}
		if out.NativeSessionID == "" && req.NativeSessionID != nil {
			out.NativeSessionID = *req.NativeSessionID
		}
		if out.StartedAt == "" {
			out.StartedAt = p.now().UTC().Format(time.RFC3339Nano)
		}
		if out.Status == "" {
			out.Status = "running"
		}
		p.storeHookState(req, out)
		return out, nil
	}

	return p.executeLocalRun(ctx, req, mode, true)
}

func (p *LocalCLIProvider) storeHookState(req ProviderRunRequest, out ProviderRunOutcome) {
	p.mu.Lock()
	defer p.mu.Unlock()
	st := &internalRunState{
		outcome:         out,
		goal:            req.Goal,
		permissionMode:  req.PermissionMode,
		excludedSecrets: map[string]struct{}{},
		knownSecrets:    append([]string(nil), req.KnownSecrets...),
		workspacePath:   req.WorkspacePath,
		worktreeID:      req.WorktreeID,
		recentSummary:   req.Goal,
	}
	if req.HandoffContext != nil {
		st.acceptanceCriteria = append([]string(nil), req.HandoffContext.AcceptanceCriteria...)
		st.userConstraints = append([]string(nil), req.HandoffContext.UserConstraints...)
		st.decisions = append([]string(nil), req.HandoffContext.Decisions...)
		st.openQuestions = append([]string(nil), req.HandoffContext.OpenQuestions...)
		st.nextActions = append([]string(nil), req.HandoffContext.NextActions...)
		st.riskFlags = append([]string(nil), req.HandoffContext.RiskFlags...)
		st.baseCommit = req.HandoffContext.BaseCommit
	}
	p.runs[out.RunID] = st
	if out.NativeSessionID != "" {
		p.sessions[out.NativeSessionID] = st
	}
}

func (p *LocalCLIProvider) executeLocalRun(ctx context.Context, req ProviderRunRequest, mode string, isResume bool) (ProviderRunOutcome, error) {
	redGoal, goalExcluded := p.redactor.RedactString(req.Goal, req.KnownSecrets...)
	redPrompt, promptExcluded := p.redactor.RedactString(req.Prompt, req.KnownSecrets...)
	var sanitizedHandoff *domain.HandoffContext
	var handoffExcluded []string
	if req.HandoffContext != nil {
		redHC, hcEx := p.redactor.RedactHandoffContext(*req.HandoffContext, req.KnownSecrets...)
		sanitizedHandoff = &redHC
		handoffExcluded = hcEx
	}

	var prevState *internalRunState
	if isResume && req.NativeSessionID != nil && *req.NativeSessionID != "" {
		p.mu.RLock()
		prevState = p.sessions[*req.NativeSessionID]
		p.mu.RUnlock()
	}

	natSessID := fmt.Sprintf("%s_sess_%s", p.cfg.Provider, newID("s")[2:])
	if req.NativeSessionID != nil && *req.NativeSessionID != "" {
		natSessID = *req.NativeSessionID
	} else if prevState != nil && prevState.outcome.NativeSessionID != "" {
		natSessID = prevState.outcome.NativeSessionID
	}

	startedAt := p.now().UTC().Format(time.RFC3339Nano)
	excluded := map[string]struct{}{}
	for _, s := range goalExcluded {
		excluded[s] = struct{}{}
	}
	for _, s := range promptExcluded {
		excluded[s] = struct{}{}
	}
	for _, s := range handoffExcluded {
		excluded[s] = struct{}{}
	}
	if prevState != nil {
		for s := range prevState.excludedSecrets {
			excluded[s] = struct{}{}
		}
	}

	goal := redGoal
	if goal == "" && sanitizedHandoff != nil {
		goal = sanitizedHandoff.Goal
	}
	if goal == "" && prevState != nil {
		goal = prevState.goal
	}
	if goal == "" && redPrompt != "" {
		goal = redPrompt
	}
	if goal == "" {
		goal = "Execute task"
	}

	permMode := req.PermissionMode
	if permMode == "" && sanitizedHandoff != nil {
		permMode = sanitizedHandoff.PermissionMode
	}
	if permMode == "" {
		permMode = "workspace_write"
	}

	st := &internalRunState{
		outcome: ProviderRunOutcome{
			RunID:           req.RunID,
			Provider:        p.cfg.Provider,
			AccountID:       req.AccountID,
			Model:           req.Model,
			NativeSessionID: natSessID,
			Status:          "running",
			StartedAt:       startedAt,
		},
		goal:               goal,
		acceptanceCriteria: append([]string(nil), req.AcceptanceCriteria...),
		userConstraints:    append([]string(nil), req.UserConstraints...),
		permissionMode:     permMode,
		excludedSecrets:    excluded,
		knownSecrets:       append([]string(nil), req.KnownSecrets...),
		workspacePath:      req.WorkspacePath,
		worktreeID:         req.WorktreeID,
	}

	if sanitizedHandoff != nil {
		if len(st.acceptanceCriteria) == 0 {
			st.acceptanceCriteria = append([]string(nil), sanitizedHandoff.AcceptanceCriteria...)
		}
		if len(st.userConstraints) == 0 {
			st.userConstraints = append([]string(nil), sanitizedHandoff.UserConstraints...)
		}
		st.decisions = append([]string(nil), sanitizedHandoff.Decisions...)
		st.openQuestions = append([]string(nil), sanitizedHandoff.OpenQuestions...)
		st.nextActions = append([]string(nil), sanitizedHandoff.NextActions...)
		st.riskFlags = append([]string(nil), sanitizedHandoff.RiskFlags...)
		st.baseCommit = sanitizedHandoff.BaseCommit
	} else if prevState != nil {
		st.decisions = append([]string(nil), prevState.decisions...)
		st.openQuestions = append([]string(nil), prevState.openQuestions...)
		st.nextActions = append([]string(nil), prevState.nextActions...)
		st.riskFlags = append([]string(nil), prevState.riskFlags...)
		st.baseCommit = prevState.baseCommit
		st.diffContent = prevState.diffContent
		st.testOutput = prevState.testOutput
		st.changedFiles = append([]string(nil), prevState.changedFiles...)
	}

	if len(st.nextActions) == 0 {
		st.nextActions = []string{"Complete goal and verify results"}
	}

	if isResume {
		if redPrompt != "" {
			st.recentSummary = redPrompt
		} else if sanitizedHandoff != nil && sanitizedHandoff.RecentSummary != "" {
			st.recentSummary = sanitizedHandoff.RecentSummary
		} else {
			st.recentSummary = fmt.Sprintf("Resumed native session %s", natSessID)
		}
		p.pushEvent(st, "run_resumed", fmt.Sprintf("%s natively resumed session %s as run %s", p.cfg.DisplayName, natSessID, req.RunID), map[string]any{
			"nativeSessionId": natSessID,
			"model":           req.Model,
			"nativeResume":    true,
		})
	} else {
		if sanitizedHandoff != nil && sanitizedHandoff.RecentSummary != "" {
			st.recentSummary = fmt.Sprintf("Continued from %s: %s", sanitizedHandoff.SourceRunID, sanitizedHandoff.RecentSummary)
		} else {
			st.recentSummary = fmt.Sprintf("Started %s run for goal: %s", p.cfg.DisplayName, goal)
		}
		p.pushEvent(st, "run_started", fmt.Sprintf("%s started run %s (%s)", p.cfg.DisplayName, req.RunID, req.Model), map[string]any{
			"model":             req.Model,
			"nativeSessionId":   natSessID,
			"mode":              mode,
			"hasHandoffContext": sanitizedHandoff != nil,
		})
		if sanitizedHandoff != nil {
			p.pushEvent(st, "message", fmt.Sprintf("Injected HandoffContext from %s (decisions=%d, nextActions=%d)", sanitizedHandoff.SourceRunID, len(sanitizedHandoff.Decisions), len(sanitizedHandoff.NextActions)), map[string]any{
				"sourceRunId":     sanitizedHandoff.SourceRunID,
				"diffArtifactId":  sanitizedHandoff.DiffArtifactID,
				"testArtifactId":  sanitizedHandoff.TestArtifactID,
				"excludedSecrets": sortedKeys(st.excludedSecrets),
			})
		}
	}

	if mode == "cli" {
		if err := p.runCLIBinary(ctx, st, req, formatHandoffPrompt(goal, sanitizedHandoff)); err != nil {
			return ProviderRunOutcome{}, err
		}
	} else {
		p.inspectWorkspace(ctx, st)
	}

	promptText := formatHandoffPrompt(goal, sanitizedHandoff)
	if redPrompt != "" {
		promptText += "\n" + redPrompt
	}
	inTok := estimateTokens(promptText)
	outTok := estimateTokens(st.recentSummary + strOrEmpty(st.testOutput))
	rate := p.cfg.CostPer1kTokensUSD
	estCost := float64(inTok+outTok) / 1000.0 * rate
	st.outcome.InputTokens = inTok
	st.outcome.OutputTokens = outTok
	st.outcome.EstimatedCostUSD = float64(int64(estCost*1e6+0.5)) / 1e6

	p.pushEvent(st, "usage_recorded", fmt.Sprintf("Recorded %d tokens", inTok+outTok), map[string]any{
		"inputTokens":      inTok,
		"outputTokens":     outTok,
		"estimatedCostUsd": st.outcome.EstimatedCostUSD,
	})

	if simFail := p.resolveSimulatedFailure(req.AccountID, req.SimulateFailure); simFail != "" {
		errMsg := fmt.Sprintf("Simulated %s on %s (account %s)", simFail, p.cfg.Provider, req.AccountID)
		comp := p.now().UTC().Format(time.RFC3339Nano)
		st.outcome.Status = "failed"
		st.outcome.ErrorCode = &simFail
		st.outcome.Error = &errMsg
		st.outcome.CompletedAt = &comp
		p.pushEvent(st, "run_failed", errMsg, map[string]any{"errorCode": simFail})
		p.saveRunState(st)
		return cloneOutcome(st.outcome), nil
	}

	st.decisions = append(st.decisions, fmt.Sprintf("%s analyzed %q using model %s", p.cfg.DisplayName, truncateRunes(goal, 80), req.Model))
	if !isResume && mode != "cli" {
		st.recentSummary = fmt.Sprintf("%s (%s) executed workspace inspection and prepared changes for: %s", p.cfg.DisplayName, req.Model, goal)
	}
	p.pushEvent(st, "message", st.recentSummary, map[string]any{
		"provider":  p.cfg.Provider,
		"model":     req.Model,
		"decisions": st.decisions,
	})

	if req.AutoComplete {
		comp := p.now().UTC().Format(time.RFC3339Nano)
		st.outcome.Status = "completed"
		st.outcome.CompletedAt = &comp
		p.pushEvent(st, "run_completed", st.recentSummary, map[string]any{
			"nativeSessionId": st.outcome.NativeSessionID,
		})
	}

	p.saveRunState(st)
	return cloneOutcome(st.outcome), nil
}

func (p *LocalCLIProvider) runCLIBinary(ctx context.Context, st *internalRunState, req ProviderRunRequest, prompt string) error {
	installed, binPath := p.DetectBinary()
	if !installed || binPath == "" {
		binName := p.cfg.Provider
		if len(p.cfg.CLIBinaries) > 0 {
			binName = p.cfg.CLIBinaries[0]
		}
		return &ProviderStartError{
			Provider: p.cfg.Provider,
			Code:     "start_failure",
			Message:  fmt.Sprintf("CLI binary %q is not installed", binName),
		}
	}

	args := []string{"-p", prompt}
	if p.cfg.CLIArgsBuilder != nil {
		args = p.cfg.CLIArgsBuilder(prompt, req)
	}

	cmdCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	p.mu.Lock()
	st.cancelFunc = cancel
	p.mu.Unlock()
	defer cancel()

	cmd := exec.CommandContext(cmdCtx, binPath, args...)
	if req.WorkspacePath != nil && *req.WorkspacePath != "" {
		cmd.Dir = *req.WorkspacePath
	}

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if out := strings.TrimSpace(stdout.String()); out != "" {
		st.recentSummary = truncateRunes(out, 1500)
		p.pushEvent(st, "message", out, map[string]any{"stream": "stdout"})
	}
	if errOut := strings.TrimSpace(stderr.String()); errOut != "" {
		p.pushEvent(st, "run_progress", errOut, map[string]any{"stream": "stderr"})
	}
	if err != nil {
		comp := p.now().UTC().Format(time.RFC3339Nano)
		errCode := "unknown"
		errMsg := fmt.Sprintf("%s exited with error: %v", binPath, err)
		st.outcome.Status = "failed"
		st.outcome.ErrorCode = &errCode
		st.outcome.Error = &errMsg
		st.outcome.CompletedAt = &comp
		p.pushEvent(st, "run_failed", errMsg, map[string]any{"errorCode": errCode})
		return nil
	}
	comp := p.now().UTC().Format(time.RFC3339Nano)
	st.outcome.Status = "completed"
	st.outcome.CompletedAt = &comp
	p.pushEvent(st, "run_completed", fmt.Sprintf("%s CLI completed", p.cfg.DisplayName), nil)
	return nil
}

func (p *LocalCLIProvider) inspectWorkspace(ctx context.Context, st *internalRunState) {
	if st.workspacePath == nil || *st.workspacePath == "" {
		out := fmt.Sprintf("Deterministic verification check passed for %s", p.cfg.Provider)
		st.testOutput = &out
		return
	}

	gitInfo := CaptureGitDiff(ctx, *st.workspacePath)
	st.baseCommit = gitInfo.BaseCommit
	st.changedFiles = gitInfo.ChangedFiles
	if gitInfo.Diff != "" {
		d := gitInfo.Diff
		st.diffContent = &d
	}
	st.outcome.ChangedFilesCount = len(gitInfo.ChangedFiles)
	st.outcome.ToolCallCount++

	p.pushEvent(st, "tool_call", fmt.Sprintf("Inspected workspace (%s)", gitInfo.Summary), map[string]any{
		"tool":          "workspace_inspect",
		"workspacePath": *st.workspacePath,
		"isGitRepo":     gitInfo.IsGitRepo,
		"baseCommit":    gitInfo.BaseCommit,
		"changedFiles":  gitInfo.ChangedFiles,
	})
	if gitInfo.Diff != "" || len(gitInfo.ChangedFiles) > 0 {
		p.pushEvent(st, "diff_captured", gitInfo.Summary, map[string]any{
			"baseCommit":   gitInfo.BaseCommit,
			"changedFiles": gitInfo.ChangedFiles,
		})
	}
	testOut := fmt.Sprintf("Workspace check (%s): %s; status=ok", p.cfg.Provider, gitInfo.Summary)
	st.testOutput = &testOut
	p.pushEvent(st, "test_result", testOut, map[string]any{"passed": true, "summary": testOut})
}

// PauseRun marks a running in-memory provider run as paused.
func (p *LocalCLIProvider) PauseRun(_ context.Context, runID string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	st, ok := p.runs[runID]
	if !ok {
		return nil
	}
	if st.outcome.Status == "completed" || st.outcome.Status == "cancelled" || st.outcome.Status == "failed" {
		return nil
	}
	st.outcome.Status = "paused"
	p.pushEventLocked(st, "run_paused", fmt.Sprintf("%s paused run %s", p.cfg.DisplayName, runID), map[string]any{
		"nativeSessionId": st.outcome.NativeSessionID,
	})
	return nil
}

// CancelRun cancels an active provider run and terminates any active CLI process.
func (p *LocalCLIProvider) CancelRun(_ context.Context, runID string) error {
	p.mu.Lock()
	st, ok := p.runs[runID]
	if !ok {
		p.mu.Unlock()
		return nil
	}
	cancel := st.cancelFunc
	st.outcome.Status = "cancelled"
	comp := p.now().UTC().Format(time.RFC3339Nano)
	st.outcome.CompletedAt = &comp
	p.pushEventLocked(st, "run_cancelled", fmt.Sprintf("%s cancelled run %s", p.cfg.DisplayName, runID), nil)
	p.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	return nil
}

// CompleteRun transitions an active run to completed.
func (p *LocalCLIProvider) CompleteRun(_ context.Context, runID string, summary string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	st, ok := p.runs[runID]
	if !ok {
		return nil
	}
	if summary != "" {
		red, labels := p.redactor.RedactString(summary, st.knownSecrets...)
		for _, l := range labels {
			st.excludedSecrets[l] = struct{}{}
		}
		st.recentSummary = red
	}
	st.outcome.Status = "completed"
	comp := p.now().UTC().Format(time.RFC3339Nano)
	st.outcome.CompletedAt = &comp
	p.pushEventLocked(st, "run_completed", st.recentSummary, map[string]any{
		"nativeSessionId": st.outcome.NativeSessionID,
	})
	return nil
}

// SnapshotContext captures a secret-redacted ContextSnapshot for handoff.
func (p *LocalCLIProvider) SnapshotContext(ctx context.Context, runID string) ContextSnapshot {
	p.mu.RLock()
	st, ok := p.runs[runID]
	p.mu.RUnlock()

	nowISO := p.now().UTC().Format(time.RFC3339Nano)
	if !ok {
		return ContextSnapshot{
			RunID:              runID,
			Provider:           p.cfg.Provider,
			AcceptanceCriteria: []string{},
			UserConstraints:    []string{},
			Decisions:          []string{},
			ChangedFiles:       []string{},
			RecentSummary:      fmt.Sprintf("No in-memory provider state for run %s", runID),
			OpenQuestions:      []string{},
			NextActions:        []string{},
			PermissionMode:     "workspace_write",
			RiskFlags:          []string{},
			ExcludedSecrets:    []string{},
			CapturedAt:         nowISO,
		}
	}

	var wsPath *string
	p.mu.RLock()
	wsPath = st.workspacePath
	knownSecrets := append([]string(nil), st.knownSecrets...)
	p.mu.RUnlock()

	var baseCommit *string
	var diffContent *string
	var changedFiles []string
	if wsPath != nil && *wsPath != "" {
		gitInfo := CaptureGitDiff(ctx, *wsPath)
		if gitInfo.IsGitRepo {
			baseCommit = gitInfo.BaseCommit
			changedFiles = gitInfo.ChangedFiles
			if gitInfo.Diff != "" {
				d := gitInfo.Diff
				diffContent = &d
			}
		}
	}

	p.mu.RLock()
	if baseCommit == nil {
		baseCommit = st.baseCommit
	}
	if len(changedFiles) == 0 {
		changedFiles = append([]string(nil), st.changedFiles...)
	}
	if diffContent == nil {
		diffContent = st.diffContent
	}
	natSess := st.outcome.NativeSessionID
	snap := ContextSnapshot{
		RunID:              st.outcome.RunID,
		Provider:           p.cfg.Provider,
		NativeSessionID:    &natSess,
		Goal:               st.goal,
		AcceptanceCriteria: append([]string(nil), st.acceptanceCriteria...),
		UserConstraints:    append([]string(nil), st.userConstraints...),
		Decisions:          append([]string(nil), st.decisions...),
		BaseCommit:         baseCommit,
		DiffContent:        diffContent,
		TestOutput:         st.testOutput,
		ChangedFiles:       changedFiles,
		RecentSummary:      st.recentSummary,
		OpenQuestions:      append([]string(nil), st.openQuestions...),
		NextActions:        append([]string(nil), st.nextActions...),
		PermissionMode:     st.permissionMode,
		RiskFlags:          append([]string(nil), st.riskFlags...),
		ExcludedSecrets:    sortedKeys(st.excludedSecrets),
		CapturedAt:         nowISO,
	}
	p.mu.RUnlock()

	if snap.TestOutput != nil {
		red, _ := p.redactor.RedactString(*snap.TestOutput, knownSecrets...)
		snap.TestOutput = &red
	}
	if snap.DiffContent != nil {
		red, _ := p.redactor.RedactString(*snap.DiffContent, knownSecrets...)
		snap.DiffContent = &red
	}
	return snap
}

func (p *LocalCLIProvider) saveRunState(st *internalRunState) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.runs[st.outcome.RunID] = st
	if st.outcome.NativeSessionID != "" {
		p.sessions[st.outcome.NativeSessionID] = st
	}
}

func (p *LocalCLIProvider) pushEvent(st *internalRunState, evType, msg string, payload map[string]any) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.pushEventLocked(st, evType, msg, payload)
}

func (p *LocalCLIProvider) pushEventLocked(st *internalRunState, evType, msg string, payload map[string]any) {
	redMsg, msgLabels := p.redactor.RedactString(msg, st.knownSecrets...)
	redPayload, payLabels := p.redactor.RedactMap(payload, st.knownSecrets...)
	for _, l := range msgLabels {
		st.excludedSecrets[l] = struct{}{}
	}
	for _, l := range payLabels {
		st.excludedSecrets[l] = struct{}{}
	}
	st.outcome.Events = append(st.outcome.Events, ProviderRunEvent{
		ID:         newID("pevt"),
		Type:       evType,
		Message:    redMsg,
		Payload:    redPayload,
		OccurredAt: p.now().UTC().Format(time.RFC3339Nano),
	})
}

// ProviderRegistry stores all configured LocalCLIProviders keyed by canonical provider ID.
type ProviderRegistry struct {
	mu        sync.RWMutex
	order     []string
	providers map[string]*LocalCLIProvider
}

// NewDefaultProviderRegistry registers all 11 built-in providers:
// claude, codex, cursor, opencode, antigravity, grok, kiro, pi, muse, fx, and local.
func NewDefaultProviderRegistry(lookPath LookPathFunc, now func() time.Time) *ProviderRegistry {
	reg := &ProviderRegistry{
		providers: make(map[string]*LocalCLIProvider),
	}
	configs := []ProviderConfig{
		{
			Provider:             "claude",
			DisplayName:          "Claude Code",
			Models:               []string{"claude-sonnet-4-5", "claude-opus-4-1", "claude-3-7-sonnet"},
			DefaultModel:         "claude-sonnet-4-5",
			Tools:                []string{"read", "write", "shell", "git", "test", "review"},
			CLIBinaries:          []string{"claude"},
			CLIArgsBuilder:       func(prompt string, _ ProviderRunRequest) []string { return []string{"-p", prompt, "--output-format", "text"} },
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.006,
		},
		{
			Provider:             "codex",
			DisplayName:          "OpenAI Codex",
			Models:               []string{"gpt-5.3-codex", "gpt-5-codex", "o3-codex"},
			DefaultModel:         "gpt-5.3-codex",
			Tools:                []string{"read", "write", "shell", "git", "test", "patch"},
			CLIBinaries:          []string{"codex"},
			CLIArgsBuilder:       func(prompt string, _ ProviderRunRequest) []string { return []string{"exec", prompt} },
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.005,
		},
		{
			Provider:             "cursor",
			DisplayName:          "Cursor Agent",
			Models:               []string{"cursor-default", "claude-sonnet-4-5", "gpt-5-codex"},
			DefaultModel:         "cursor-default",
			Tools:                []string{"read", "write", "shell", "git", "test"},
			CLIBinaries:          []string{"cursor", "cursor-agent"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.004,
		},
		{
			Provider:             "opencode",
			DisplayName:          "OpenCode",
			Models:               []string{"opencode-default", "claude-sonnet-4-5", "gpt-5-codex"},
			DefaultModel:         "opencode-default",
			Tools:                []string{"read", "write", "shell", "git", "test"},
			CLIBinaries:          []string{"opencode"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.003,
		},
		{
			Provider:             "antigravity",
			DisplayName:          "Antigravity",
			Models:               []string{"gemini-2.5-pro", "gemini-2.5-flash"},
			DefaultModel:         "gemini-2.5-pro",
			Tools:                []string{"read", "write", "shell", "git", "browser", "test"},
			CLIBinaries:          []string{"agy", "antigravity"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.004,
		},
		{
			Provider:             "grok",
			DisplayName:          "Grok CLI",
			Models:               []string{"grok-3", "grok-3-mini"},
			DefaultModel:         "grok-3",
			Tools:                []string{"read", "write", "shell", "git", "search"},
			CLIBinaries:          []string{"grok"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.004,
		},
		{
			Provider:             "kiro",
			DisplayName:          "Kiro",
			Models:               []string{"kiro-default", "claude-sonnet-4-5"},
			DefaultModel:         "kiro-default",
			Tools:                []string{"read", "write", "shell", "git", "test"},
			CLIBinaries:          []string{"kiro", "kiro-cli"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.004,
		},
		{
			Provider:             "pi",
			DisplayName:          "Pi",
			Models:               []string{"pi-default"},
			DefaultModel:         "pi-default",
			Tools:                []string{"read", "write", "shell", "git"},
			CLIBinaries:          []string{"pi"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.003,
		},
		{
			Provider:             "muse",
			DisplayName:          "Muse",
			Models:               []string{"muse-default"},
			DefaultModel:         "muse-default",
			Tools:                []string{"read", "write", "shell", "git"},
			CLIBinaries:          []string{"muse"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.003,
		},
		{
			Provider:             "fx",
			DisplayName:          "FX",
			Models:               []string{"fx-default"},
			DefaultModel:         "fx-default",
			Tools:                []string{"read", "write", "shell", "git"},
			CLIBinaries:          []string{"fx"},
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0.003,
		},
		{
			Provider:             "local",
			DisplayName:          "Botvis Local Worker",
			Models:               []string{"local-deterministic-v1", "botvis-local-v1"},
			DefaultModel:         "local-deterministic-v1",
			Tools:                []string{"read", "write", "shell", "git", "test", "inspect"},
			CLIBinaries:          nil,
			SupportsNativeResume: true,
			CostPer1kTokensUSD:   0,
		},
	}

	for _, cfg := range configs {
		reg.Register(cfg.Provider, NewLocalCLIProvider(cfg, lookPath, now))
	}
	return reg
}

// Register registers or replaces a provider adapter under canonical provider ID.
func (r *ProviderRegistry) Register(id string, p *LocalCLIProvider) {
	key := NormalizeProviderID(id)
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.providers[key]; !exists {
		r.order = append(r.order, key)
	}
	r.providers[key] = p
}

// Get retrieves a provider adapter by ID or alias.
func (r *ProviderRegistry) Get(id string) (*LocalCLIProvider, bool) {
	key := NormalizeProviderID(id)
	r.mu.RLock()
	defer r.mu.RUnlock()
	p, ok := r.providers[key]
	return p, ok
}

// ListProviders returns ProviderInfo entries for all registered providers in stable order.
func (r *ProviderRegistry) ListProviders(ctx context.Context) []domain.ProviderInfo {
	r.mu.RLock()
	order := append([]string(nil), r.order...)
	adapters := make([]*LocalCLIProvider, 0, len(order))
	for _, k := range order {
		adapters = append(adapters, r.providers[k])
	}
	r.mu.RUnlock()

	out := make([]domain.ProviderInfo, 0, len(adapters))
	for _, a := range adapters {
		out = append(out, a.HealthCheck(ctx))
	}
	return out
}

func cloneOutcome(o ProviderRunOutcome) ProviderRunOutcome {
	out := o
	out.Events = append([]ProviderRunEvent(nil), o.Events...)
	return out
}

func estimateTokens(text string) int {
	n := (len(text) + 3) / 4
	if n < 16 {
		return 16
	}
	return n
}

func formatHandoffPrompt(goal string, hc *domain.HandoffContext) string {
	if hc == nil {
		return goal
	}
	g := hc.Goal
	if g == "" {
		g = goal
	}
	parts := []string{"Goal: " + g}
	if len(hc.AcceptanceCriteria) > 0 {
		parts = append(parts, "Acceptance Criteria:\n- "+strings.Join(hc.AcceptanceCriteria, "\n- "))
	}
	if len(hc.UserConstraints) > 0 {
		parts = append(parts, "User Constraints:\n- "+strings.Join(hc.UserConstraints, "\n- "))
	}
	if len(hc.Decisions) > 0 {
		parts = append(parts, "Decisions:\n- "+strings.Join(hc.Decisions, "\n- "))
	}
	if hc.RecentSummary != "" {
		parts = append(parts, "Recent Summary: "+hc.RecentSummary)
	}
	if hc.DiffArtifactID != nil {
		parts = append(parts, "Diff Artifact: "+*hc.DiffArtifactID)
	}
	if hc.TestArtifactID != nil {
		parts = append(parts, "Test Artifact: "+*hc.TestArtifactID)
	}
	if len(hc.OpenQuestions) > 0 {
		parts = append(parts, "Open Questions:\n- "+strings.Join(hc.OpenQuestions, "\n- "))
	}
	if len(hc.NextActions) > 0 {
		parts = append(parts, "Next Actions:\n- "+strings.Join(hc.NextActions, "\n- "))
	}
	return strings.Join(parts, "\n\n")
}

func strOrEmpty(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}
