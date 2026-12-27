package relayserver

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const catalogURL = "https://downloads.botvis.dev/ota/mobile/latest.json"
const iosID = "de39d586-6386-41cc-816b-8fff52fbf5fa"
const androidID = "d869fd90-79d0-43f9-8b0f-ea16df332644"

const iosRuntime = "0123456789abcdef0123456789abcdef01234567"
const androidRuntime = "abcdef0123456789abcdef0123456789abcdef01"

func catalogEntry(platform, runtime, id string) string {
	return fmt.Sprintf(`{"releaseId":"1.1.11","platform":"%s","manifest":{
    "id":"%s","runtimeVersion":"%s","createdAt":"2026-12-12T07:22:43.625Z",
    "launchAsset":{"key":"main","fileExtension":".bundle","contentType":"application/javascript",
      "hash":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "url":"https://downloads.botvis.dev/ota/mobile/1.1.11/1.1.11/_expo/static/js/%s/main.hbc"},
    "assets":[{"key":"logo","fileExtension":".png","contentType":"image/png",
      "hash":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "url":"https://downloads.botvis.dev/ota/mobile/1.1.11/1.1.11/assets/logo"}],
    "metadata":{},"extra":{"expoClient":{"slug":"botvis"}},"futureField":"preserve"
  }}`, platform, id, runtime, platform)
}

func testCatalog(t *testing.T) (*OTACatalog, string) {
	t.Helper()
	seed := filepath.Join(t.TempDir(), "seed.json")
	raw := `{"schemaVersion":1,"releases":[` + catalogEntry("ios", iosRuntime, iosID) + "," + catalogEntry("android", androidRuntime, androidID) + "]}"
	if err := os.WriteFile(seed, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	c, err := NewOTACatalog(catalogURL, seed)
	if err != nil {
		t.Fatal(err)
	}
	return c, raw
}

func TestOTACatalogRouting(t *testing.T) {
	c, raw := testCatalog(t)
	h := c.Handler(Config{Region: "hk"})
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		return w
	}
	status := get("/v1/mobile/updates/status")
	var s struct {
		Enabled  bool
		Region   string
		Releases []otaReleaseSummary
	}
	if err := json.Unmarshal(status.Body.Bytes(), &s); err != nil || !s.Enabled || len(s.Releases) != 2 || s.Region != "hk" || strings.Contains(status.Body.String(), "expoClient") {
		t.Fatalf("bad catalog status %s", status.Body)
	}
	for _, path := range []string{"/v1/tunnel", "/m/test", "/v1/mobile/updates/assets"} {
		if got := get(path).Code; got != 404 {
			t.Errorf("unexpected %s status %d", path, got)
		}
	}
	const path = "/v1/mobile/updates/manifest"
	for _, tc := range []struct {
		method, body string
		want         int
	}{
		{"POST", "", http.StatusMethodNotAllowed},
		{"GET", "unexpected", http.StatusRequestEntityTooLarge},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(tc.method, path, strings.NewReader(tc.body)))
		if w.Code != tc.want {
			t.Errorf("unexpected %s response %d", tc.method, w.Code)
		}
	}
	for _, query := range []string{"", "?platform=ios&runtime-version=..", "?platform=unknown&runtimeVersion=1", "?platform=android&runtimeVersion=a/b"} {
		if got := get(path + query).Code; got != 400 {
			t.Errorf("invalid %s status: %d", query, got)
		}
	}
	req := httptest.NewRequest("GET", path+"?platform=ios&runtimeVersion="+iosRuntime, nil)
	req.Header.Set("expo-expect-signature", "sig, keyid=\"main\"")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest || strings.Contains(w.Body.String(), iosID) {
		t.Errorf("expected refusal for signed manifest request, got %d", w.Code)
	}
	const secondRuntime = "9999999999999999999999999999999999999999"
	const secondID = "291744cd-0f3f-42cb-a973-4f00433a944a"
	raw = strings.Replace(raw, `"releases":[`, `"releases":[`+catalogEntry("ios", secondRuntime, secondID)+",", 1)
	if err := c.replace(strings.NewReader(raw)); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ platform, runtime, current, query, wantID string }{
		{"ios", iosRuntime, "", "", iosID},
		{"ios", secondRuntime, iosID, "", secondID},
		{"ios", secondRuntime, secondID, "", ""},
		{"android", secondRuntime, "", "", ""},
		{"", "", "", "?platform=android&runtime-version=" + androidRuntime, androidID},
		{"", "", "", "?platform=ios&runtimeVersion=" + iosRuntime, iosID},
		{"ios", androidRuntime, "", "?runtime-version=" + iosRuntime, ""},
		{"android", "1.1.11", "", "", ""},
		{"ios", strings.Repeat("1", 40), "", "", ""},
		{"ios", strings.ToUpper(iosRuntime), "", "", ""},
		{"ios", iosRuntime, strings.ToUpper(iosID), "", ""},
	} {
		req := httptest.NewRequest("GET", path+tc.query, nil)
		req.Header.Set("expo-platform", tc.platform)
		req.Header.Set("expo-runtime-version", tc.runtime)
		req.Header.Set("expo-current-update-id", tc.current)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != 200 || w.Header().Get("expo-protocol-version") != "1" {
			t.Fatalf("request %+v: %d", tc, w.Code)
		}
		part, payload := readMultipartPart(t, w.Result())
		if tc.wantID == "" {
			if part != "directive" || !bytes.Contains(payload, []byte("noUpdateAvailable")) {
				t.Errorf("expected no update for %+v", tc)
			}
		} else if part != "manifest" || !strings.Contains(raw, string(payload)) || !bytes.Contains(payload, []byte(tc.wantID)) || !bytes.Contains(payload, []byte("futureField")) {
			t.Errorf("unexpected manifest for %+v: %s", tc, payload)
		}
	}
}

type catalogTransport func(*http.Request) (*http.Response, error)

func (f catalogTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestOTACatalogBeforeFirstRefresh(t *testing.T) {
	c, err := NewOTACatalog(catalogURL, "")
	if err != nil {
		t.Fatal(err)
	}
	h := c.Handler(Config{})
	status := httptest.NewRecorder()
	h.ServeHTTP(status, httptest.NewRequest("GET", "/v1/mobile/updates/status", nil))
	if !strings.Contains(status.Body.String(), `"enabled":false`) || !strings.Contains(status.Body.String(), `"releases":[]`) {
		t.Fatalf("unexpected status before first refresh: %s", status.Body)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/v1/mobile/updates/manifest?platform=ios&runtimeVersion="+iosRuntime, nil))
	if part, payload := readMultipartPart(t, w.Result()); part != "directive" || !bytes.Contains(payload, []byte("noUpdateAvailable")) {
		t.Fatal("expected no update before first refresh")
	}
}

func TestOTACatalogRefresh(t *testing.T) {
	for _, source := range []string{"", "http://downloads.botvis.dev/ota/mobile/latest.json", "https://example.com/ota/mobile/latest.json"} {
		if _, err := NewOTACatalog(source, ""); err == nil {
			t.Errorf("accepted %s", source)
		}
	}
	c, seed := testCatalog(t)
	h := c.Handler(Config{})
	var body string
	status := 200
	c.client.Transport = catalogTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() != catalogURL {
			t.Fatalf("unexpected remote target")
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{"Location": {"https://example.org"}}}, nil
	})
	current := func() string {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/v1/mobile/updates/status", nil))
		return w.Body.String()
	}
	baseline := current()
	for _, invalid := range []struct {
		code int
		raw  string
	}{
		{302, seed}, {503, seed}, {200, "{}"}, {200, seed + " extra"},
		{200, strings.Repeat(" ", 2<<20) + seed},
		{200, strings.Replace(seed, `"schemaVersion":1`, `"schemaVersion":2`, 1)},
		{200, strings.Replace(seed, ","+catalogEntry("android", androidRuntime, androidID), "", 1)},
		{200, strings.Replace(seed, catalogEntry("android", androidRuntime, androidID), catalogEntry("ios", androidRuntime, androidID), 1)},
		{200, strings.Replace(seed, `"releases":[`, `"releases":[`+catalogEntry("ios", iosRuntime, androidID)+",", 1)},
		{200, strings.Replace(seed, androidRuntime, "..", 1)},
		{200, strings.Replace(seed, androidRuntime, "1.1.11", 1)},
		{200, strings.Replace(seed, androidRuntime, strings.ToUpper(androidRuntime), 1)},
		{200, strings.Replace(seed, "1.1.11/1.1.11/", "1.1.11/1.1.10/", 1)},
		{200, strings.Replace(seed, "/js/ios/", "/js/android/", 1)},
		{200, strings.Replace(seed, ".bundle", ".hbc", 1)},
		{200, strings.Replace(seed, androidID, "bad-id", 1)},
		{200, strings.Replace(seed, "downloads.botvis.dev/", "downloads.botvis.dev.example/", 1)},
		{200, strings.Replace(seed, "assets/logo", "../secret", 1)},
		{200, strings.Replace(seed, "AAAA", "!", 1)},
		{200, strings.Replace(seed, catalogEntry("android", androidRuntime, androidID), catalogEntry("ios", iosRuntime, iosID), 1)},
	} {
		status, body = invalid.code, invalid.raw
		if err := c.Refresh(context.Background()); err == nil {
			t.Errorf("accepted status %d %.140s", status, body)
		}
		if got := current(); got != baseline {
			t.Fatalf("failed refresh replaced seed: %s", got)
		}
	}
	body = strings.ReplaceAll(seed, "1.1.11", "1.1.12")
	if err := c.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(current(), "1.1.12") {
		t.Fatal("new release not selected")
	}
}
