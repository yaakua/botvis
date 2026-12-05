package domain

import (
	"errors"
	"fmt"
	"net/http"
)

// HTTPError is implemented by domain errors that map to a deterministic HTTP status and error code.
type HTTPError interface {
	error
	HTTPStatus() int
	ErrorCode() string
}

// ValidationError indicates invalid caller input or disallowed state transitions (HTTP 400).
type ValidationError struct {
	Message string
	Cause   error
}

func (e *ValidationError) Error() string {
	if e.Cause != nil && e.Message == "" {
		return e.Cause.Error()
	}
	return e.Message
}

func (e *ValidationError) Unwrap() error { return e.Cause }
func (e *ValidationError) HTTPStatus() int {
	return http.StatusBadRequest
}
func (e *ValidationError) ErrorCode() string {
	return "VALIDATION_ERROR"
}

// NewValidationError constructs a ValidationError with a formatted message.
func NewValidationError(format string, args ...any) *ValidationError {
	return &ValidationError{Message: fmt.Sprintf(format, args...)}
}

// NotFoundError indicates a requested resource does not exist (HTTP 404).
type NotFoundError struct {
	Message string
	Cause   error
}

func (e *NotFoundError) Error() string {
	if e.Cause != nil && e.Message == "" {
		return e.Cause.Error()
	}
	return e.Message
}

func (e *NotFoundError) Unwrap() error { return e.Cause }
func (e *NotFoundError) HTTPStatus() int {
	return http.StatusNotFound
}
func (e *NotFoundError) ErrorCode() string {
	return "NOT_FOUND"
}

// NewNotFoundError constructs a NotFoundError with a formatted message.
func NewNotFoundError(format string, args ...any) *NotFoundError {
	return &NotFoundError{Message: fmt.Sprintf(format, args...)}
}

// ConflictError indicates a duplicate or state conflict (HTTP 409).
type ConflictError struct {
	Message string
	Cause   error
}

func (e *ConflictError) Error() string {
	if e.Cause != nil && e.Message == "" {
		return e.Cause.Error()
	}
	return e.Message
}

func (e *ConflictError) Unwrap() error { return e.Cause }
func (e *ConflictError) HTTPStatus() int {
	return http.StatusConflict
}
func (e *ConflictError) ErrorCode() string {
	return "CONFLICT"
}

// NewConflictError constructs a ConflictError with a formatted message.
func NewConflictError(format string, args ...any) *ConflictError {
	return &ConflictError{Message: fmt.Sprintf(format, args...)}
}

// ForbiddenError indicates the caller or policy forbids the requested action (HTTP 403).
type ForbiddenError struct {
	Message string
	Cause   error
}

func (e *ForbiddenError) Error() string {
	if e.Cause != nil && e.Message == "" {
		return e.Cause.Error()
	}
	return e.Message
}

func (e *ForbiddenError) Unwrap() error { return e.Cause }
func (e *ForbiddenError) HTTPStatus() int {
	return http.StatusForbidden
}
func (e *ForbiddenError) ErrorCode() string {
	return "FORBIDDEN"
}

// NewForbiddenError constructs a ForbiddenError with a formatted message.
func NewForbiddenError(format string, args ...any) *ForbiddenError {
	return &ForbiddenError{Message: fmt.Sprintf(format, args...)}
}

// PlaintextSecretError indicates a plaintext secret was supplied instead of a credentialRef (HTTP 400).
type PlaintextSecretError struct {
	Message string
}

func (e *PlaintextSecretError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return "plaintext secret rejected; provide a credentialRef"
}

func (e *PlaintextSecretError) HTTPStatus() int {
	return http.StatusBadRequest
}
func (e *PlaintextSecretError) ErrorCode() string {
	return "PLAINTEXT_SECRET_REJECTED"
}

// WorktreeLeaseConflictError indicates another run holds an incompatible lease on the worktree (HTTP 409).
type WorktreeLeaseConflictError struct {
	ProjectID        string
	WorktreeID       string
	ConflictingRunID string
	ConflictingLease string
	Message          string
}

func (e *WorktreeLeaseConflictError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("worktree (%s, %s) is already exclusively leased by run %s", e.ProjectID, e.WorktreeID, e.ConflictingRunID)
}

func (e *WorktreeLeaseConflictError) HTTPStatus() int {
	return http.StatusConflict
}
func (e *WorktreeLeaseConflictError) ErrorCode() string {
	return "WORKTREE_LEASE_CONFLICT"
}

// WorktreeWriteBlockedError indicates a run attempted to write while write-blocked or read-only (HTTP 409).
type WorktreeWriteBlockedError struct {
	ProjectID  string
	WorktreeID string
	RunID      string
	Message    string
}

func (e *WorktreeWriteBlockedError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("worktree (%s, %s) write blocked for run %s", e.ProjectID, e.WorktreeID, e.RunID)
}

func (e *WorktreeWriteBlockedError) HTTPStatus() int {
	return http.StatusConflict
}
func (e *WorktreeWriteBlockedError) ErrorCode() string {
	return "WORKTREE_WRITE_BLOCKED"
}

// AccountUnavailableError indicates no healthy/enabled account is available (HTTP 409, or 404 if missing).
type AccountUnavailableError struct {
	AccountID string
	NotFound  bool
	Message   string
}

func (e *AccountUnavailableError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("account %q unavailable", e.AccountID)
}

func (e *AccountUnavailableError) HTTPStatus() int {
	if e.NotFound {
		return http.StatusNotFound
	}
	return http.StatusConflict
}

func (e *AccountUnavailableError) ErrorCode() string {
	if e.NotFound {
		return "NOT_FOUND"
	}
	return "ACCOUNT_UNAVAILABLE"
}

// AccountConcurrencyError indicates an account reached maxConcurrentRuns (HTTP 409).
type AccountConcurrencyError struct {
	AccountID         string
	ActiveCount       int
	MaxConcurrentRuns int
	Message           string
}

func (e *AccountConcurrencyError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("account %q has reached maxConcurrentRuns (%d/%d)", e.AccountID, e.ActiveCount, e.MaxConcurrentRuns)
}

func (e *AccountConcurrencyError) HTTPStatus() int {
	return http.StatusConflict
}
func (e *AccountConcurrencyError) ErrorCode() string {
	return "ACCOUNT_CONCURRENCY_LIMIT"
}

// BudgetExceededError indicates a hard budget policy limit was exceeded (HTTP 409).
type BudgetExceededError struct {
	Violations []string
	Message    string
}

func (e *BudgetExceededError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("budget limit exceeded: %v", e.Violations)
}

func (e *BudgetExceededError) HTTPStatus() int {
	return http.StatusConflict
}
func (e *BudgetExceededError) ErrorCode() string {
	return "BUDGET_EXCEEDED"
}

// HandoffFailedError indicates a cross-provider or cross-account handoff failed and rolled back (HTTP 409).
type HandoffFailedError struct {
	Handoff    *HandoffRecord
	SourceRun  *Run
	TargetRun  *Run
	RolledBack bool
	Message    string
	Cause      error
}

func (e *HandoffFailedError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	if e.Cause != nil {
		return e.Cause.Error()
	}
	return "handoff failed"
}

func (e *HandoffFailedError) Unwrap() error { return e.Cause }
func (e *HandoffFailedError) HTTPStatus() int {
	return http.StatusConflict
}
func (e *HandoffFailedError) ErrorCode() string {
	return "HANDOFF_FAILED"
}

// HTTPStatusOf extracts the HTTP status code from any error, defaulting to 500.
func HTTPStatusOf(err error) int {
	if err == nil {
		return http.StatusOK
	}
	var he HTTPError
	if errors.As(err, &he) {
		return he.HTTPStatus()
	}
	return http.StatusInternalServerError
}

// ErrorCodeOf extracts the stable machine-readable error code, defaulting to INTERNAL_ERROR.
func ErrorCodeOf(err error) string {
	if err == nil {
		return ""
	}
	var he HTTPError
	if errors.As(err, &he) {
		return he.ErrorCode()
	}
	return "INTERNAL_ERROR"
}
