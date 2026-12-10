package shell

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

type fakeNotificationBackend struct {
	startupErr       error
	authorized       bool
	requestResult    bool
	checkCalls       int
	requestCalls     int
	sent             []notifications.NotificationOptions
	removed          []string
	responseCallback func(result notifications.NotificationResult)
	shutdownCalled   bool
}

func (f *fakeNotificationBackend) ServiceStartup(_ context.Context, _ application.ServiceOptions) error {
	return f.startupErr
}

func (f *fakeNotificationBackend) ServiceShutdown() error {
	f.shutdownCalled = true
	return nil
}

func (f *fakeNotificationBackend) CheckNotificationAuthorization() (bool, error) {
	f.checkCalls++
	return f.authorized, nil
}

func (f *fakeNotificationBackend) RequestNotificationAuthorization() (bool, error) {
	f.requestCalls++
	f.authorized = f.requestResult
	return f.requestResult, nil
}

func (f *fakeNotificationBackend) SendNotification(options notifications.NotificationOptions) error {
	f.sent = append(f.sent, options)
	return nil
}

func (f *fakeNotificationBackend) RemoveNotification(identifier string) error {
	f.removed = append(f.removed, identifier)
	return nil
}

func (f *fakeNotificationBackend) OnNotificationResponse(callback func(result notifications.NotificationResult)) {
	f.responseCallback = callback
}

func TestNativeNotificationManager_UnavailableWhenStartupFails(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	backend := &fakeNotificationBackend{startupErr: errors.New("no bundle id")}
	mgr := newNativeNotificationManager(context.Background(), backend, logger, nil)

	if got := mgr.GetPermission(); got != "unsupported" {
		t.Fatalf("expected unsupported, got %q", got)
	}
	if got := mgr.RequestPermission(); got != "unsupported" {
		t.Fatalf("expected unsupported, got %q", got)
	}
	shown, err := mgr.Show(NativeNotificationInput{ID: "n1", Title: "Done"})
	if err != nil || shown {
		t.Fatalf("expected (false, nil), got (%v, %v)", shown, err)
	}
}

func TestNativeNotificationManager_AutoRequestsPermissionAndDelivers(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	backend := &fakeNotificationBackend{authorized: false, requestResult: true}
	var clickedID string
	mgr := newNativeNotificationManager(context.Background(), backend, logger, func(id string) {
		clickedID = id
	})
	defer mgr.Shutdown()

	if got := mgr.GetPermission(); got != "default" {
		t.Fatalf("expected default permission before request, got %q", got)
	}

	shown, err := mgr.Show(NativeNotificationInput{
		ID:     "thread-1",
		Title:  "Thread completed",
		Body:   "Fix bug",
		Silent: true,
	})
	if err != nil || !shown {
		t.Fatalf("expected notification shown, got (%v, %v)", shown, err)
	}
	if backend.requestCalls != 1 {
		t.Fatalf("expected 1 permission request, got %d", backend.requestCalls)
	}
	if len(backend.sent) != 1 {
		t.Fatalf("expected 1 sent notification, got %d", len(backend.sent))
	}
	sent := backend.sent[0]
	if sent.ID != "thread-1" || sent.Title != "Thread completed" || sent.Body != "Fix bug" {
		t.Fatalf("unexpected sent payload: %+v", sent)
	}
	if sent.Sound == nil || !sent.Sound.Silent {
		t.Fatalf("expected silent sound option, got %+v", sent.Sound)
	}

	// Clicking the notification forwards its ID to the callback.
	backend.responseCallback(notifications.NotificationResult{
		Response: notifications.NotificationResponse{ID: "thread-1"},
	})
	if clickedID != "thread-1" {
		t.Fatalf("expected clickedID thread-1, got %q", clickedID)
	}

	mgr.Close("thread-1")
	if len(backend.removed) != 1 || backend.removed[0] != "thread-1" {
		t.Fatalf("expected removed [thread-1], got %+v", backend.removed)
	}
}

func TestNativeNotificationManager_DoesNotRePromptAfterDenied(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	backend := &fakeNotificationBackend{authorized: false, requestResult: false}
	mgr := newNativeNotificationManager(context.Background(), backend, logger, nil)

	if got := mgr.RequestPermission(); got != "denied" {
		t.Fatalf("expected denied, got %q", got)
	}
	if got := mgr.GetPermission(); got != "denied" {
		t.Fatalf("expected denied after request, got %q", got)
	}
	shown, err := mgr.Show(NativeNotificationInput{ID: "n1", Title: "Done"})
	if err != nil || shown {
		t.Fatalf("expected (false, nil) when denied, got (%v, %v)", shown, err)
	}
	if backend.requestCalls != 1 {
		t.Fatalf("expected no second permission prompt after denial, got %d", backend.requestCalls)
	}
}
