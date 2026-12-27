package shell

import "testing"

func TestParseBotvisDeepLink(t *testing.T) {
	cases := []struct {
		name      string
		input     string
		wantRoute string
		wantOK    bool
	}{
		{
			name:      "store install slug",
			input:     "botvis://store/install/ecom-fullchain-pack",
			wantRoute: "/bot-store?install=ecom-fullchain-pack",
			wantOK:    true,
		},
		{
			name:      "store install with dev scheme and version",
			input:     "botvis-dev://store/install/ops-cluster?version=1.2.0&source=web",
			wantRoute: "/bot-store?install=ops-cluster&source=web&version=1.2.0",
			wantOK:    true,
		},
		{
			name:      "store install with autoInstall flag",
			input:     "botvis://store/install/video-studio?autoInstall=1&source=web",
			wantRoute: "/bot-store?autoInstall=1&install=video-studio&source=web",
			wantOK:    true,
		},
		{
			name:      "store bare root",
			input:     "botvis://store",
			wantRoute: "/bot-store",
			wantOK:    true,
		},
		{
			name:      "feishu oauth callback",
			input:     "botvis://connectors/feishu/callback?access_token=tok_123",
			wantRoute: "/settings/botvis-account?feishuCallback=botvis%3A%2F%2Fconnectors%2Ffeishu%2Fcallback%3Faccess_token%3Dtok_123",
			wantOK:    true,
		},
		{
			name:      "unrelated http url ignored",
			input:     "https://botvis.dev/store/demo",
			wantRoute: "",
			wantOK:    false,
		},
		{
			name:      "empty input ignored",
			input:     "   ",
			wantRoute: "",
			wantOK:    false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := ParseBotvisDeepLink(tc.input)
			if ok != tc.wantOK {
				t.Fatalf("ParseBotvisDeepLink(%q) ok = %v, want %v (route=%q)", tc.input, ok, tc.wantOK, got)
			}
			if got != tc.wantRoute {
				t.Fatalf("ParseBotvisDeepLink(%q) = %q, want %q", tc.input, got, tc.wantRoute)
			}
		})
	}
}

func TestExtractDeepLinkFromArgs(t *testing.T) {
	route, ok := ExtractDeepLinkFromArgs([]string{
		"/Applications/Botvis.app/Contents/MacOS/botvis-desktop",
		"--flag",
		"botvis://store/install/my-demo-pack",
	})
	if !ok || route != "/bot-store?install=my-demo-pack" {
		t.Fatalf("unexpected ExtractDeepLinkFromArgs result: route=%q ok=%v", route, ok)
	}
}
