package gateway

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"strings"
	"sync"
)

const gzipMinBytes = 1024

var gzipWriterPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

func acceptsGzip(r *http.Request) bool {
	ae := strings.ToLower(r.Header.Get("Accept-Encoding"))
	return strings.Contains(ae, "gzip")
}

func isStreamingOrUpgradeRequest(r *http.Request) bool {
	if r.Method == http.MethodHead || r.Method == http.MethodOptions {
		return true
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket") {
		return true
	}
	if strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/event-stream") {
		return true
	}
	return strings.HasSuffix(r.URL.Path, "/events/stream")
}

func isCompressibleContentType(contentType string) bool {
	ct := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	return ct == "application/json" ||
		strings.HasSuffix(ct, "+json") ||
		strings.HasPrefix(ct, "text/") ||
		ct == "application/javascript" ||
		ct == "image/svg+xml"
}

type gzipResponseWriter struct {
	http.ResponseWriter
	statusCode  int
	wroteHeader bool
	decided     bool
	compressing bool
	buf         bytes.Buffer
	gz          *gzip.Writer
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.statusCode = code
	g.wroteHeader = true
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	if g.decided {
		if g.compressing {
			return g.gz.Write(p)
		}
		return g.ResponseWriter.Write(p)
	}
	g.buf.Write(p)
	if g.buf.Len() < gzipMinBytes {
		return len(p), nil
	}
	if err := g.decideAndFlush(false); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (g *gzipResponseWriter) Flush() {
	if !g.decided {
		_ = g.decideAndFlush(false)
	}
	if g.compressing && g.gz != nil {
		_ = g.gz.Flush()
	}
	if flusher, ok := g.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return g.ResponseWriter
}

func (g *gzipResponseWriter) decideAndFlush(eof bool) error {
	if g.decided {
		return nil
	}
	g.decided = true
	if !g.wroteHeader {
		if eof && g.buf.Len() == 0 {
			return nil
		}
		g.statusCode = http.StatusOK
		g.wroteHeader = true
	}

	hdr := g.Header()
	contentType := hdr.Get("Content-Type")
	if contentType == "" && g.buf.Len() > 0 {
		contentType = http.DetectContentType(g.buf.Bytes())
	}

	shouldCompress := g.statusCode != http.StatusNoContent &&
		g.statusCode != http.StatusNotModified &&
		hdr.Get("Content-Encoding") == "" &&
		g.buf.Len() >= gzipMinBytes &&
		isCompressibleContentType(contentType)

	if shouldCompress {
		hdr.Del("Content-Length")
		hdr.Set("Content-Encoding", "gzip")
		hdr.Add("Vary", "Accept-Encoding")
		g.ResponseWriter.WriteHeader(g.statusCode)
		gz := gzipWriterPool.Get().(*gzip.Writer)
		gz.Reset(g.ResponseWriter)
		g.gz = gz
		g.compressing = true
		if g.buf.Len() > 0 {
			if _, err := gz.Write(g.buf.Bytes()); err != nil {
				return err
			}
			g.buf.Reset()
		}
		return nil
	}

	g.ResponseWriter.WriteHeader(g.statusCode)
	if g.buf.Len() > 0 {
		if _, err := g.ResponseWriter.Write(g.buf.Bytes()); err != nil {
			return err
		}
		g.buf.Reset()
	}
	return nil
}

func (g *gzipResponseWriter) Close() {
	if !g.decided {
		_ = g.decideAndFlush(true)
	}
	if g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipWriterPool.Put(g.gz)
		g.gz = nil
	}
}

func gzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !acceptsGzip(r) || isStreamingOrUpgradeRequest(r) {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponseWriter{ResponseWriter: w}
		defer gw.Close()
		next.ServeHTTP(gw, r)
	})
}
