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

var appSlugPattern = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,127}$")

// WebViews cannot attach Authorization on navigations and may block third-party
// cookies. Issue a loopback-only capability restricted to one app's proxy tree.
type appGrant struct {
	prefix  string
	expires time.Time
}
type appLaunches struct {
	sync.Mutex
	grants map[string]appGrant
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
	a.grants[key] = appGrant{appProxyPath + slug + "/", now.Add(2 * time.Hour)}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/plain")
	w.Write([]byte(key))
}

func (a *appLaunches) resolve(r *http.Request) bool {
	key, rest, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, appMount), "/")
	if !ok || len(key) != 48 || r.URL.RawPath != "" {
		return false
	}
	target := "/" + rest
	a.Lock()
	g, found := a.grants[key]
	a.Unlock()
	if !found || !time.Now().Before(g.expires) || !strings.HasPrefix(target, g.prefix) ||
		strings.ContainsAny(target, "%\\") || path.Clean(target) != strings.TrimSuffix(target, "/") {
		return false
	}
	r.URL.Path = target
	r.RequestURI = r.URL.RequestURI()
	r.Header.Del("Referer")
	r.Header.Del("Authorization")
	r.Header.Del("Cookie")
	r.Header.Set(mountHeader, appMount+key)
	return true
}
