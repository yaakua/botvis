package shell

import (
	"net/url"
	"strings"
)

// ParseBotvisDeepLink translates an OS custom-scheme URL (`botvis://...` or `botvis-dev://...`)
// into an in-app frontend hash route path (e.g. `/bot-store?install=ecom-cluster`).
func ParseBotvisDeepLink(rawURL string) (string, bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(strings.TrimSpace(parsed.Scheme))
	if scheme != "botvis" && scheme != "botvis-dev" {
		return "", false
	}

	host := strings.ToLower(strings.TrimSpace(parsed.Host))
	segments := splitCleanPathSegments(parsed.Path)

	// botvis://store/install/<slug> (and optional ?version=...&source=...&autoInstall=1)
	if host == "store" && len(segments) >= 2 && strings.EqualFold(segments[0], "install") {
		slug := strings.TrimSpace(segments[1])
		if slug == "" {
			return "/bot-store", true
		}
		q := url.Values{}
		q.Set("install", slug)
		if ver := strings.TrimSpace(parsed.Query().Get("version")); ver != "" {
			q.Set("version", ver)
		}
		if src := strings.TrimSpace(parsed.Query().Get("source")); src != "" {
			q.Set("source", src)
		}
		if autoInstall := strings.TrimSpace(parsed.Query().Get("autoInstall")); autoInstall != "" {
			q.Set("autoInstall", autoInstall)
		}
		return "/bot-store?" + q.Encode(), true
	}

	// botvis://store or botvis://store/<slug>
	if host == "store" {
		if len(segments) == 1 && segments[0] != "" {
			q := url.Values{}
			q.Set("install", segments[0])
			return "/bot-store?" + q.Encode(), true
		}
		return "/bot-store", true
	}

	// botvis://auth/callback?code=...&state=... -> route to account settings with callback query
	if host == "auth" && len(segments) >= 1 && strings.EqualFold(segments[0], "callback") {
		q := url.Values{}
		q.Set("oauthCallback", trimmed)
		return "/settings/botvis-account?" + q.Encode(), true
	}

	// botvis://connectors/feishu/callback?access_token=...
	if host == "connectors" && len(segments) >= 2 && strings.EqualFold(segments[0], "feishu") {
		q := url.Values{}
		q.Set("feishuCallback", trimmed)
		return "/settings/botvis-account?" + q.Encode(), true
	}

	return "", false
}

// ExtractDeepLinkFromArgs scans CLI arguments (Windows / Linux OS protocol activation)
// for a supported botvis:// deep link.
func ExtractDeepLinkFromArgs(args []string) (string, bool) {
	for _, arg := range args {
		if route, ok := ParseBotvisDeepLink(arg); ok {
			return route, true
		}
	}
	return "", false
}

func splitCleanPathSegments(rawPath string) []string {
	parts := strings.Split(strings.Trim(rawPath, "/"), "/")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if cleaned := strings.TrimSpace(p); cleaned != "" {
			out = append(out, cleaned)
		}
	}
	return out
}
