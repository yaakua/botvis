package assets

import (
	"strings"
	"testing"
)

func TestBridgeScriptStubPayloadsMatchContracts(t *testing.T) {
	checks := []struct {
		name string
		want string
	}{
		{
			name: "unavailableSnapShotState.shortcut is SnapShotShortcut object",
			want: `shortcut: { kind: "both-shift-keys" }`,
		},
		{
			name: "importBrowserCookies matches BrowserImportResult",
			want: `skippedDomains: []`,
		},
		{
			name: "captureScreenshot returns PreviewCaptureFailureEncoded",
			want: `_tag: "PreviewCaptureFailure"`,
		},
		{
			name: "startScreencast returns PreviewCaptureFailureEncoded",
			want: `stage: "recording-start"`,
		},
		{
			name: "receiveProviderAuthCallback uses desktop IPC",
			want: `ipcPost("receiveProviderAuthCallback"`,
		},
		{
			name: "cancelProviderAuthCallback uses desktop IPC",
			want: `ipcPost("cancelProviderAuthCallback"`,
		},
	}

	for _, tc := range checks {
		if !strings.Contains(BridgeScript, tc.want) {
			t.Errorf("%s: BridgeScript missing %q", tc.name, tc.want)
		}
	}
}
