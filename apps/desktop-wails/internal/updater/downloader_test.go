package updater

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func parseTestRangeHeader(raw string, total int64) (int64, int64, bool) {
	if !strings.HasPrefix(raw, "bytes=") {
		return 0, 0, false
	}
	spec := strings.TrimPrefix(raw, "bytes=")
	startStr, endStr, ok := strings.Cut(spec, "-")
	if !ok {
		return 0, 0, false
	}
	start, err := strconv.ParseInt(startStr, 10, 64)
	if err != nil || start < 0 || start >= total {
		return 0, 0, false
	}
	if endStr == "" {
		return start, total - 1, true
	}
	end, err := strconv.ParseInt(endStr, 10, 64)
	if err != nil || end < start {
		return 0, 0, false
	}
	if end >= total {
		end = total - 1
	}
	return start, end, true
}

func makeDeterministicPayload(size int) ([]byte, string) {
	buf := make([]byte, size)
	for i := range buf {
		buf[i] = byte((i*31 + 17) & 0xff)
	}
	sum := sha256.Sum256(buf)
	return buf, hex.EncodeToString(sum[:])
}

func TestParseContentRange(t *testing.T) {
	cases := []struct {
		header    string
		wantStart int64
		wantEnd   int64
		wantTotal int64
		wantOK    bool
	}{
		{"bytes 0-99/100", 0, 99, 100, true},
		{"bytes 50-99/*", 50, 99, -1, true},
		{"BYTES 10-20/30", 10, 20, 30, true},
		{"", 0, 0, 0, false},
		{"items 0-9/10", 0, 0, 0, false},
		{"bytes 20-10/30", 0, 0, 0, false},
		{"bytes 0-100/100", 0, 0, 0, false},
		{"bytes */100", 0, 0, 0, false},
	}

	for _, tc := range cases {
		s, e, total, ok := parseContentRange(tc.header)
		if ok != tc.wantOK || s != tc.wantStart || e != tc.wantEnd || total != tc.wantTotal {
			t.Errorf("parseContentRange(%q) = (%d, %d, %d, %v), want (%d, %d, %d, %v)",
				tc.header, s, e, total, ok, tc.wantStart, tc.wantEnd, tc.wantTotal, tc.wantOK)
		}
	}
}

func TestDownloadParallelRangedChunksAndSHA256(t *testing.T) {
	payload, shaHex := makeDeterministicPayload(160*1024 + 321) // ~160 KiB, non-aligned tail chunk
	const chunkSize = 32 * 1024

	var inFlight atomic.Int32
	var maxInFlight atomic.Int32
	var rangeRequests atomic.Int32
	barrier := make(chan struct{})
	var barrierOnce sync.Once

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "1.1.25",
				LatestVersion:   "1.1.26",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis-1.1.26-darwin-arm64.dmg",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Format:   "dmg",
					Filename: "Botvis-1.1.26-darwin-arm64.dmg",
				},
			})
		case "/Botvis-1.1.26-darwin-arm64.dmg":
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("ETag", `"v1126-etag"`)
			if r.Method == http.MethodHead {
				w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
				w.WriteHeader(http.StatusOK)
				return
			}
			start, end, ok := parseTestRangeHeader(r.Header.Get("Range"), int64(len(payload)))
			if !ok {
				http.Error(w, "missing range", http.StatusBadRequest)
				return
			}
			rangeRequests.Add(1)
			cur := inFlight.Add(1)
			for {
				prev := maxInFlight.Load()
				if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
					break
				}
			}
			if cur >= 2 {
				barrierOnce.Do(func() { close(barrier) })
			} else {
				select {
				case <-barrier:
				case <-time.After(2 * time.Second):
				}
			}
			defer inFlight.Add(-1)

			part := payload[start : end+1]
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
			w.Header().Set("Content-Length", strconv.Itoa(len(part)))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(part)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:          srv.URL,
		CurrentVersion:      "1.1.25",
		StateDir:            stateDir,
		Platform:            "darwin",
		Arch:                "arm64",
		AutoUpdateDisabled:  &autoDisabled,
		DownloadConcurrency: 4,
		DownloadChunkSize:   chunkSize,
	})
	mgr.chunkRetryDelay = 0

	if res := mgr.CheckForUpdate(context.Background()); !res.Checked || res.State.Status != "available" {
		t.Fatalf("expected available, got %+v", res)
	}
	dlRes := mgr.DownloadUpdate(context.Background())
	if !dlRes.Accepted || !dlRes.Completed || dlRes.State.Status != "downloaded" {
		t.Fatalf("expected downloaded, got %+v", dlRes)
	}
	if maxInFlight.Load() < 2 {
		t.Fatalf("expected concurrent range downloads (maxInFlight >= 2), got %d", maxInFlight.Load())
	}
	if rangeRequests.Load() != 6 {
		t.Fatalf("expected 6 ranged chunk requests, got %d", rangeRequests.Load())
	}

	finalPath := filepath.Join(stateDir, "updates", "1.1.26", "Botvis-1.1.26-darwin-arm64.dmg")
	got, err := os.ReadFile(finalPath)
	if err != nil {
		t.Fatalf("read final file: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("reassembled payload mismatch")
	}
	if _, err := os.Stat(finalPath + ".part"); !os.IsNotExist(err) {
		t.Fatalf("expected .part removed after finalize")
	}
	if _, err := os.Stat(downloadStatePath(finalPath + ".part")); !os.IsNotExist(err) {
		t.Fatalf("expected .part.state.json removed after finalize")
	}
}

func TestDownloadParallelResumesCompletedChunksAfterFailure(t *testing.T) {
	const chunkSize = 32 * 1024
	payload, shaHex := makeDeterministicPayload(chunkSize * 4) // 4 exact chunks

	var failChunk2 atomic.Bool
	failChunk2.Store(true)

	var mu sync.Mutex
	var requestedPhase int // 1 = first attempt, 2 = resume attempt
	requestedPhase = 1
	phase2Chunks := map[int64]int{}

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "1.1.25",
				LatestVersion:   "1.1.26",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis.dmg",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis.dmg",
				},
			})
		case "/Botvis.dmg":
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("ETag", `"resume-etag"`)
			if r.Method == http.MethodHead {
				w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
				w.WriteHeader(http.StatusOK)
				return
			}
			start, end, ok := parseTestRangeHeader(r.Header.Get("Range"), int64(len(payload)))
			if !ok {
				http.Error(w, "bad range", http.StatusBadRequest)
				return
			}
			chunkIdx := start / chunkSize
			mu.Lock()
			if requestedPhase == 2 {
				phase2Chunks[chunkIdx]++
			}
			mu.Unlock()

			if chunkIdx == 2 && failChunk2.Load() {
				http.Error(w, "temporary upstream 503", http.StatusServiceUnavailable)
				return
			}
			part := payload[start : end+1]
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
			w.Header().Set("Content-Length", strconv.Itoa(len(part)))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(part)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:          srv.URL,
		CurrentVersion:      "1.1.25",
		StateDir:            stateDir,
		AutoUpdateDisabled:  &autoDisabled,
		DownloadConcurrency: 2,
		DownloadChunkSize:   chunkSize,
	})
	mgr.chunkRetryDelay = 0

	mgr.CheckForUpdate(context.Background())

	// First attempt fails on chunk 2, preserving already completed chunks on disk.
	firstRes := mgr.DownloadUpdate(context.Background())
	if firstRes.Completed || firstRes.State.Status != "error" || !firstRes.State.CanRetry {
		t.Fatalf("expected retryable download error on first attempt, got %+v", firstRes)
	}
	partPath := filepath.Join(stateDir, "updates", "1.1.26", "Botvis.dmg.part")
	if _, err := os.Stat(partPath); err != nil {
		t.Fatalf("expected .part file kept for resume, got err=%v", err)
	}
	savedState, err := loadDownloadResumeState(downloadStatePath(partPath))
	if err != nil {
		t.Fatalf("expected resume state persisted: %v", err)
	}
	if !savedState.Completed[0] || savedState.Completed[2] {
		t.Fatalf("expected chunk 0 completed and chunk 2 incomplete, got %+v", savedState.Completed)
	}

	// Second attempt resumes without re-downloading already completed chunks.
	failChunk2.Store(false)
	mu.Lock()
	requestedPhase = 2
	mu.Unlock()

	secondRes := mgr.DownloadUpdate(context.Background())
	if !secondRes.Completed || secondRes.State.Status != "downloaded" {
		t.Fatalf("expected resumed download to succeed, got %+v", secondRes)
	}

	mu.Lock()
	defer mu.Unlock()
	if phase2Chunks[0] != 0 {
		t.Fatalf("expected already-completed chunk 0 to be skipped on resume, got requests=%+v", phase2Chunks)
	}
	if phase2Chunks[2] != 1 {
		t.Fatalf("expected incomplete chunk 2 to be requested once on resume, got requests=%+v", phase2Chunks)
	}

	finalBytes, err := os.ReadFile(filepath.Join(stateDir, "updates", "1.1.26", "Botvis.dmg"))
	if err != nil {
		t.Fatalf("read resumed final file: %v", err)
	}
	if !bytes.Equal(finalBytes, payload) {
		t.Fatalf("resumed payload mismatch")
	}
}

func TestDownloadParallelFallsBackToSingleStreamWhenRangeIgnored(t *testing.T) {
	const chunkSize = 16 * 1024
	payload, shaHex := makeDeterministicPayload(chunkSize * 3)

	var fullGetCount atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "1.1.25",
				LatestVersion:   "1.1.26",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis.dmg",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis.dmg",
				},
			})
		case "/Botvis.dmg":
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			if r.Method == http.MethodHead {
				w.WriteHeader(http.StatusOK)
				return
			}
			// Intentionally ignore Range and return 200 OK.
			if r.Header.Get("Range") == "" {
				fullGetCount.Add(1)
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(payload)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:          srv.URL,
		CurrentVersion:      "1.1.25",
		StateDir:            t.TempDir(),
		AutoUpdateDisabled:  &autoDisabled,
		DownloadConcurrency: 3,
		DownloadChunkSize:   chunkSize,
	})
	mgr.chunkRetryDelay = 0

	mgr.CheckForUpdate(context.Background())
	res := mgr.DownloadUpdate(context.Background())
	if !res.Completed || res.State.Status != "downloaded" {
		t.Fatalf("expected fallback single-stream download to succeed, got %+v", res)
	}
	if fullGetCount.Load() != 1 {
		t.Fatalf("expected single fallback GET without Range header, got %d", fullGetCount.Load())
	}
}

func TestDownloadSingleStreamResumesWithRangeHeader(t *testing.T) {
	payload, shaHex := makeDeterministicPayload(64 * 1024)
	splitAt := 24 * 1024

	var attempt atomic.Int32
	var gotResumeRange atomic.Value

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "1.1.25",
				LatestVersion:   "1.1.26",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis.dmg",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis.dmg",
				},
			})
		case "/Botvis.dmg":
			n := attempt.Add(1)
			w.Header().Set("ETag", `"single-etag"`)
			if n == 1 {
				// Advertise full Content-Length then drop connection mid-stream via Hijack.
				w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write(payload[:splitAt])
				if fl, ok := w.(http.Flusher); ok {
					fl.Flush()
				}
				if hj, ok := w.(http.Hijacker); ok {
					if conn, _, err := hj.Hijack(); err == nil {
						_ = conn.Close()
					}
				}
				return
			}
			gotResumeRange.Store(r.Header.Get("Range"))
			start, end, ok := parseTestRangeHeader(r.Header.Get("Range"), int64(len(payload)))
			if !ok {
				http.Error(w, "expected range resume", http.StatusBadRequest)
				return
			}
			rem := payload[start : end+1]
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
			w.Header().Set("Content-Length", strconv.Itoa(len(rem)))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(rem)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:          srv.URL,
		CurrentVersion:      "1.1.25",
		StateDir:            stateDir,
		AutoUpdateDisabled:  &autoDisabled,
		DownloadConcurrency: 1,
	})

	mgr.CheckForUpdate(context.Background())

	firstRes := mgr.DownloadUpdate(context.Background())
	if firstRes.Completed || firstRes.State.Status != "error" || !firstRes.State.CanRetry {
		t.Fatalf("expected interrupted download error on first attempt, got %+v", firstRes)
	}

	secondRes := mgr.DownloadUpdate(context.Background())
	if !secondRes.Completed || secondRes.State.Status != "downloaded" {
		t.Fatalf("expected single-stream resume to succeed, got %+v", secondRes)
	}
	wantRange := fmt.Sprintf("bytes=%d-", splitAt)
	if got, _ := gotResumeRange.Load().(string); got != wantRange {
		t.Fatalf("expected Range %q on resume, got %q", wantRange, got)
	}
	finalBytes, err := os.ReadFile(filepath.Join(stateDir, "updates", "1.1.26", "Botvis.dmg"))
	if err != nil {
		t.Fatalf("read final file: %v", err)
	}
	if !bytes.Equal(finalBytes, payload) {
		t.Fatalf("resumed single-stream payload mismatch")
	}
}

func TestDownloadIdleTimeoutCancelsStalledStreamWithoutKillingActiveStream(t *testing.T) {
	t.Run("cancels stalled stream after idle timeout", func(t *testing.T) {
		var srv *httptest.Server
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/v1/updates/latest" {
				_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
					UpdateAvailable: true,
					CurrentVersion:  "1.1.25",
					LatestVersion:   "1.1.26",
					Channel:         "latest",
					Artifact: &Artifact{
						URL:      srv.URL + "/stalled.dmg",
						Size:     1024,
						Filename: "stalled.dmg",
					},
				})
				return
			}
			w.Header().Set("Content-Length", "1024")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("partial"))
			if fl, ok := w.(http.Flusher); ok {
				fl.Flush()
			}
			// Stall until the client cancels due to idle timeout.
			<-r.Context().Done()
		}))
		defer srv.Close()

		autoDisabled := false
		mgr := NewManager(Options{
			BackendURL:          srv.URL,
			CurrentVersion:      "1.1.25",
			StateDir:            t.TempDir(),
			AutoUpdateDisabled:  &autoDisabled,
			DownloadConcurrency: 1,
			DownloadIdleTimeout: 80 * time.Millisecond,
		})

		mgr.CheckForUpdate(context.Background())
		res := mgr.DownloadUpdate(context.Background())
		if res.Completed || res.State.Status != "error" || !res.State.CanRetry {
			t.Fatalf("expected retryable stall error, got %+v", res)
		}
		if res.State.Message == nil || !strings.Contains(*res.State.Message, "stalled") {
			t.Fatalf("expected stall message, got %v", res.State.Message)
		}
	})

	t.Run("keeps active slow stream alive beyond idle timeout total duration", func(t *testing.T) {
		payload, shaHex := makeDeterministicPayload(6 * 1024)
		var srv *httptest.Server
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/v1/updates/latest" {
				_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
					UpdateAvailable: true,
					CurrentVersion:  "1.1.25",
					LatestVersion:   "1.1.26",
					Channel:         "latest",
					Artifact: &Artifact{
						URL:      srv.URL + "/slow-active.dmg",
						SHA256:   shaHex,
						Size:     int64(len(payload)),
						Filename: "slow-active.dmg",
					},
				})
				return
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			w.WriteHeader(http.StatusOK)
			// 6 chunks x 25ms = ~150ms total (> 80ms idle timeout), each gap well under 80ms.
			ticker := time.NewTicker(25 * time.Millisecond)
			defer ticker.Stop()
			for i := 0; i < 6; i++ {
				if i > 0 {
					select {
					case <-r.Context().Done():
						return
					case <-ticker.C:
					}
				}
				_, _ = w.Write(payload[i*1024 : (i+1)*1024])
				if fl, ok := w.(http.Flusher); ok {
					fl.Flush()
				}
			}
		}))
		defer srv.Close()

		autoDisabled := false
		mgr := NewManager(Options{
			BackendURL:          srv.URL,
			CurrentVersion:      "1.1.25",
			StateDir:            t.TempDir(),
			AutoUpdateDisabled:  &autoDisabled,
			DownloadConcurrency: 1,
			DownloadIdleTimeout: 80 * time.Millisecond,
		})

		mgr.CheckForUpdate(context.Background())
		res := mgr.DownloadUpdate(context.Background())
		if !res.Completed || res.State.Status != "downloaded" {
			t.Fatalf("expected active slow stream to complete beyond idle timeout total duration, got %+v", res)
		}
	})
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestUpdaterDownloadTransportForcesHTTP1AndSeparatesProxy(t *testing.T) {
	// Exercise an HTTP/2-capable TLS server so we verify ALPN actually negotiates HTTP/1.1
	// even when http.DefaultTransport has previously served HTTP/2 requests (whose cloned
	// TLSClientConfig.NextProtos otherwise still advertises "h2").
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(r.Proto))
	}))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()

	// Warm a base transport with HTTP/2 to simulate DefaultTransport after normal app traffic.
	h2Client := srv.Client()
	h2Resp, err := h2Client.Get(srv.URL)
	if err != nil {
		t.Fatalf("h2 warmup failed: %v", err)
	}
	_, _ = io.Copy(io.Discard, h2Resp.Body)
	_ = h2Resp.Body.Close()

	proxied := newUpdaterDownloadTransport(true)
	if proxied.ForceAttemptHTTP2 {
		t.Fatalf("expected proxied download transport to disable HTTP/2")
	}
	if proxied.TLSNextProto == nil || len(proxied.TLSNextProto) != 0 {
		t.Fatalf("expected proxied download transport to disable TLS ALPN HTTP/2")
	}
	if proxied.TLSClientConfig == nil || len(proxied.TLSClientConfig.NextProtos) != 1 || proxied.TLSClientConfig.NextProtos[0] != "http/1.1" {
		t.Fatalf("expected proxied download transport to pin TLS ALPN to http/1.1, got %+v", proxied.TLSClientConfig)
	}
	if proxied.Proxy == nil {
		t.Fatalf("expected proxied download transport to configure Proxy resolver")
	}

	direct := newUpdaterDownloadTransport(false)
	if direct.ForceAttemptHTTP2 {
		t.Fatalf("expected direct download transport to disable HTTP/2")
	}
	if direct.TLSNextProto == nil || len(direct.TLSNextProto) != 0 {
		t.Fatalf("expected direct download transport to disable TLS ALPN HTTP/2")
	}
	if direct.TLSClientConfig == nil || len(direct.TLSClientConfig.NextProtos) != 1 || direct.TLSClientConfig.NextProtos[0] != "http/1.1" {
		t.Fatalf("expected direct download transport to pin TLS ALPN to http/1.1, got %+v", direct.TLSClientConfig)
	}
	if direct.Proxy != nil {
		t.Fatalf("expected direct download transport to bypass proxy (Proxy == nil)")
	}

	// Verify real TLS handshake against the HTTP/2 server succeeds over HTTP/1.1 (no SETTINGS frame error).
	direct.TLSClientConfig.RootCAs = srv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	resp, err := (&http.Client{Transport: direct}).Get(srv.URL)
	if err != nil {
		t.Fatalf("expected download transport to negotiate HTTP/1.1 against HTTP/2 TLS server, got: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.Proto != "HTTP/1.1" || string(body) != "HTTP/1.1" {
		t.Fatalf("expected HTTP/1.1 negotiation, got resp.Proto=%q body=%q", resp.Proto, string(body))
	}
}

func TestDownloadFallsBackToDirectOnProxyFailureAndResumesChunks(t *testing.T) {
	const chunkSize = 32 * 1024
	payload, shaHex := makeDeterministicPayload(chunkSize * 4)

	var directChunksMu sync.Mutex
	directChunkRequests := map[int64]int{}
	var proxyRequests atomic.Int32

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "2.0.5",
				LatestVersion:   "2.0.6",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis-2.0.6.dmg",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis-2.0.6.dmg",
				},
			})
		case "/Botvis-2.0.6.dmg":
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("ETag", `"v206-etag"`)
			if r.Method == http.MethodHead {
				w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
				w.WriteHeader(http.StatusOK)
				return
			}
			start, end, ok := parseTestRangeHeader(r.Header.Get("Range"), int64(len(payload)))
			if !ok {
				http.Error(w, "bad range", http.StatusBadRequest)
				return
			}
			chunkIdx := start / chunkSize
			if r.Header.Get("X-Test-Route") == "direct" {
				directChunksMu.Lock()
				directChunkRequests[chunkIdx]++
				directChunksMu.Unlock()
			}
			part := payload[start : end+1]
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
			w.Header().Set("Content-Length", strconv.Itoa(len(part)))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(part)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// Simulated flaky proxy client: allows HEAD and chunks 0..1, fails chunks >= 2.
	// With 2 workers, chunk 2 is only dequeued after at least one worker has finished
	// and persisted chunk 0 or 1 to .part.state.json.
	proxyClient := &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			proxyRequests.Add(1)
			if req.Method == http.MethodGet {
				if start, _, ok := parseTestRangeHeader(req.Header.Get("Range"), int64(len(payload))); ok && start/chunkSize >= 2 {
					return nil, errors.New("simulated proxy tunnel reset")
				}
			}
			return http.DefaultTransport.RoundTrip(req)
		}),
	}
	directClient := &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			cloned := req.Clone(req.Context())
			cloned.Header.Set("X-Test-Route", "direct")
			return http.DefaultTransport.RoundTrip(cloned)
		}),
	}

	stateDir := t.TempDir()
	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:           srv.URL,
		CurrentVersion:       "2.0.5",
		StateDir:             stateDir,
		AutoUpdateDisabled:   &autoDisabled,
		DownloadClient:       proxyClient,
		DirectDownloadClient: directClient,
		DownloadConcurrency:  1,
		DownloadChunkSize:    chunkSize,
	})
	mgr.downloadConcurrency = 2
	mgr.chunkRetryDelay = 0

	subCh, unsub := mgr.Subscribe()
	defer unsub()

	var obsMu sync.Mutex
	var sawFallbackDirect bool
	var sawRetrying bool
	var sawByteProgress bool
	doneSub := make(chan struct{})
	go func() {
		defer close(doneSub)
		for st := range subCh {
			obsMu.Lock()
			if st.Status == "downloading" {
				if st.DownloadPhase != nil && *st.DownloadPhase == downloadPhaseFallbackDirect {
					sawFallbackDirect = true
				}
				if st.DownloadPhase != nil && *st.DownloadPhase == downloadPhaseRetrying {
					sawRetrying = true
				}
				if st.DownloadedBytes != nil && *st.DownloadedBytes > 0 && st.DownloadTotalBytes != nil && *st.DownloadTotalBytes == int64(len(payload)) {
					sawByteProgress = true
				}
			}
			obsMu.Unlock()
		}
	}()

	mgr.CheckForUpdate(context.Background())
	res := mgr.DownloadUpdate(context.Background())
	unsub()
	<-doneSub

	if !res.Completed || res.State.Status != "downloaded" {
		t.Fatalf("expected direct fallback download to succeed, got %+v", res)
	}
	if res.State.DownloadPhase != nil || res.State.DownloadedBytes != nil || res.State.DownloadTotalBytes != nil || res.State.DownloadBytesPerSecond != nil {
		t.Fatalf("expected progress details cleared after completion, got %+v", res.State)
	}
	if proxyRequests.Load() == 0 {
		t.Fatalf("expected primary proxy client to be attempted first")
	}

	directChunksMu.Lock()
	if directChunkRequests[0] != 0 && directChunkRequests[1] != 0 {
		t.Fatalf("expected direct fallback to reuse already-completed chunk(s), got direct requests=%+v", directChunkRequests)
	}
	if directChunkRequests[2] != 1 || directChunkRequests[3] != 1 {
		t.Fatalf("expected direct fallback to download remaining chunks 2..3, got direct requests=%+v", directChunkRequests)
	}
	directChunksMu.Unlock()

	obsMu.Lock()
	defer obsMu.Unlock()
	if !sawFallbackDirect {
		t.Fatalf("expected subscribers to observe fallback_direct download phase")
	}
	if !sawRetrying {
		t.Fatalf("expected subscribers to observe retrying download phase on chunk retry")
	}
	if !sawByteProgress {
		t.Fatalf("expected subscribers to observe downloadedBytes and downloadTotalBytes")
	}

	finalBytes, err := os.ReadFile(filepath.Join(stateDir, "updates", "2.0.6", "Botvis-2.0.6.dmg"))
	if err != nil {
		t.Fatalf("read final file: %v", err)
	}
	if !bytes.Equal(finalBytes, payload) {
		t.Fatalf("direct fallback payload mismatch")
	}
}

func TestDownloadFallsBackToDirectWhenProxyThroughputTooSlow(t *testing.T) {
	const chunkSize = 32 * 1024
	payload, shaHex := makeDeterministicPayload(chunkSize * 3)

	var directHits atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "2.0.5",
				LatestVersion:   "2.0.6",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis.dmg",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis.dmg",
				},
			})
		case "/Botvis.dmg":
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("ETag", `"slow-proxy-etag"`)
			if r.Method == http.MethodHead {
				w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
				w.WriteHeader(http.StatusOK)
				return
			}
			start, end, ok := parseTestRangeHeader(r.Header.Get("Range"), int64(len(payload)))
			if !ok {
				http.Error(w, "bad range", http.StatusBadRequest)
				return
			}
			part := payload[start : end+1]
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
			w.Header().Set("Content-Length", strconv.Itoa(len(part)))
			w.WriteHeader(http.StatusPartialContent)

			if r.Header.Get("X-Test-Route") == "proxy" {
				// Trickle a tiny burst then stall well below min throughput threshold.
				_, _ = w.Write(part[:256])
				if fl, ok := w.(http.Flusher); ok {
					fl.Flush()
				}
				<-r.Context().Done()
				return
			}
			directHits.Add(1)
			_, _ = w.Write(part)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	proxyClient := &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			cloned := req.Clone(req.Context())
			cloned.Header.Set("X-Test-Route", "proxy")
			return http.DefaultTransport.RoundTrip(cloned)
		}),
	}
	directClient := &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			cloned := req.Clone(req.Context())
			cloned.Header.Set("X-Test-Route", "direct")
			return http.DefaultTransport.RoundTrip(cloned)
		}),
	}

	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:                  srv.URL,
		CurrentVersion:              "2.0.5",
		StateDir:                    t.TempDir(),
		AutoUpdateDisabled:          &autoDisabled,
		DownloadClient:              proxyClient,
		DirectDownloadClient:        directClient,
		DownloadConcurrency:         2,
		DownloadChunkSize:           chunkSize,
		DownloadIdleTimeout:         5 * time.Second,
		DownloadSlowFallbackGrace:   100 * time.Millisecond,
		DownloadMinProxyBytesPerSec: 256 * 1024,
	})
	mgr.chunkRetryDelay = 0

	mgr.CheckForUpdate(context.Background())
	res := mgr.DownloadUpdate(context.Background())
	if !res.Completed || res.State.Status != "downloaded" {
		t.Fatalf("expected slow proxy to fall back to direct and succeed, got %+v", res)
	}
	if directHits.Load() < 3 {
		t.Fatalf("expected direct client to complete all 3 chunks, got %d hits", directHits.Load())
	}
}

func TestDownloadSlowProxyFallsBackToProxyWhenDirectUnreachable(t *testing.T) {
	payload, shaHex := makeDeterministicPayload(4 * 1024)

	var proxyAttempts atomic.Int32
	var directAttempts atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/updates/latest":
			_ = json.NewEncoder(w).Encode(LatestReleaseResponse{
				UpdateAvailable: true,
				CurrentVersion:  "2.0.5",
				LatestVersion:   "2.0.6",
				Channel:         "latest",
				Artifact: &Artifact{
					URL:      srv.URL + "/Botvis.dmg",
					SHA256:   shaHex,
					Size:     int64(len(payload)),
					Filename: "Botvis.dmg",
				},
			})
		case "/Botvis.dmg":
			attempt := proxyAttempts.Add(1)
			w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			w.WriteHeader(http.StatusOK)
			if attempt == 1 {
				// First attempt is slow enough to trigger slow-proxy fallback.
				_, _ = w.Write(payload[:128])
				if fl, ok := w.(http.Flusher); ok {
					fl.Flush()
				}
				<-r.Context().Done()
				return
			}
			// Second attempt (retry via proxy without slow cutoff) succeeds even if slow.
			time.Sleep(120 * time.Millisecond)
			_, _ = w.Write(payload)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	directClient := &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			directAttempts.Add(1)
			return nil, errors.New("direct connection blocked by firewall")
		}),
	}

	autoDisabled := false
	mgr := NewManager(Options{
		BackendURL:                  srv.URL,
		CurrentVersion:              "2.0.5",
		StateDir:                    t.TempDir(),
		AutoUpdateDisabled:          &autoDisabled,
		DownloadClient:              &http.Client{},
		DirectDownloadClient:        directClient,
		ProxyResolver:               func(*http.Request) (*url.URL, error) { return url.Parse("http://127.0.0.1:7890") },
		DownloadConcurrency:         1,
		DownloadIdleTimeout:         5 * time.Second,
		DownloadSlowFallbackGrace:   80 * time.Millisecond,
		DownloadMinProxyBytesPerSec: 1024 * 1024,
	})

	mgr.CheckForUpdate(context.Background())
	res := mgr.DownloadUpdate(context.Background())
	if !res.Completed || res.State.Status != "downloaded" {
		t.Fatalf("expected proxy retry without slow cutoff to succeed when direct is unreachable, got %+v", res)
	}
	if directAttempts.Load() == 0 {
		t.Fatalf("expected direct fallback to be attempted")
	}
	if proxyAttempts.Load() != 2 {
		t.Fatalf("expected 2 proxy attempts (initial + post-direct fallback), got %d", proxyAttempts.Load())
	}
}

func TestDownloadProgressTrackerReportsRewindRetryAndRecovery(t *testing.T) {
	var snapshots []downloadProgressSnapshot
	tracker := newDownloadProgressTracker(1000, 0, time.Now, func(s downloadProgressSnapshot) {
		snapshots = append(snapshots, s)
	})

	tracker.report(250, true)
	tracker.setPhase(downloadPhaseRetrying, 100)
	tracker.report(150, true)

	if len(snapshots) != 3 {
		t.Fatalf("expected 3 snapshots, got %d: %+v", len(snapshots), snapshots)
	}
	if snapshots[0].percent != 25 || snapshots[0].downloaded != 250 || snapshots[0].phase != downloadPhaseDownloading {
		t.Fatalf("unexpected initial snapshot: %+v", snapshots[0])
	}
	// Percent stays monotonic (25%) while downloaded bytes & retrying phase reflect the rewind transparently.
	if snapshots[1].percent != 25 || snapshots[1].downloaded != 100 || snapshots[1].phase != downloadPhaseRetrying || snapshots[1].bytesPerSecond != 0 {
		t.Fatalf("unexpected retrying snapshot: %+v", snapshots[1])
	}
	// Once bytes advance past the retry baseline, phase recovers to downloading.
	if snapshots[2].downloaded != 150 || snapshots[2].phase != downloadPhaseDownloading {
		t.Fatalf("unexpected recovery snapshot: %+v", snapshots[2])
	}
}
