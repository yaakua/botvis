package shell

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

// NativeNotificationInput mirrors DesktopNotificationInput in packages/contracts/src/ipc.ts.
type NativeNotificationInput struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Body     string `json:"body,omitempty"`
	Subtitle string `json:"subtitle,omitempty"`
	Silent   bool   `json:"silent,omitempty"`
}

type notificationBackend interface {
	ServiceStartup(ctx context.Context, options application.ServiceOptions) error
	ServiceShutdown() error
	CheckNotificationAuthorization() (bool, error)
	RequestNotificationAuthorization() (bool, error)
	SendNotification(options notifications.NotificationOptions) error
	RemoveNotification(identifier string) error
	OnNotificationResponse(callback func(result notifications.NotificationResult))
}

type nativeNotificationManager struct {
	backend notificationBackend
	logger  *slog.Logger
	onClick func(id string)

	mu         sync.Mutex
	available  bool
	authorized bool
	requested  bool
	nextID     atomic.Uint64
}

func newNativeNotificationManager(
	ctx context.Context,
	backend notificationBackend,
	logger *slog.Logger,
	onClick func(id string),
) *nativeNotificationManager {
	if logger == nil {
		logger = slog.Default()
	}
	if backend == nil {
		backend = notifications.New()
	}
	m := &nativeNotificationManager{
		backend: backend,
		logger:  logger,
		onClick: onClick,
	}
	if err := backend.ServiceStartup(ctx, application.ServiceOptions{}); err != nil {
		logger.Warn("native notifications unavailable; falling back to web notifications", "error", err)
		return m
	}
	m.available = true
	backend.OnNotificationResponse(func(result notifications.NotificationResult) {
		if result.Error != nil {
			logger.Warn("native notification response error", "error", result.Error)
			return
		}
		if m.onClick != nil && result.Response.ID != "" {
			m.onClick(result.Response.ID)
		}
	})
	return m
}

func (m *nativeNotificationManager) Shutdown() {
	if m == nil {
		return
	}
	m.mu.Lock()
	avail := m.available
	m.available = false
	m.mu.Unlock()
	if !avail || m.backend == nil {
		return
	}
	if err := m.backend.ServiceShutdown(); err != nil {
		m.logger.Warn("native notification service shutdown error", "error", err)
	}
}

func (m *nativeNotificationManager) GetPermission() string {
	if m == nil {
		return "unsupported"
	}
	m.mu.Lock()
	avail := m.available
	requested := m.requested
	m.mu.Unlock()
	if !avail {
		return "unsupported"
	}
	authorized, err := m.backend.CheckNotificationAuthorization()
	if err != nil {
		m.logger.Warn("check native notification authorization failed", "error", err)
		return "unsupported"
	}
	m.mu.Lock()
	m.authorized = authorized
	m.mu.Unlock()
	if authorized {
		return "granted"
	}
	if requested {
		return "denied"
	}
	return "default"
}

func (m *nativeNotificationManager) RequestPermission() string {
	if m == nil {
		return "unsupported"
	}
	m.mu.Lock()
	avail := m.available
	m.mu.Unlock()
	if !avail {
		return "unsupported"
	}
	authorized, err := m.backend.RequestNotificationAuthorization()
	if err != nil {
		m.logger.Warn("request native notification authorization failed", "error", err)
		return "unsupported"
	}
	m.mu.Lock()
	m.requested = true
	m.authorized = authorized
	m.mu.Unlock()
	if authorized {
		return "granted"
	}
	return "denied"
}

func (m *nativeNotificationManager) Show(input NativeNotificationInput) (bool, error) {
	if m == nil {
		return false, nil
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return false, nil
	}
	m.mu.Lock()
	avail := m.available
	authorized := m.authorized
	requested := m.requested
	m.mu.Unlock()
	if !avail {
		return false, nil
	}
	if !authorized {
		ok, err := m.backend.CheckNotificationAuthorization()
		if err != nil {
			m.logger.Warn("check native notification authorization failed", "error", err)
			return false, err
		}
		if !ok && !requested {
			ok, err = m.backend.RequestNotificationAuthorization()
			if err != nil {
				m.logger.Warn("request native notification authorization failed", "error", err)
				return false, err
			}
			m.mu.Lock()
			m.requested = true
			m.mu.Unlock()
		}
		m.mu.Lock()
		m.authorized = ok
		m.mu.Unlock()
		if !ok {
			return false, nil
		}
	}

	id := strings.TrimSpace(input.ID)
	if id == "" {
		id = fmt.Sprintf("botvis-notif-%d", m.nextID.Add(1))
	}
	opts := notifications.NotificationOptions{
		ID:       id,
		Title:    title,
		Subtitle: strings.TrimSpace(input.Subtitle),
		Body:     strings.TrimSpace(input.Body),
	}
	if input.Silent {
		opts.Sound = &notifications.NotificationSound{Silent: true}
	}
	if err := m.backend.SendNotification(opts); err != nil {
		m.logger.Warn("send native notification failed", "id", id, "error", err)
		return false, err
	}
	return true, nil
}

func (m *nativeNotificationManager) Close(id string) {
	if m == nil {
		return
	}
	trimmed := strings.TrimSpace(id)
	if trimmed == "" {
		return
	}
	m.mu.Lock()
	avail := m.available
	m.mu.Unlock()
	if !avail {
		return
	}
	if err := m.backend.RemoveNotification(trimmed); err != nil {
		m.logger.Debug("remove native notification failed", "id", trimmed, "error", err)
	}
}
