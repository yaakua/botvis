package relayserver

import (
	"bytes"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

var validOTASegmentPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

type expoExportMetadata struct {
	Version      int                                   `json:"version"`
	Bundler      string                                `json:"bundler"`
	FileMetadata map[string]expoExportPlatformMetadata `json:"fileMetadata"`
}

type expoExportPlatformMetadata struct {
	Bundle string                 `json:"bundle"`
	Assets []expoExportAssetEntry `json:"assets"`
}

type expoExportAssetEntry struct {
	Path string `json:"path"`
	Ext  string `json:"ext"`
}

type expoUpdateManifest struct {
	ID             string            `json:"id"`
	CreatedAt      string            `json:"createdAt"`
	RuntimeVersion string            `json:"runtimeVersion"`
	LaunchAsset    expoUpdateAsset   `json:"launchAsset"`
	Assets         []expoUpdateAsset `json:"assets"`
	Metadata       map[string]any    `json:"metadata"`
	Extra          map[string]any    `json:"extra"`
}

type expoUpdateAsset struct {
	Hash          string `json:"hash"`
	Key           string `json:"key"`
	FileExtension string `json:"fileExtension,omitempty"`
	ContentType   string `json:"contentType"`
	URL           string `json:"url"`
}

type otaReleaseLocation struct {
	runtimeVersion string
	releaseID      string // "" when metadata.json sits directly under <otaDir>/<runtimeVersion>/
	dir            string
	metadataPath   string
}

type otaReleaseSummary struct {
	RuntimeVersion string   `json:"runtimeVersion"`
	ReleaseID      string   `json:"releaseId"`
	Platforms      []string `json:"platforms"`
	CreatedAt      string   `json:"createdAt"`
}

func (s *Server) handleMobileUpdatesStatus(w http.ResponseWriter, r *http.Request) {
	var releases []otaReleaseSummary
	if s.cfg.OTAUpdatesDir != "" {
		releases = collectOTAReleaseSummaries(s.cfg.OTAUpdatesDir)
	}
	writeOTAStatus(w, s.cfg, releases)
}

func writeOTAStatus(w http.ResponseWriter, cfg Config, releases []otaReleaseSummary) {
	setPermissiveCORS(w)
	enabled := releases != nil
	if !enabled {
		releases = []otaReleaseSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"enabled":  enabled,
		"region":   cfg.Region,
		"label":    cfg.Label,
		"releases": releases,
	})
}

func parseOTARequest(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	platform := strings.ToLower(strings.TrimSpace(firstNonEmpty(
		r.Header.Get("expo-platform"),
		r.URL.Query().Get("platform"),
	)))
	if platform != "ios" && platform != "android" {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": "expo-platform header (or platform query) must be ios or android",
		})
		return "", "", false
	}

	runtimeVersion := strings.TrimSpace(firstNonEmpty(
		r.Header.Get("expo-runtime-version"),
		r.URL.Query().Get("runtime-version"),
		r.URL.Query().Get("runtimeVersion"),
	))
	if !validOTASegmentPattern.MatchString(runtimeVersion) {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": "invalid or missing expo-runtime-version",
		})
		return "", "", false
	}

	return platform, runtimeVersion, true
}

func (s *Server) handleMobileUpdatesManifest(w http.ResponseWriter, r *http.Request) {
	platform, runtimeVersion, ok := parseOTARequest(w, r)
	if !ok {
		return
	}
	if s.cfg.OTAUpdatesDir == "" {
		writeExpoNoUpdateDirective(w)
		return
	}

	release, err := resolveLatestOTARelease(s.cfg.OTAUpdatesDir, runtimeVersion)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeExpoNoUpdateDirective(w)
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": "failed to inspect OTA releases",
		})
		return
	}

	metadataBytes, err := os.ReadFile(release.metadataPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeExpoNoUpdateDirective(w)
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": "failed to read OTA metadata",
		})
		return
	}

	var meta expoExportMetadata
	if err := json.Unmarshal(metadataBytes, &meta); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": "invalid OTA metadata.json",
		})
		return
	}

	platformMeta, ok := meta.FileMetadata[platform]
	if !ok || strings.TrimSpace(platformMeta.Bundle) == "" {
		writeExpoNoUpdateDirective(w)
		return
	}

	updateID := deterministicUpdateUUID(runtimeVersion, release.releaseID, platform, metadataBytes)
	currentUpdateID := strings.TrimSpace(r.Header.Get("expo-current-update-id"))
	if currentUpdateID != "" && strings.EqualFold(currentUpdateID, updateID) {
		writeExpoNoUpdateDirective(w)
		return
	}

	publicOrigin := s.resolveRequestPublicOrigin(r)

	launchAsset, err := buildExpoUpdateAsset(release, platformMeta.Bundle, "", true, publicOrigin)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": fmt.Sprintf("failed to prepare launch asset: %v", err),
		})
		return
	}

	assets := make([]expoUpdateAsset, 0, len(platformMeta.Assets))
	for _, entry := range platformMeta.Assets {
		asset, err := buildExpoUpdateAsset(release, entry.Path, entry.Ext, false, publicOrigin)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"error": fmt.Sprintf("failed to prepare asset %q: %v", entry.Path, err),
			})
			return
		}
		assets = append(assets, asset)
	}

	createdAt := time.Now().UTC()
	if stat, statErr := os.Stat(release.metadataPath); statErr == nil {
		createdAt = stat.ModTime().UTC()
	}

	extra := map[string]any{}
	if expoCfg := readOptionalExpoClientConfig(release.dir); expoCfg != nil {
		extra["expoClient"] = expoCfg
	}

	manifest := expoUpdateManifest{
		ID:             updateID,
		CreatedAt:      createdAt.Format(time.RFC3339Nano),
		RuntimeVersion: runtimeVersion,
		LaunchAsset:    launchAsset,
		Assets:         assets,
		Metadata:       map[string]any{},
		Extra:          extra,
	}

	writeExpoManifestMultipart(w, manifest)
}

func (s *Server) handleMobileUpdatesAsset(w http.ResponseWriter, r *http.Request) {
	if s.cfg.OTAUpdatesDir == "" {
		http.NotFound(w, r)
		return
	}

	runtimeVersion := strings.TrimSpace(r.URL.Query().Get("runtimeVersion"))
	releaseID := strings.TrimSpace(r.URL.Query().Get("release"))
	relPath := strings.TrimSpace(r.URL.Query().Get("path"))

	if !validOTASegmentPattern.MatchString(runtimeVersion) || relPath == "" {
		http.Error(w, "invalid asset parameters", http.StatusBadRequest)
		return
	}
	if releaseID != "" && !validOTASegmentPattern.MatchString(releaseID) {
		http.Error(w, "invalid release parameter", http.StatusBadRequest)
		return
	}

	baseDir := filepath.Join(s.cfg.OTAUpdatesDir, runtimeVersion)
	if releaseID != "" {
		baseDir = filepath.Join(baseDir, releaseID)
	}

	targetPath, err := resolveSafeSubpath(baseDir, relPath)
	if err != nil {
		http.Error(w, "invalid asset path", http.StatusBadRequest)
		return
	}

	info, err := os.Stat(targetPath)
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}

	ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(targetPath)), ".")
	w.Header().Set("Content-Type", contentTypeForAssetExt(ext, strings.HasSuffix(targetPath, ".hbc") || strings.HasSuffix(targetPath, ".js")))
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeFile(w, r, targetPath)
}

func (s *Server) resolveRequestPublicOrigin(r *http.Request) string {
	if s.cfg.PublicURL != "" {
		return s.cfg.PublicURL
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if xfProto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); xfProto != "" {
		scheme = strings.ToLower(strings.TrimSpace(strings.Split(xfProto, ",")[0]))
	}
	host := strings.TrimSpace(r.Header.Get("X-Forwarded-Host"))
	if host == "" {
		host = strings.TrimSpace(r.Host)
	}
	if host == "" {
		host = "127.0.0.1:8080"
	}
	return fmt.Sprintf("%s://%s", scheme, host)
}

func resolveLatestOTARelease(rootDir string, runtimeVersion string) (otaReleaseLocation, error) {
	rvDir := filepath.Join(rootDir, runtimeVersion)
	info, err := os.Stat(rvDir)
	if err != nil || !info.IsDir() {
		return otaReleaseLocation{}, os.ErrNotExist
	}

	// Support flat layout: <rootDir>/<runtimeVersion>/metadata.json
	flatMetadata := filepath.Join(rvDir, "metadata.json")
	if stat, err := os.Stat(flatMetadata); err == nil && !stat.IsDir() {
		return otaReleaseLocation{
			runtimeVersion: runtimeVersion,
			releaseID:      "",
			dir:            rvDir,
			metadataPath:   flatMetadata,
		}, nil
	}

	// Support explicit "current" pointer file or symlink.
	if currentBytes, err := os.ReadFile(filepath.Join(rvDir, "current")); err == nil {
		target := strings.TrimSpace(string(currentBytes))
		if validOTASegmentPattern.MatchString(target) {
			candidateDir := filepath.Join(rvDir, target)
			candidateMeta := filepath.Join(candidateDir, "metadata.json")
			if stat, statErr := os.Stat(candidateMeta); statErr == nil && !stat.IsDir() {
				return otaReleaseLocation{
					runtimeVersion: runtimeVersion,
					releaseID:      target,
					dir:            candidateDir,
					metadataPath:   candidateMeta,
				}, nil
			}
		}
	}

	entries, err := os.ReadDir(rvDir)
	if err != nil {
		return otaReleaseLocation{}, err
	}

	candidates := make([]string, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if !validOTASegmentPattern.MatchString(name) {
			continue
		}
		candidateDir := filepath.Join(rvDir, name)
		candidateMeta := filepath.Join(candidateDir, "metadata.json")
		if stat, statErr := os.Stat(candidateMeta); statErr == nil && !stat.IsDir() {
			candidates = append(candidates, name)
		}
	}
	if len(candidates) == 0 {
		return otaReleaseLocation{}, os.ErrNotExist
	}

	sort.Strings(candidates)
	latest := candidates[len(candidates)-1]
	latestDir := filepath.Join(rvDir, latest)
	return otaReleaseLocation{
		runtimeVersion: runtimeVersion,
		releaseID:      latest,
		dir:            latestDir,
		metadataPath:   filepath.Join(latestDir, "metadata.json"),
	}, nil
}

func collectOTAReleaseSummaries(rootDir string) []otaReleaseSummary {
	entries, err := os.ReadDir(rootDir)
	if err != nil {
		return []otaReleaseSummary{}
	}

	summaries := make([]otaReleaseSummary, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || !validOTASegmentPattern.MatchString(entry.Name()) {
			continue
		}
		rv := entry.Name()
		release, err := resolveLatestOTARelease(rootDir, rv)
		if err != nil {
			continue
		}
		raw, err := os.ReadFile(release.metadataPath)
		if err != nil {
			continue
		}
		var meta expoExportMetadata
		if err := json.Unmarshal(raw, &meta); err != nil {
			continue
		}
		platforms := make([]string, 0, len(meta.FileMetadata))
		for p, pm := range meta.FileMetadata {
			if strings.TrimSpace(pm.Bundle) != "" {
				platforms = append(platforms, p)
			}
		}
		sort.Strings(platforms)
		createdAt := ""
		if stat, statErr := os.Stat(release.metadataPath); statErr == nil {
			createdAt = stat.ModTime().UTC().Format(time.RFC3339)
		}
		releaseID := release.releaseID
		if releaseID == "" {
			releaseID = "flat"
		}
		summaries = append(summaries, otaReleaseSummary{
			RuntimeVersion: rv,
			ReleaseID:      releaseID,
			Platforms:      platforms,
			CreatedAt:      createdAt,
		})
	}
	sort.Slice(summaries, func(i, j int) bool {
		return summaries[i].RuntimeVersion < summaries[j].RuntimeVersion
	})
	return summaries
}

func buildExpoUpdateAsset(
	release otaReleaseLocation,
	relPath string,
	ext string,
	isLaunchBundle bool,
	publicOrigin string,
) (expoUpdateAsset, error) {
	cleanedRel := filepath.ToSlash(filepath.Clean(strings.TrimPrefix(strings.TrimSpace(relPath), "/")))
	fullPath, err := resolveSafeSubpath(release.dir, cleanedRel)
	if err != nil {
		return expoUpdateAsset{}, err
	}
	data, err := os.ReadFile(fullPath)
	if err != nil {
		return expoUpdateAsset{}, err
	}

	shaSum := sha256.Sum256(data)
	hash := base64.RawURLEncoding.EncodeToString(shaSum[:])

	md5Sum := md5.Sum(data)
	key := hex.EncodeToString(md5Sum[:])

	normalizedExt := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ext)), ".")
	if normalizedExt == "" {
		normalizedExt = strings.TrimPrefix(strings.ToLower(filepath.Ext(cleanedRel)), ".")
	}
	fileExtension := ""
	if isLaunchBundle {
		fileExtension = ".bundle"
	} else if normalizedExt != "" {
		fileExtension = "." + normalizedExt
	}

	query := url.Values{}
	query.Set("runtimeVersion", release.runtimeVersion)
	if release.releaseID != "" {
		query.Set("release", release.releaseID)
	}
	query.Set("path", cleanedRel)

	assetURL := fmt.Sprintf("%s/v1/mobile/updates/assets?%s", strings.TrimRight(publicOrigin, "/"), query.Encode())

	return expoUpdateAsset{
		Hash:          hash,
		Key:           key,
		FileExtension: fileExtension,
		ContentType:   contentTypeForAssetExt(normalizedExt, isLaunchBundle),
		URL:           assetURL,
	}, nil
}

func resolveSafeSubpath(baseDir string, relPath string) (string, error) {
	cleaned := filepath.Clean(filepath.FromSlash(relPath))
	if cleaned == "." || cleaned == "" || filepath.IsAbs(cleaned) || strings.HasPrefix(cleaned, "..") {
		return "", errors.New("path escapes base directory")
	}
	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return "", err
	}
	absTarget, err := filepath.Abs(filepath.Join(absBase, cleaned))
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(absBase, absTarget)
	if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return "", errors.New("path escapes base directory")
	}
	return absTarget, nil
}

func contentTypeForAssetExt(ext string, isLaunchBundle bool) string {
	if isLaunchBundle {
		return "application/javascript"
	}
	switch strings.ToLower(strings.TrimPrefix(ext, ".")) {
	case "js", "hbc", "bundle":
		return "application/javascript"
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "webp":
		return "image/webp"
	case "gif":
		return "image/gif"
	case "svg":
		return "image/svg+xml"
	case "ttf":
		return "font/ttf"
	case "otf":
		return "font/otf"
	case "woff":
		return "font/woff"
	case "woff2":
		return "font/woff2"
	case "json":
		return "application/json"
	case "mp3":
		return "audio/mpeg"
	case "wav":
		return "audio/wav"
	case "mp4":
		return "video/mp4"
	}
	if ext != "" {
		if detected := mime.TypeByExtension("." + ext); detected != "" {
			return detected
		}
	}
	return "application/octet-stream"
}

func deterministicUpdateUUID(runtimeVersion string, releaseID string, platform string, metadataBytes []byte) string {
	h := sha256.New()
	h.Write([]byte("botvis-expo-ota-v1\n"))
	h.Write([]byte(runtimeVersion + "\n"))
	h.Write([]byte(releaseID + "\n"))
	h.Write([]byte(platform + "\n"))
	h.Write(metadataBytes)
	sum := h.Sum(nil)

	var b [16]byte
	copy(b[:], sum[:16])
	// Set UUID version 4 and RFC 4122 variant bits so expo-updates UUID validators accept it.
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80

	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		b[0:4], b[4:6], b[6:8], b[8:10], b[10:16],
	)
}

func readOptionalExpoClientConfig(releaseDir string) map[string]any {
	raw, err := os.ReadFile(filepath.Join(releaseDir, "expoConfig.json"))
	if err != nil {
		return nil
	}
	var cfg map[string]any
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil
	}
	return cfg
}

func writeExpoManifestMultipart(w http.ResponseWriter, manifest expoUpdateManifest) {
	payload, err := json.Marshal(manifest)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "failed to encode manifest"})
		return
	}
	writeExpoMultipartPart(w, "manifest", payload)
}

func writeExpoNoUpdateDirective(w http.ResponseWriter) {
	payload := []byte(`{"type":"noUpdateAvailable"}`)
	writeExpoMultipartPart(w, "directive", payload)
}

func writeExpoMultipartPart(w http.ResponseWriter, partName string, jsonBody []byte) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)

	headers := make(textproto.MIMEHeader)
	headers.Set("Content-Disposition", fmt.Sprintf(`form-data; name="%s"`, partName))
	headers.Set("Content-Type", "application/json; charset=utf-8")

	part, err := mw.CreatePart(headers)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "failed to create multipart response"})
		return
	}
	_, _ = part.Write(jsonBody)
	_ = mw.Close()

	w.Header().Set("expo-protocol-version", "1")
	w.Header().Set("expo-sfv-version", "0")
	w.Header().Set("cache-control", "private, max-age=0")
	w.Header().Set("Content-Type", fmt.Sprintf("multipart/mixed; boundary=%s", mw.Boundary()))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}
