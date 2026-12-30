package shell

import (
	"context"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/gateway"
)

var _ gateway.HostUpdater = (*AssetHandler)(nil)

// HostUpdateState returns a snapshot of the host's desktop shell + Web/Server OTA update state.
func (h *AssetHandler) HostUpdateState() gateway.HostUpdateState {
	if h == nil || h.updater == nil {
		return gateway.HostUpdateState{}
	}
	state := h.updater.State()
	canSelfInstall, unavailableReason := h.updater.CanSelfInstall()

	h.mu.RLock()
	pendingOTAVer := strings.TrimSpace(h.pendingOTAVersion)
	otaEnabled := h.webOTA != nil && h.devURL == ""
	h.mu.RUnlock()

	var pendingOTAPtr *string
	if pendingOTAVer != "" {
		v := pendingOTAVer
		pendingOTAPtr = &v
	}

	return gateway.HostUpdateState{
		State:                        state,
		Platform:                     h.updater.Platform(),
		Arch:                         h.updater.Arch(),
		OTAEnabled:                   otaEnabled,
		PendingOTAVersion:            pendingOTAPtr,
		CanSelfInstall:               canSelfInstall,
		SelfInstallUnavailableReason: unavailableReason,
		RunningTasksCount:            h.updater.RunningTasksCount(),
	}
}

// CheckHostUpdate triggers both a lightweight Web/Server OTA check and a full desktop shell
// update check, returning the combined state snapshot.
func (h *AssetHandler) CheckHostUpdate(ctx context.Context) gateway.HostUpdateCheckResponse {
	if h == nil || h.updater == nil {
		return gateway.HostUpdateCheckResponse{}
	}
	if h.beginOTACheck() {
		go func() {
			_, _, _ = h.finishOTACheck(h.updaterCtx)
		}()
	}
	result := h.updater.CheckForUpdate(ctx)
	return gateway.HostUpdateCheckResponse{
		Checked: result.Checked,
		Host:    h.HostUpdateState(),
	}
}

// DownloadHostUpdate starts downloading an available desktop shell update asynchronously on the
// host's long-lived updater context so remote HTTP requests return immediately.
func (h *AssetHandler) DownloadHostUpdate() gateway.HostUpdateActionResponse {
	if h == nil || h.updater == nil {
		return gateway.HostUpdateActionResponse{
			Accepted: false,
			Message:  "host updater is not initialized",
		}
	}
	result := h.updater.BeginDownload(h.updaterCtx)
	var msg string
	if !result.Accepted && result.State.Message != nil {
		msg = *result.State.Message
	}
	return gateway.HostUpdateActionResponse{
		Accepted:  result.Accepted,
		Completed: result.Completed,
		Message:   msg,
		Host:      h.HostUpdateState(),
	}
}

// InstallHostUpdate begins unattended in-place desktop shell replacement and automatic relaunch.
// It refuses OS GUI installer fallbacks that cannot complete remotely without local interaction.
func (h *AssetHandler) InstallHostUpdate(expectedVersion string) gateway.HostUpdateActionResponse {
	if h == nil || h.updater == nil {
		return gateway.HostUpdateActionResponse{
			Accepted: false,
			Message:  "host updater is not initialized",
		}
	}
	canSelf, reason := h.updater.CanSelfInstall()
	if !canSelf {
		return gateway.HostUpdateActionResponse{
			Accepted: false,
			Message:  selfInstallUnavailableMessage(reason),
			Host:     h.HostUpdateState(),
		}
	}
	result := h.updater.BeginInstall(h.updaterCtx, expectedVersion, false)
	var msg string
	if !result.Accepted && result.State.Message != nil {
		msg = *result.State.Message
	}
	return gateway.HostUpdateActionResponse{
		Accepted:  result.Accepted,
		Completed: result.Completed,
		Message:   msg,
		Host:      h.HostUpdateState(),
	}
}

// ApplyHostPendingOTA applies a staged Web+Server OTA update immediately in the background,
// returning before the embedded Node server restarts.
func (h *AssetHandler) ApplyHostPendingOTA(expectedVersion string) gateway.HostUpdateActionResponse {
	if h == nil || h.updater == nil {
		return gateway.HostUpdateActionResponse{
			Accepted: false,
			Message:  "host updater is not initialized",
		}
	}
	h.mu.RLock()
	pendingVer := strings.TrimSpace(h.pendingOTAVersion)
	h.mu.RUnlock()

	trimmedExpected := strings.TrimSpace(expectedVersion)
	if pendingVer == "" || (trimmedExpected != "" && pendingVer != trimmedExpected) {
		return gateway.HostUpdateActionResponse{
			Accepted: false,
			Message:  "No matching pending OTA update is waiting to be applied.",
			Host:     h.HostUpdateState(),
		}
	}

	h.updater.SetOTA("applying", pendingVer)
	go func() {
		_ = h.applyPendingOTA(pendingVer)
	}()

	return gateway.HostUpdateActionResponse{
		Accepted:  true,
		Completed: false,
		Host:      h.HostUpdateState(),
	}
}

// ScheduleHostInstallWhenIdle schedules or cancels automatic unattended desktop installation once
// running tasks finish.
func (h *AssetHandler) ScheduleHostInstallWhenIdle(scheduled bool) gateway.HostUpdateState {
	if h == nil || h.updater == nil {
		return gateway.HostUpdateState{}
	}
	_ = h.updater.SetInstallPendingIdle(scheduled)
	return h.HostUpdateState()
}

func selfInstallUnavailableMessage(reason string) string {
	switch reason {
	case "protected-install-dir":
		return "The host installation directory requires local administrator approval (such as Windows Program Files or a read-only Applications folder). The update can still be downloaded remotely and installed on that machine."
	case "not-app-bundle", "dev-build", "not-appimage":
		return "This host is not running from a self-updatable desktop package. Update it directly on that machine."
	case "disabled":
		return "Automatic updates are disabled on this host."
	default:
		return "Unattended remote self-update is not supported on this host."
	}
}
