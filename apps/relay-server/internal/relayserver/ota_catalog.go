package relayserver

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
)

const (
	otaCDN          = "https://downloads.botvis.dev/ota/mobile/"
	maxCatalogBytes = 2 << 20
)

type OTACatalog struct {
	source   string
	client   http.Client
	snapshot atomic.Pointer[otaSnapshot]
}

type otaSnapshot struct {
	releases []otaReleaseSummary
	updates  map[string]map[string]otaUpdate
}

type otaUpdate struct {
	id       string
	manifest json.RawMessage
}

func NewOTACatalog(source, seedPath string) (*OTACatalog, error) {
	if source != "" && source != otaCDN+"latest.json" {
		return nil, errors.New("unsupported OTA catalog source")
	}
	if source == "" && seedPath == "" {
		return nil, errors.New("set RELAY_OTA_CATALOG_URL or RELAY_OTA_CATALOG_FILE")
	}
	c := &OTACatalog{
		source: source,
		client: http.Client{
			Timeout:       20 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	if seedPath != "" {
		f, err := os.Open(seedPath)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		if err := c.replace(f); err != nil {
			return nil, fmt.Errorf("invalid OTA seed: %w", err)
		}
	}
	return c, nil
}

func (c *OTACatalog) Refresh(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.source, nil)
	if err != nil {
		return err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("catalog returned HTTP %d", resp.StatusCode)
	}
	return c.replace(resp.Body)
}

func (c *OTACatalog) replace(r io.Reader) error {
	raw, err := io.ReadAll(io.LimitReader(r, maxCatalogBytes+1))
	if err != nil {
		return err
	}
	if len(raw) > maxCatalogBytes {
		return errors.New("OTA catalog exceeds size limit")
	}
	var catalog struct {
		SchemaVersion int `json:"schemaVersion"`
		Releases      []struct {
			Platform  string          `json:"platform"`
			ReleaseID string          `json:"releaseId"`
			Manifest  json.RawMessage `json:"manifest"`
		} `json:"releases"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil || catalog.SchemaVersion != 1 {
		return errors.New("invalid or incomplete OTA catalog")
	}
	next := &otaSnapshot{updates: make(map[string]map[string]otaUpdate)}
	for i, entry := range catalog.Releases {
		if (entry.Platform != "ios" && entry.Platform != "android") || !validOTASegmentPattern.MatchString(entry.ReleaseID) {
			return fmt.Errorf("invalid OTA release %d", i)
		}
		var m expoUpdateManifest
		if err := json.Unmarshal(entry.Manifest, &m); err != nil || !validCatalogManifest(m, entry.Platform, entry.ReleaseID) {
			return fmt.Errorf("invalid OTA manifest %d", i)
		}
		byRuntime := next.updates[entry.Platform]
		if byRuntime == nil {
			byRuntime = make(map[string]otaUpdate)
			next.updates[entry.Platform] = byRuntime
		}
		if _, exists := byRuntime[m.RuntimeVersion]; exists {
			return fmt.Errorf("duplicate OTA platform and runtime at release %d", i)
		}
		byRuntime[m.RuntimeVersion] = otaUpdate{m.ID, entry.Manifest}
		next.releases = append(next.releases, otaReleaseSummary{
			RuntimeVersion: m.RuntimeVersion, ReleaseID: entry.ReleaseID,
			Platforms: []string{entry.Platform}, CreatedAt: m.CreatedAt,
		})
	}
	if len(next.updates["ios"]) == 0 || len(next.updates["android"]) == 0 {
		return errors.New("incomplete OTA catalog")
	}
	c.snapshot.Store(next)
	return nil
}

var (
	otaFingerprint    = regexp.MustCompile(`^[a-f0-9]{40}$`)
	otaAssetName      = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._-]*$`)
	otaAssetExtension = regexp.MustCompile(`^\.[A-Za-z0-9]+$`)
)

func validCatalogManifest(m expoUpdateManifest, platform, releaseID string) bool {
	id, err := uuid.Parse(m.ID)
	if err != nil || len(m.ID) != 36 || id == uuid.Nil || !otaFingerprint.MatchString(m.RuntimeVersion) {
		return false
	}
	if _, err := time.Parse("2006-01-02T15:04:05.000Z", m.CreatedAt); err != nil {
		return false
	}
	if _, ok := m.Extra["expoClient"].(map[string]any); !ok || m.Metadata == nil || m.Assets == nil {
		return false
	}
	root := otaCDN + releaseID + "/" + releaseID + "/"
	validAsset := func(a expoUpdateAsset, dir string) bool {
		name, ok := strings.CutPrefix(a.URL, root+dir)
		if !ok || !otaAssetName.MatchString(name) {
			return false
		}
		digest, err := base64.RawURLEncoding.Strict().DecodeString(a.Hash)
		return err == nil && len(digest) == sha256.Size && len(a.Hash) == 43 &&
			strings.TrimSpace(a.Key) != "" && strings.TrimSpace(a.ContentType) != "" &&
			otaAssetExtension.MatchString(a.FileExtension)
	}
	if !validAsset(m.LaunchAsset, "_expo/static/js/"+platform+"/") ||
		!strings.HasSuffix(m.LaunchAsset.URL, ".hbc") || m.LaunchAsset.FileExtension != ".bundle" ||
		m.LaunchAsset.ContentType != "application/javascript" {
		return false
	}
	for _, a := range m.Assets {
		if !validAsset(a, "assets/") {
			return false
		}
	}
	return true
}

func (c *OTACatalog) Handler(cfg Config) http.Handler {
	cfg = cfg.normalized()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/mobile/updates/status", func(w http.ResponseWriter, r *http.Request) {
		var releases []otaReleaseSummary
		if current := c.snapshot.Load(); current != nil {
			releases = current.releases
		}
		writeOTAStatus(w, cfg, releases)
	})
	mux.HandleFunc("GET /v1/mobile/updates/manifest", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Values("expo-expect-signature") != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "signed updates are unavailable"})
			return
		}
		platform, runtimeVersion, ok := parseOTARequest(w, r)
		if !ok {
			return
		}
		if current := c.snapshot.Load(); current != nil {
			update, found := current.updates[platform][runtimeVersion]
			if found && !strings.EqualFold(strings.TrimSpace(r.Header.Get("expo-current-update-id")), update.id) {
				writeExpoMultipartPart(w, "manifest", update.manifest)
				return
			}
		}
		writeExpoNoUpdateDirective(w)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ContentLength != 0 {
			http.Error(w, "unexpected request body", http.StatusRequestEntityTooLarge)
			return
		}
		mux.ServeHTTP(w, r)
	})
}
