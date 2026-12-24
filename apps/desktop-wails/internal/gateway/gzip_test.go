package gateway

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGzipMiddlewareCompressesLargeJSONAndSkipsSmallOrUnsupported(t *testing.T) {
	largeBody := `{"items":[` + strings.Repeat(`{"name":"botvis-project-entry","status":"active"},`, 80) + `{"name":"last"}]}`
	smallBody := `{"ok":true}`

	mux := http.NewServeMux()
	mux.HandleFunc("GET /large", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write([]byte(largeBody))
	})
	mux.HandleFunc("GET /small", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write([]byte(smallBody))
	})
	mux.HandleFunc("GET /events/stream", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(strings.Repeat("data: ping\n\n", 150)))
	})
	handler := gzipMiddleware(mux)

	// 1. Large JSON with Accept-Encoding: gzip -> compressed.
	req := httptest.NewRequest(http.MethodGet, "/large", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", rec.Header().Get("Content-Encoding"))
	}
	if rec.Body.Len() >= len(largeBody)/2 {
		t.Fatalf("expected strong gzip compression: raw=%d gz=%d", len(largeBody), rec.Body.Len())
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	decoded, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil || string(decoded) != largeBody {
		t.Fatalf("gunzipped body mismatch: err=%v len=%d", err, len(decoded))
	}

	// 2. Small JSON -> left uncompressed.
	smallReq := httptest.NewRequest(http.MethodGet, "/small", nil)
	smallReq.Header.Set("Accept-Encoding", "gzip")
	smallRec := httptest.NewRecorder()
	handler.ServeHTTP(smallRec, smallReq)
	if smallRec.Header().Get("Content-Encoding") != "" || smallRec.Body.String() != smallBody {
		t.Fatalf("expected uncompressed small response, got encoding=%q body=%q", smallRec.Header().Get("Content-Encoding"), smallRec.Body.String())
	}

	// 3. SSE endpoint -> bypassed even when client sends Accept-Encoding: gzip.
	sseReq := httptest.NewRequest(http.MethodGet, "/events/stream", nil)
	sseReq.Header.Set("Accept-Encoding", "gzip")
	sseRec := httptest.NewRecorder()
	handler.ServeHTTP(sseRec, sseReq)
	if sseRec.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected SSE to bypass gzip, got encoding=%q", sseRec.Header().Get("Content-Encoding"))
	}
}
