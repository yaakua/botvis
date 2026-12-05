package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"testing"
)

func TestDomainErrorsHTTPStatus(t *testing.T) {
	cases := []struct {
		err        error
		wantStatus int
		wantCode   string
	}{
		{NewValidationError("bad input"), http.StatusBadRequest, "VALIDATION_ERROR"},
		{NewNotFoundError("missing"), http.StatusNotFound, "NOT_FOUND"},
		{NewConflictError("dup"), http.StatusConflict, "CONFLICT"},
		{NewForbiddenError("denied"), http.StatusForbidden, "FORBIDDEN"},
		{&PlaintextSecretError{}, http.StatusBadRequest, "PLAINTEXT_SECRET_REJECTED"},
		{&WorktreeLeaseConflictError{ProjectID: "p1", WorktreeID: "w1", ConflictingRunID: "r1"}, http.StatusConflict, "WORKTREE_LEASE_CONFLICT"},
		{&WorktreeWriteBlockedError{ProjectID: "p1", WorktreeID: "w1", RunID: "r1"}, http.StatusConflict, "WORKTREE_WRITE_BLOCKED"},
		{&AccountUnavailableError{AccountID: "a1"}, http.StatusConflict, "ACCOUNT_UNAVAILABLE"},
		{&AccountUnavailableError{AccountID: "a1", NotFound: true}, http.StatusNotFound, "NOT_FOUND"},
		{&AccountConcurrencyError{AccountID: "a1", ActiveCount: 2, MaxConcurrentRuns: 2}, http.StatusConflict, "ACCOUNT_CONCURRENCY_LIMIT"},
		{&BudgetExceededError{Violations: []string{"monthly cap"}}, http.StatusConflict, "BUDGET_EXCEEDED"},
		{&HandoffFailedError{Message: "rollback"}, http.StatusConflict, "HANDOFF_FAILED"},
		{errors.New("unexpected"), http.StatusInternalServerError, "INTERNAL_ERROR"},
	}

	for _, tc := range cases {
		wrapped := fmt.Errorf("wrapped: %w", tc.err)
		if got := HTTPStatusOf(wrapped); got != tc.wantStatus {
			t.Fatalf("%T: HTTPStatusOf=%d, want %d", tc.err, got, tc.wantStatus)
		}
		if got := ErrorCodeOf(wrapped); got != tc.wantCode {
			t.Fatalf("%T: ErrorCodeOf=%q, want %q", tc.err, got, tc.wantCode)
		}
	}
}

func TestHandoffContext19FieldsJSON(t *testing.T) {
	wt := "wt-1"
	commit := "abc123"
	diffArt := "art-diff"
	testArt := "art-test"

	hc := HandoffContext{
		SchemaVersion:      1,
		ConversationID:     "conv-1",
		TaskID:             "task-1",
		SourceRunID:        "run-1",
		Goal:               "Implement store",
		AcceptanceCriteria: []string{"tests pass"},
		UserConstraints:    []string{"no plaintext secrets"},
		Decisions:          []string{"use WAL"},
		ProjectID:          "proj-1",
		WorktreeID:         &wt,
		BaseCommit:         &commit,
		DiffArtifactID:     &diffArt,
		TestArtifactID:     &testArt,
		RecentSummary:      "Store scaffolded",
		OpenQuestions:      []string{},
		NextActions:        []string{"run go test"},
		PermissionMode:     "workspace_write",
		RiskFlags:          []string{},
		ExcludedSecrets:    []string{"credentials"},
	}

	raw, err := json.Marshal(hc)
	if err != nil {
		t.Fatalf("marshal HandoffContext: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("unmarshal map: %v", err)
	}
	if len(m) != 19 {
		t.Fatalf("expected 19 JSON fields in HandoffContext, got %d: %v", len(m), m)
	}
}
