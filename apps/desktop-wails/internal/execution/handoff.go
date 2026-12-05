package execution

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

const handoffContextSchemaVersion = 1

// HandoffRequestOptions carries optional internal execution/test flags for HandoffService.
type HandoffRequestOptions struct {
	Trigger               string
	WorkspacePath         *string
	AcceptanceCriteria    []string
	UserConstraints       []string
	Decisions             []string
	OpenQuestions         []string
	RiskFlags             []string
	KnownSecrets          []string
	ExecutionMode         string
	AutoCompleteTarget    bool
	TargetSimulateFailure string
	ExcludeAccountIDs     []string
}

// HandoffService implements checkpoint write-blocking, 19-field secret-redacted HandoffContext,
// atomic worktree lease transfer, native resume vs cross-provider bundle launch, and full rollback.
type HandoffService struct {
	st        *store.Store
	accounts  *AccountBroker
	worktrees *WorktreeLeaseManager
	providers *ProviderRegistry
	keychain  *KeychainStore
	redactor  *SecretRedactor
	now       func() time.Time
}

// NewHandoffService constructs a HandoffService.
func NewHandoffService(
	st *store.Store,
	accounts *AccountBroker,
	worktrees *WorktreeLeaseManager,
	providers *ProviderRegistry,
	keychain *KeychainStore,
	now func() time.Time,
) *HandoffService {
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	return &HandoffService{
		st:        st,
		accounts:  accounts,
		worktrees: worktrees,
		providers: providers,
		keychain:  keychain,
		redactor:  NewSecretRedactor(),
		now:       now,
	}
}

// ExecuteHandoff performs an idempotent checkpoint-and-handoff from sourceRunID to a target provider/account,
// rolling back source run state and worktree lease if launching the target run fails.
func (h *HandoffService) ExecuteHandoff(
	ctx context.Context,
	taskID string,
	input domain.CreateHandoffInput,
	opts HandoffRequestOptions,
) (domain.HandoffResult, error) {
	reqID := strings.TrimSpace(input.HandoffRequestID)
	if reqID == "" {
		reqID = newID("hreq")
	}

	// Idempotent replay check.
	if existing, err := h.getHandoffByRequestID(ctx, reqID); err != nil {
		return domain.HandoffResult{}, err
	} else if existing != nil {
		srcRun, _ := getRunDB(ctx, h.st.DB(), existing.SourceRunID)
		var tgtRun *domain.Run
		if existing.TargetRunID != nil {
			tgtRun, _ = getRunDB(ctx, h.st.DB(), *existing.TargetRunID)
		}
		var srcOut domain.Run
		if srcRun != nil {
			srcOut = *srcRun
		} else {
			srcOut = domain.Run{
				ID:         existing.SourceRunID,
				TaskID:     existing.TaskID,
				Provider:   existing.SourceProvider,
				AccountID:  existing.SourceAccountID,
				WorktreeID: existing.Context.WorktreeID,
				Status:     "handoff",
			}
		}
		return domain.HandoffResult{
			Handoff:       *existing,
			SourceRun:     srcOut,
			TargetRun:     tgtRun,
			IdempotentHit: true,
		}, nil
	}

	if input.SourceRunID == nil || strings.TrimSpace(*input.SourceRunID) == "" {
		return domain.HandoffResult{}, domain.NewValidationError("sourceRunId is required for handoff")
	}
	sourceRun, err := getRunDB(ctx, h.st.DB(), *input.SourceRunID)
	if err != nil {
		return domain.HandoffResult{}, err
	}
	if sourceRun == nil {
		return domain.HandoffResult{}, domain.NewNotFoundError("source run %q not found", *input.SourceRunID)
	}
	if sourceRun.TaskID != taskID {
		return domain.HandoffResult{}, domain.NewValidationError("source run %q does not belong to task %q", sourceRun.ID, taskID)
	}
	if sourceRun.Status == "completed" || sourceRun.Status == "cancelled" {
		return domain.HandoffResult{}, domain.NewConflictError("cannot handoff source run %q because it is already %s", sourceRun.ID, sourceRun.Status)
	}

	previousSourceStatus := sourceRun.Status
	convID := "conv_" + sourceRun.TaskID
	if sourceRun.ConversationID != nil && *sourceRun.ConversationID != "" {
		convID = *sourceRun.ConversationID
	}
	projectID := "default"
	if sourceRun.ProjectID != nil && *sourceRun.ProjectID != "" {
		projectID = *sourceRun.ProjectID
	}
	worktreeID := "default"
	if sourceRun.WorktreeID != nil && *sourceRun.WorktreeID != "" {
		worktreeID = *sourceRun.WorktreeID
	}
	trigger := opts.Trigger
	if trigger == "" {
		trigger = "manual"
	}

	knownSecrets := h.collectKnownSecrets(ctx, opts.KnownSecrets, sourceRun.AccountID)

	// Acquire or verify exclusive worktree lease for sourceRun.
	sourceWTLease, err := h.worktrees.GetActiveLease(ctx, projectID, worktreeID)
	if err != nil {
		return domain.HandoffResult{}, err
	}
	if sourceWTLease == nil {
		acquired, acqErr := h.worktrees.AcquireLease(ctx, AcquireWorktreeLeaseInput{
			ProjectID:    projectID,
			WorktreeID:   worktreeID,
			WorktreePath: opts.WorkspacePath,
			RunID:        sourceRun.ID,
			TaskID:       sourceRun.TaskID,
			Mode:         "write",
		})
		if acqErr != nil {
			return domain.HandoffResult{}, acqErr
		}
		sourceWTLease = &acquired
	} else if sourceWTLease.RunID != sourceRun.ID {
		return domain.HandoffResult{}, &domain.WorktreeLeaseConflictError{
			ProjectID:        projectID,
			WorktreeID:       worktreeID,
			ConflictingRunID: sourceWTLease.RunID,
			ConflictingLease: sourceWTLease.ID,
		}
	}

	// Step 1: Transition source run to checkpointing and immediately block writes.
	checkpointRun := *sourceRun
	checkpointRun.Status = "checkpointing"
	checkpointRun.UpdatedAt = h.now().UTC().Format(time.RFC3339Nano)
	if err := saveRunAndPublish(ctx, h.st, checkpointRun, h.now()); err != nil {
		return domain.HandoffResult{}, err
	}
	if _, err := h.worktrees.BlockWrites(ctx, projectID, worktreeID, sourceRun.ID); err != nil {
		return domain.HandoffResult{}, err
	}

	handoffID := newID("hoff")
	_, _ = appendRunEventDB(ctx, h.st, h.redactor, knownSecrets, domain.RunEvent{
		RunID:          sourceRun.ID,
		TaskID:         sourceRun.TaskID,
		ConversationID: &convID,
		HandoffID:      &handoffID,
		Type:           "checkpoint_started",
		Provider:       sourceRun.Provider,
		AccountID:      sourceRun.AccountID,
		Message:        fmt.Sprintf("Run %s entered checkpointing (writes blocked on %s/%s)", sourceRun.ID, projectID, worktreeID),
		Payload:        map[string]any{"projectId": projectID, "worktreeId": worktreeID, "trigger": trigger},
	}, h.now())

	sourceAdapter, _ := h.providers.Get(sourceRun.Provider)
	if sourceAdapter != nil {
		_ = sourceAdapter.PauseRun(ctx, sourceRun.ID)
	}

	var snapshot ContextSnapshot
	if sourceAdapter != nil {
		snapshot = sourceAdapter.SnapshotContext(ctx, sourceRun.ID)
	} else {
		snapshot = ContextSnapshot{
			RunID:          sourceRun.ID,
			Provider:       sourceRun.Provider,
			PermissionMode: "workspace_write",
		}
	}

	effectiveWorkspace := opts.WorkspacePath
	if (effectiveWorkspace == nil || *effectiveWorkspace == "") && sourceWTLease.WorktreePath != nil {
		effectiveWorkspace = sourceWTLease.WorktreePath
	}
	var gitSnap GitDiffSnapshot
	if effectiveWorkspace != nil && *effectiveWorkspace != "" {
		gitSnap = CaptureGitDiff(ctx, *effectiveWorkspace)
	}

	rawDiff := strOrEmpty(snapshot.DiffContent)
	if rawDiff == "" {
		rawDiff = gitSnap.Diff
	}
	changedFiles := snapshot.ChangedFiles
	if len(changedFiles) == 0 {
		changedFiles = gitSnap.ChangedFiles
	}

	collectedExcluded := map[string]struct{}{}
	for _, s := range snapshot.ExcludedSecrets {
		collectedExcluded[s] = struct{}{}
	}

	diffArtifactID, diffExcl, diffErr := h.worktrees.SaveDiffArtifact(
		ctx, sourceRun.TaskID, sourceRun.ID, gitSnap.Summary, rawDiff, changedFiles, knownSecrets,
	)
	if diffErr == nil {
		for _, s := range diffExcl {
			collectedExcluded[s] = struct{}{}
		}
	}

	var testArtifactID *string
	if snapshot.TestOutput != nil && *snapshot.TestOutput != "" {
		redTest, testExcl := h.redactor.RedactString(*snapshot.TestOutput, knownSecrets...)
		for _, s := range testExcl {
			collectedExcluded[s] = struct{}{}
		}
		tID := newID("art_test")
		if h.st.Artifacts() != nil {
			if rec, putErr := h.st.Artifacts().Put(ctx, store.PutArtifactInput{
				ID:      tID,
				Kind:    "test_output",
				Content: []byte(redTest),
				Metadata: map[string]any{
					"taskId": sourceRun.TaskID,
					"runId":  sourceRun.ID,
				},
			}); putErr == nil {
				tID = rec.ID
			}
		}
		_, _ = h.st.DB().ExecContext(
			ctx,
			`INSERT INTO execution_artifacts (id, task_id, run_id, kind, summary, content, created_at)
			 VALUES (?, ?, ?, 'test', ?, ?, ?)`,
			tID, sourceRun.TaskID, sourceRun.ID, truncateRunes(redTest, 200), redTest, h.now().UTC().Format(time.RFC3339Nano),
		)
		testArtifactID = &tID
	}

	goal := strings.TrimSpace(input.Goal)
	if goal == "" {
		goal = snapshot.Goal
	}
	if goal == "" {
		goal = fmt.Sprintf("Continue task %s", sourceRun.TaskID)
	}
	permMode := strings.TrimSpace(input.PermissionMode)
	if permMode == "" {
		permMode = snapshot.PermissionMode
	}
	if permMode == "" {
		permMode = "workspace_write"
	}
	recentSummary := snapshot.RecentSummary
	if recentSummary == "" {
		recentSummary = fmt.Sprintf("Checkpointed %s run %s for handoff", sourceRun.Provider, sourceRun.ID)
	}
	baseCommit := snapshot.BaseCommit
	if baseCommit == nil {
		baseCommit = gitSnap.BaseCommit
	}
	wtPtr := worktreeID

	rawContext := domain.HandoffContext{
		SchemaVersion:      handoffContextSchemaVersion,
		ConversationID:     convID,
		TaskID:             sourceRun.TaskID,
		SourceRunID:        sourceRun.ID,
		Goal:               goal,
		AcceptanceCriteria: mergeUniqueStrings(snapshot.AcceptanceCriteria, opts.AcceptanceCriteria),
		UserConstraints:    mergeUniqueStrings(snapshot.UserConstraints, opts.UserConstraints),
		Decisions:          mergeUniqueStrings(snapshot.Decisions, opts.Decisions),
		ProjectID:          projectID,
		WorktreeID:         &wtPtr,
		BaseCommit:         baseCommit,
		DiffArtifactID:     diffArtifactID,
		TestArtifactID:     testArtifactID,
		RecentSummary:      recentSummary,
		OpenQuestions:      mergeUniqueStrings(snapshot.OpenQuestions, opts.OpenQuestions),
		NextActions:        mergeUniqueStrings(snapshot.NextActions, input.NextActions),
		PermissionMode:     permMode,
		RiskFlags:          mergeUniqueStrings(snapshot.RiskFlags, opts.RiskFlags),
		ExcludedSecrets:    sortedKeys(collectedExcluded),
	}

	sanitizedContext, _ := h.redactor.RedactHandoffContext(rawContext, knownSecrets...)

	// Persist redacted HandoffContext bundle artifact.
	var contextArtifactID *string
	if ctxJSON, mErr := json.MarshalIndent(sanitizedContext, "", "  "); mErr == nil && h.st.Artifacts() != nil {
		if rec, putErr := h.st.Artifacts().Put(ctx, store.PutArtifactInput{
			ID:      newID("art_hctx"),
			Kind:    "handoff_context",
			Content: ctxJSON,
			Metadata: map[string]any{
				"taskId":    sourceRun.TaskID,
				"handoffId": handoffID,
			},
		}); putErr == nil {
			cid := rec.ID
			contextArtifactID = &cid
		}
	}

	_, _ = appendRunEventDB(ctx, h.st, h.redactor, knownSecrets, domain.RunEvent{
		RunID:          sourceRun.ID,
		TaskID:         sourceRun.TaskID,
		ConversationID: &convID,
		HandoffID:      &handoffID,
		Type:           "checkpoint_completed",
		Provider:       sourceRun.Provider,
		AccountID:      sourceRun.AccountID,
		Message:        fmt.Sprintf("Checkpoint captured (diffArtifactId=%s, testArtifactId=%s)", strOrNone(diffArtifactID), strOrNone(testArtifactID)),
		Payload: map[string]any{
			"baseCommit":      sanitizedContext.BaseCommit,
			"diffArtifactId":  diffArtifactID,
			"testArtifactId":  testArtifactID,
			"excludedSecrets": sanitizedContext.ExcludedSecrets,
		},
	}, h.now())

	desiredProvider := NormalizeProviderID(input.TargetProvider)
	if desiredProvider == "" {
		desiredProvider = sourceRun.Provider
	}
	mode := "cross_provider_bundle"
	if desiredProvider == sourceRun.Provider && sourceRun.NativeSessionID != nil && *sourceRun.NativeSessionID != "" {
		if ta, ok := h.providers.Get(desiredProvider); ok && ta.Capabilities().SupportsNativeResume {
			mode = "native_resume"
		}
	}

	var reasonPtr *string
	if strings.TrimSpace(input.Reason) != "" {
		r := strings.TrimSpace(input.Reason)
		reasonPtr = &r
	}
	nowISO := h.now().UTC().Format(time.RFC3339Nano)
	rec := domain.HandoffRecord{
		ID:                handoffID,
		HandoffRequestID:  &reqID,
		TaskID:            sourceRun.TaskID,
		ConversationID:    &convID,
		SourceRunID:       sourceRun.ID,
		TargetRunID:       nil,
		SourceProvider:    sourceRun.Provider,
		TargetProvider:    desiredProvider,
		SourceAccountID:   sourceRun.AccountID,
		TargetAccountID:   nil,
		TargetModel:       input.TargetModel,
		Mode:              mode,
		Trigger:           trigger,
		Status:            "handoff_pending",
		Reason:            reasonPtr,
		ContextArtifactID: contextArtifactID,
		Context:           sanitizedContext,
		Error:             nil,
		CreatedAt:         nowISO,
		UpdatedAt:         nowISO,
		CompletedAt:       nil,
	}
	if err := saveHandoffAndPublish(ctx, h.st, rec, h.now()); err != nil {
		return domain.HandoffResult{}, err
	}

	_, _ = appendRunEventDB(ctx, h.st, h.redactor, knownSecrets, domain.RunEvent{
		RunID:          sourceRun.ID,
		TaskID:         sourceRun.TaskID,
		ConversationID: &convID,
		HandoffID:      &handoffID,
		Type:           "handoff_requested",
		Provider:       sourceRun.Provider,
		AccountID:      sourceRun.AccountID,
		Message:        fmt.Sprintf("Handoff requested from %s to %s (%s, trigger=%s)", sourceRun.Provider, desiredProvider, mode, trigger),
		Payload: map[string]any{
			"handoffId":        handoffID,
			"handoffRequestId": reqID,
			"sourceProvider":   sourceRun.Provider,
			"targetProvider":   desiredProvider,
			"mode":             mode,
			"trigger":          trigger,
		},
	}, h.now())

	rollback := func(reason string, cause error, targetRunID string, wtTransferred bool, targetRunRec *domain.Run) (domain.HandoffResult, error) {
		safeReason, _ := h.redactor.RedactString(reason, knownSecrets...)

		if targetRunID != "" {
			_, _ = h.accounts.ReleaseLeasesForRun(ctx, targetRunID)
			if wtTransferred {
				_, _ = h.worktrees.ReleaseLeasesForRun(ctx, targetRunID)
			}
		}

		if wtTransferred {
			_, _ = h.worktrees.RestoreLease(ctx, projectID, worktreeID, sourceRun.ID, sourceRun.TaskID, effectiveWorkspace)
		} else {
			_, _ = h.worktrees.UnblockWrites(ctx, projectID, worktreeID, sourceRun.ID)
		}

		var finalTarget *domain.Run
		if targetRunRec != nil {
			comp := h.now().UTC().Format(time.RFC3339Nano)
			failedTarget := *targetRunRec
			failedTarget.Status = "failed"
			failedTarget.Error = &safeReason
			failedTarget.CompletedAt = &comp
			failedTarget.UpdatedAt = comp
			_ = saveRunAndPublish(ctx, h.st, failedTarget, h.now())
			finalTarget = &failedTarget
		}

		restoredSource := *sourceRun
		restoredSource.Status = previousSourceStatus
		restoredSource.UpdatedAt = h.now().UTC().Format(time.RFC3339Nano)
		_ = saveRunAndPublish(ctx, h.st, restoredSource, h.now())

		comp := h.now().UTC().Format(time.RFC3339Nano)
		rec.Status = "failed"
		rec.Error = &safeReason
		rec.UpdatedAt = comp
		rec.CompletedAt = &comp
		_ = saveHandoffAndPublish(ctx, h.st, rec, h.now())

		_, _ = appendRunEventDB(ctx, h.st, h.redactor, knownSecrets, domain.RunEvent{
			RunID:          sourceRun.ID,
			TaskID:         sourceRun.TaskID,
			ConversationID: &convID,
			HandoffID:      &handoffID,
			Type:           "handoff_failed",
			Provider:       sourceRun.Provider,
			AccountID:      sourceRun.AccountID,
			Message:        fmt.Sprintf("Handoff failed and rolled back to run %s (%s): %s", sourceRun.ID, previousSourceStatus, safeReason),
			Payload: map[string]any{
				"handoffId":           handoffID,
				"restoredSourceRunId": sourceRun.ID,
				"restoredStatus":      previousSourceStatus,
				"failedTargetRunId":   nullIfEmpty(targetRunID),
				"error":               safeReason,
			},
		}, h.now())

		// Flag task as needs_user so user can review the failed handoff.
		_ = updateTaskStatusDB(ctx, h.st, sourceRun.TaskID, "needs_user", true, safeReason, h.now())

		return domain.HandoffResult{}, &domain.HandoffFailedError{
			Handoff:    &rec,
			SourceRun:  &restoredSource,
			TargetRun:  finalTarget,
			RolledBack: true,
			Message:    safeReason,
			Cause:      cause,
		}
	}

	// Step 2: Reserve target account.
	targetRunID := newID("run")
	rec.Status = "reserving_account"
	rec.UpdatedAt = h.now().UTC().Format(time.RFC3339Nano)
	_ = saveHandoffAndPublish(ctx, h.st, rec, h.now())

	excludeIDs := append([]string(nil), opts.ExcludeAccountIDs...)
	if (input.TargetAccountID == nil || *input.TargetAccountID == "") &&
		(trigger == "quota_exhausted" || trigger == "auth_expired" || trigger == "run_failed") {
		excludeIDs = append(excludeIDs, sourceRun.AccountID)
	}

	selCriteria := AccountSelectionCriteria{
		RunID:              targetRunID,
		Provider:           NormalizeProviderID(input.TargetProvider),
		PreferredAccountID: strOrEmpty(input.TargetAccountID),
		ExcludeAccountIDs:  excludeIDs,
		Model:              strOrEmpty(input.TargetModel),
		ProjectID:          projectID,
	}

	var sel AccountSelectionResult
	var selErr error
	if input.TargetProvider == "" && (trigger == "quota_exhausted" || trigger == "auth_expired") {
		sel, selErr = h.accounts.SelectFailoverCandidate(ctx, sourceRun.AccountID, sourceRun.Provider, selCriteria)
	} else {
		sel, selErr = h.accounts.SelectAndReserveAccount(ctx, selCriteria)
	}
	if selErr != nil {
		return rollback("Failed to reserve target account: "+selErr.Error(), selErr, "", false, nil)
	}

	targetAdapter, ok := h.providers.Get(sel.Provider)
	if !ok {
		return rollback(fmt.Sprintf("Target provider adapter %q is not registered", sel.Provider), nil, targetRunID, false, nil)
	}

	mode = "cross_provider_bundle"
	if sel.Provider == sourceRun.Provider && targetAdapter.Capabilities().SupportsNativeResume &&
		sourceRun.NativeSessionID != nil && *sourceRun.NativeSessionID != "" {
		mode = "native_resume"
	}

	tgtAcctID := sel.Account.ID
	tgtModel := sel.Model
	rec.TargetProvider = sel.Provider
	rec.TargetAccountID = &tgtAcctID
	rec.TargetModel = &tgtModel
	rec.Mode = mode
	rec.Status = "starting_target"
	rec.UpdatedAt = h.now().UTC().Format(time.RFC3339Nano)
	_ = saveHandoffAndPublish(ctx, h.st, rec, h.now())

	// Step 3: Atomically transfer WorktreeLease to targetRunID.
	if _, _, trErr := h.worktrees.TransferLease(ctx, projectID, worktreeID, sourceRun.ID, targetRunID, sourceRun.TaskID); trErr != nil {
		return rollback("Failed to transfer worktree lease: "+trErr.Error(), trErr, targetRunID, false, nil)
	}

	var tgtNatSess *string
	if mode == "native_resume" && sourceRun.NativeSessionID != nil {
		ns := *sourceRun.NativeSessionID
		tgtNatSess = &ns
	}
	wtIDCopy := worktreeID
	projIDCopy := projectID
	srcRunIDCopy := sourceRun.ID
	targetNow := h.now().UTC().Format(time.RFC3339Nano)
	targetRun := domain.Run{
		ID:              targetRunID,
		TaskID:          sourceRun.TaskID,
		ConversationID:  &convID,
		Provider:        sel.Provider,
		AccountID:       sel.Account.ID,
		Model:           sel.Model,
		NativeSessionID: tgtNatSess,
		WorktreeID:      &wtIDCopy,
		Status:          "queued",
		ContinuesRunID:  &srcRunIDCopy,
		ProjectID:       &projIDCopy,
		CreatedAt:       targetNow,
		UpdatedAt:       targetNow,
	}
	if err := saveRunAndPublish(ctx, h.st, targetRun, h.now()); err != nil {
		return rollback("Failed to persist target run: "+err.Error(), err, targetRunID, true, nil)
	}

	// Step 4: Start or natively resume target run on targetAdapter.
	hcCopy := sanitizedContext
	provReq := ProviderRunRequest{
		RunID:              targetRunID,
		TaskID:             sourceRun.TaskID,
		ConversationID:     &convID,
		ProjectID:          &projIDCopy,
		AccountID:          sel.Account.ID,
		Model:              sel.Model,
		NativeSessionID:    tgtNatSess,
		Goal:               sanitizedContext.Goal,
		AcceptanceCriteria: sanitizedContext.AcceptanceCriteria,
		UserConstraints:    sanitizedContext.UserConstraints,
		PermissionMode:     sanitizedContext.PermissionMode,
		WorkspacePath:      effectiveWorkspace,
		WorktreeID:         &wtIDCopy,
		HandoffContext:     &hcCopy,
		ExecutionMode:      opts.ExecutionMode,
		AutoComplete:       opts.AutoCompleteTarget,
		SimulateFailure:    opts.TargetSimulateFailure,
		KnownSecrets:       knownSecrets,
	}

	var provOutcome ProviderRunOutcome
	var launchErr error
	if mode == "native_resume" && tgtNatSess != nil {
		provOutcome, launchErr = targetAdapter.ResumeRun(ctx, provReq)
	} else {
		provOutcome, launchErr = targetAdapter.StartRun(ctx, provReq)
	}
	if launchErr != nil {
		return rollback("Target run failed to start: "+launchErr.Error(), launchErr, targetRunID, true, &targetRun)
	}
	if provOutcome.Status == "failed" {
		msg := strOrEmpty(provOutcome.Error)
		if msg == "" {
			msg = fmt.Sprintf("Target run failed (%s)", strOrEmpty(provOutcome.ErrorCode))
		}
		return rollback("Target run failed to start: "+msg, nil, targetRunID, true, &targetRun)
	}

	// Step 5: Finalize handoff.
	_, _ = h.accounts.ReleaseLeasesForRun(ctx, sourceRun.ID)

	completedAt := h.now().UTC().Format(time.RFC3339Nano)
	finalSource := *sourceRun
	finalSource.Status = "handoff"
	finalSource.CompletedAt = &completedAt
	finalSource.UpdatedAt = completedAt
	if err := saveRunAndPublish(ctx, h.st, finalSource, h.now()); err != nil {
		return domain.HandoffResult{}, err
	}

	targetRun.NativeSessionID = &provOutcome.NativeSessionID
	targetRun.Status = provOutcome.Status
	stAt := provOutcome.StartedAt
	targetRun.StartedAt = &stAt
	targetRun.CompletedAt = provOutcome.CompletedAt
	if provOutcome.EstimatedCostUSD > 0 {
		c := provOutcome.EstimatedCostUSD
		targetRun.EstimatedCost = &c
	}
	targetRun.ToolCallCount = provOutcome.ToolCallCount
	targetRun.ChangedFilesCount = provOutcome.ChangedFilesCount
	targetRun.UpdatedAt = completedAt
	if err := saveRunAndPublish(ctx, h.st, targetRun, h.now()); err != nil {
		return domain.HandoffResult{}, err
	}

	for _, pe := range provOutcome.Events {
		_, _ = appendRunEventDB(ctx, h.st, h.redactor, knownSecrets, domain.RunEvent{
			RunID:          targetRun.ID,
			TaskID:         targetRun.TaskID,
			ConversationID: targetRun.ConversationID,
			HandoffID:      &handoffID,
			Type:           pe.Type,
			Provider:       targetRun.Provider,
			AccountID:      targetRun.AccountID,
			Message:        pe.Message,
			Payload:        pe.Payload,
		}, h.now())
	}

	tgtRunIDCopy := targetRun.ID
	rec.TargetRunID = &tgtRunIDCopy
	rec.Status = "completed"
	rec.UpdatedAt = completedAt
	rec.CompletedAt = &completedAt
	if err := saveHandoffAndPublish(ctx, h.st, rec, h.now()); err != nil {
		return domain.HandoffResult{}, err
	}

	_, _ = appendRunEventDB(ctx, h.st, h.redactor, knownSecrets, domain.RunEvent{
		RunID:          targetRun.ID,
		TaskID:         sourceRun.TaskID,
		ConversationID: &convID,
		HandoffID:      &handoffID,
		Type:           "handoff_completed",
		Provider:       targetRun.Provider,
		AccountID:      targetRun.AccountID,
		Message:        fmt.Sprintf("Handoff completed (%s -> %s via %s); Run %s is %s", sourceRun.Provider, targetRun.Provider, mode, targetRun.ID, targetRun.Status),
		Payload: map[string]any{
			"handoffId":        handoffID,
			"handoffRequestId": reqID,
			"sourceRunId":      sourceRun.ID,
			"targetRunId":      targetRun.ID,
			"sourceProvider":   sourceRun.Provider,
			"targetProvider":   targetRun.Provider,
			"mode":             mode,
			"diffArtifactId":   sanitizedContext.DiffArtifactID,
			"testArtifactId":   sanitizedContext.TestArtifactID,
			"excludedSecrets":  sanitizedContext.ExcludedSecrets,
		},
	}, h.now())

	if provOutcome.InputTokens > 0 || provOutcome.OutputTokens > 0 {
		_, _ = h.accounts.RecordUsage(
			ctx, targetRun.AccountID, targetRun.Provider, targetRun.Model, targetRun.ID,
			provOutcome.InputTokens, provOutcome.OutputTokens, provOutcome.EstimatedCostUSD,
			"", "", projectID,
		)
	}

	if targetRun.Status == "completed" {
		_, _ = h.accounts.ReleaseLeasesForRun(ctx, targetRun.ID)
		_, _ = h.worktrees.ReleaseLeasesForRun(ctx, targetRun.ID)
	}

	insertAuditRecordDB(ctx, h.st, h.now(), "run.handoff", "user", sourceRun.TaskID, &targetRun.ID, &handoffID, &projIDCopy, &wtIDCopy, &targetRun.Provider, &targetRun.AccountID, &targetRun.Model, "ok", nil)

	return domain.HandoffResult{
		Handoff:       rec,
		SourceRun:     finalSource,
		TargetRun:     &targetRun,
		IdempotentHit: false,
	}, nil
}

func (h *HandoffService) collectKnownSecrets(ctx context.Context, explicit []string, sourceAccountID string) []string {
	set := map[string]struct{}{}
	for _, s := range explicit {
		if len(s) >= 4 {
			set[s] = struct{}{}
		}
	}
	if h.keychain != nil {
		for _, s := range h.keychain.KnownMockSecrets() {
			if len(s) >= 4 {
				set[s] = struct{}{}
			}
		}
		if acct, err := h.accounts.GetAccount(ctx, sourceAccountID); err == nil && acct != nil {
			if sec, ok, _ := h.keychain.GetSecret(ctx, acct.CredentialRef); ok && len(sec) >= 4 {
				set[sec] = struct{}{}
			}
		}
	}
	return sortedKeys(set)
}

func (h *HandoffService) getHandoffByRequestID(ctx context.Context, reqID string) (*domain.HandoffRecord, error) {
	row := h.st.DB().QueryRowContext(
		ctx,
		`SELECT id, handoff_request_id, task_id, conversation_id, source_run_id, target_run_id,
			source_provider, target_provider, source_account_id, target_account_id, target_model,
			mode, trigger, status, reason, context_artifact_id, context, context_json, error,
			created_at, updated_at, completed_at
		 FROM handoffs WHERE handoff_request_id = ?`,
		reqID,
	)
	rec, err := scanHandoffRecord(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

// ListTaskHandoffs returns all handoffs for taskID ordered chronologically.
func (h *HandoffService) ListTaskHandoffs(ctx context.Context, taskID string) ([]domain.HandoffRecord, error) {
	rows, err := h.st.DB().QueryContext(
		ctx,
		`SELECT id, handoff_request_id, task_id, conversation_id, source_run_id, target_run_id,
			source_provider, target_provider, source_account_id, target_account_id, target_model,
			mode, trigger, status, reason, context_artifact_id, context, context_json, error,
			created_at, updated_at, completed_at
		 FROM handoffs WHERE task_id = ? ORDER BY created_at ASC`,
		taskID,
	)
	if err != nil {
		return nil, fmt.Errorf("list handoffs: %w", err)
	}
	defer rows.Close()
	out := []domain.HandoffRecord{}
	for rows.Next() {
		rec, err := scanHandoffRecord(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func mergeUniqueStrings(a, b []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, s := range a {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	for _, s := range b {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

func strOrNone(p *string) string {
	if p == nil || *p == "" {
		return "none"
	}
	return *p
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func scanHandoffRecord(row rowScanner) (domain.HandoffRecord, error) {
	var h domain.HandoffRecord
	var reqID, convID, targetRun, targetAcct, targetModel, reason, ctxArt, ctxRaw, ctxJSONRaw, errStr, updatedAt, completedAt sql.NullString
	if err := row.Scan(
		&h.ID, &reqID, &h.TaskID, &convID, &h.SourceRunID, &targetRun,
		&h.SourceProvider, &h.TargetProvider, &h.SourceAccountID, &targetAcct, &targetModel,
		&h.Mode, &h.Trigger, &h.Status, &reason, &ctxArt, &ctxRaw, &ctxJSONRaw, &errStr,
		&h.CreatedAt, &updatedAt, &completedAt,
	); err != nil {
		return domain.HandoffRecord{}, err
	}
	h.HandoffRequestID = scanNullStr(reqID)
	h.ConversationID = scanNullStr(convID)
	h.TargetRunID = scanNullStr(targetRun)
	h.TargetAccountID = scanNullStr(targetAcct)
	h.TargetModel = scanNullStr(targetModel)
	h.Reason = scanNullStr(reason)
	h.ContextArtifactID = scanNullStr(ctxArt)
	h.Error = scanNullStr(errStr)
	if updatedAt.Valid {
		h.UpdatedAt = updatedAt.String
	}
	h.CompletedAt = scanNullStr(completedAt)
	rawCtx := ctxRaw.String
	if rawCtx == "" || rawCtx == "{}" {
		rawCtx = ctxJSONRaw.String
	}
	if rawCtx != "" {
		_ = json.Unmarshal([]byte(rawCtx), &h.Context)
	}
	return h, nil
}
