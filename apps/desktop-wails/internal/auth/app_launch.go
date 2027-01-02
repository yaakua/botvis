package auth

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"
)

const appLaunchPath = "/api/extensions/botvis.core/desktop-app-launch/"
const appProxyPath = "/api/extensions/botvis.core/apps/"
const appMount = "/_botvis_app/"
const mountHeader = "X-Botvis-App-Mount"

const (
	appGrantIdleTTL = 2 * time.Hour
	appGrantMaxTTL  = 24 * time.Hour
)

var appSlugPattern = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,127}$")

// WebViews cannot attach Authorization on navigations and may block third-party
// cookies. Issue a loopback-only capability restricted to one app's proxy tree.
type appGrant struct {
	prefix     string
	expires    time.Time
	maxExpires time.Time
}
type appLaunches struct {
	sync.Mutex
	grants map[string]appGrant
}

func hasUnsafeEncodedPathToken(raw string) bool {
	if strings.ContainsAny(raw, "\\\x00") {
		return true
	}
	lower := strings.ToLower(raw)
	for _, bad := range []string{"%2e", "%2f", "%5c", "%00"} {
		if strings.Contains(lower, bad) {
			return true
		}
	}
	return false
}

func (a *appLaunches) issue(w http.ResponseWriter, slug string) {
	a.Lock()
	defer a.Unlock()
	now := time.Now()
	for key, g := range a.grants {
		if !now.Before(g.expires) {
			delete(a.grants, key)
		}
	}
	if len(a.grants) >= 512 {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	var nonce [24]byte
	rand.Read(nonce[:])
	key := hex.EncodeToString(nonce[:])
	a.grants[key] = appGrant{
		prefix:     appProxyPath + slug + "/",
		expires:    now.Add(appGrantIdleTTL),
		maxExpires: now.Add(appGrantMaxTTL),
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/plain")
	w.Write([]byte(key))
}

func (a *appLaunches) resolve(r *http.Request) bool {
	rawPath := r.URL.RawPath
	if rawPath == "" {
		rawPath = r.URL.Path
	}
	if hasUnsafeEncodedPathToken(rawPath) {
		return false
	}
	key, rest, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, appMount), "/")
	if !ok || len(key) != 48 {
		return false
	}
	target := "/" + rest
	if strings.ContainsAny(target, "\\\x00") || path.Clean(target) != strings.TrimSuffix(target, "/") {
		return false
	}
	now := time.Now()
	a.Lock()
	g, found := a.grants[key]
	valid := found && now.Before(g.expires) && strings.HasPrefix(target, g.prefix)
	if valid {
		nextExpiry := now.Add(appGrantIdleTTL)
		if !g.maxExpires.IsZero() && nextExpiry.After(g.maxExpires) {
			nextExpiry = g.maxExpires
		}
		g.expires = nextExpiry
		a.grants[key] = g
	}
	a.Unlock()
	if !valid {
		return false
	}
	r.URL.Path = target
	r.URL.RawPath = ""
	r.RequestURI = r.URL.RequestURI()
	r.Header.Del("Referer")
	r.Header.Del("Authorization")
	r.Header.Del("Cookie")
	r.Header.Del(HeaderBootstrapToken)
	r.Header.Del(HeaderAltBootstrapToken)
	r.Header.Del(HeaderLocalSecret)
	r.Header.Set(mountHeader, appMount+key)
	return true
}
