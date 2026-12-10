package shell

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	providerAuthCallbackMaxURLLen = 16_384
	providerAuthCallbackTimeout   = 15 * time.Minute
)

var (
	errInvalidProviderAuthURL      = errors.New("invalid provider sign-in authorization URL")
	errProviderAuthCallbackCancel  = errors.New("provider sign-in callback cancelled")
	errProviderAuthCallbackTimeout = errors.New("provider sign-in callback timed out")
)

type parsedProviderAuthRequest struct {
	authorizationURL string
	listenAddr       string
	expectedOrigin   string
	expectedPath     string
	expectedState    string
}

type providerAuthCallbackSession struct {
	authorizationURL string
	cancel           context.CancelFunc
	server           *http.Server
	done             chan struct{}
}

func parseProviderAuthRequest(rawAuthURL string) (parsedProviderAuthRequest, error) {
	trimmed := strings.TrimSpace(rawAuthURL)
	if trimmed == "" || len(trimmed) > providerAuthCallbackMaxURLLen {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.User != nil || parsed.Fragment != "" {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && !(scheme == "http" && isLoopbackHost(parsed.Hostname())) {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}
	if parsed.Host == "" {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}

	query := parsed.Query()
	redirectValues := query["redirect_uri"]
	stateValues := query["state"]
	if len(redirectValues) != 1 || strings.TrimSpace(redirectValues[0]) == "" {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}
	if len(stateValues) != 1 || strings.TrimSpace(stateValues[0]) == "" {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}

	redirectParsed, err := url.Parse(redirectValues[0])
	if err != nil ||
		strings.ToLower(redirectParsed.Scheme) != "http" ||
		redirectParsed.User != nil ||
		redirectParsed.RawQuery != "" ||
		redirectParsed.Fragment != "" ||
		redirectParsed.Path == "" ||
		!strings.HasPrefix(redirectParsed.Path, "/") {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}

	host := strings.ToLower(redirectParsed.Hostname())
	if host != "127.0.0.1" && host != "localhost" {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}
	portStr := redirectParsed.Port()
	portNum, err := strconv.Atoi(portStr)
	if err != nil || portNum < 1 || portNum > 65535 {
		return parsedProviderAuthRequest{}, errInvalidProviderAuthURL
	}

	return parsedProviderAuthRequest{
		authorizationURL: trimmed,
		listenAddr:       net.JoinHostPort("127.0.0.1", strconv.Itoa(portNum)),
		expectedOrigin:   fmt.Sprintf("http://%s", redirectParsed.Host),
		expectedPath:     redirectParsed.Path,
		expectedState:    stateValues[0],
	}, nil
}

func isLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

func isValidProviderAuthCallbackQuery(query url.Values, expectedState string) (ok bool, hasError bool) {
	states := query["state"]
	if len(states) != 1 || states[0] != expectedState {
		return false, false
	}
	codes := query["code"]
	errs := query["error"]
	hasCode := len(codes) == 1 && codes[0] != "" && len(errs) == 0
	hasErr := len(errs) == 1 && errs[0] != "" && len(codes) == 0
	if !hasCode && !hasErr {
		return false, false
	}
	return true, hasErr
}

func providerAuthCallbackHTML(hasError bool) string {
	title := "Sign-in received"
	body := "You can close this tab and return to Botvis."
	if hasError {
		title = "Sign-in not completed"
		body = "Return to Botvis to see details or try again."
	}
	return fmt.Sprintf(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>%s - Botvis</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f1115; color: #f3f4f6; }
  main { max-width: 420px; padding: 32px; border-radius: 12px; background: #181b22; border: 1px solid #2a2f3a; text-align: center; }
  h1 { margin: 0 0 10px; font-size: 18px; font-weight: 600; }
  p { margin: 0; font-size: 14px; color: #9ca3af; line-height: 1.5; }
</style>
</head>
<body>
<main>
  <h1>%s</h1>
  <p>%s</p>
</main>
</body>
</html>`, title, title, body)
}

func (h *AssetHandler) receiveProviderAuthCallback(
	ctx context.Context,
	rawAuthURL string,
	hooks NativeShellHooks,
) (string, error) {
	req, err := parseProviderAuthRequest(rawAuthURL)
	if err != nil {
		return "", err
	}

	// Cancel any existing listener for the same authorization URL and wait for its port to be released.
	h.cancelProviderAuthCallback(req.authorizationURL)

	ln, err := net.Listen("tcp", req.listenAddr)
	if err != nil {
		return "", fmt.Errorf("listen on provider auth callback %s: %w", req.listenAddr, err)
	}

	sessionCtx, cancel := context.WithTimeout(ctx, providerAuthCallbackTimeout)
	callbackCh := make(chan string, 1)
	var consumedOnce sync.Once
	var consumed bool
	var consumedMu sync.Mutex

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != req.expectedPath {
			http.NotFound(w, r)
			return
		}
		consumedMu.Lock()
		alreadyUsed := consumed
		consumedMu.Unlock()
		if alreadyUsed {
			w.WriteHeader(http.StatusGone)
			_, _ = w.Write([]byte("Sign-in is no longer active."))
			return
		}

		ok, hasErr := isValidProviderAuthCallbackQuery(r.URL.Query(), req.expectedState)
		if !ok {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte("This response does not belong to the active sign-in."))
			return
		}

		accepted := false
		consumedOnce.Do(func() {
			consumedMu.Lock()
			consumed = true
			consumedMu.Unlock()
			accepted = true
		})
		if !accepted {
			w.WriteHeader(http.StatusGone)
			_, _ = w.Write([]byte("Sign-in is no longer active."))
			return
		}

		callbackURL := req.expectedOrigin + req.expectedPath
		if r.URL.RawQuery != "" {
			callbackURL += "?" + r.URL.RawQuery
		}

		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(providerAuthCallbackHTML(hasErr)))
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}

		if hooks.RevealWindow != nil {
			go hooks.RevealWindow()
		}

		select {
		case callbackCh <- callbackURL:
		default:
		}
	})

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	session := &providerAuthCallbackSession{
		authorizationURL: req.authorizationURL,
		cancel:           cancel,
		server:           srv,
		done:             make(chan struct{}),
	}

	h.authCallbackMu.Lock()
	if h.authCallbacks == nil {
		h.authCallbacks = make(map[string]*providerAuthCallbackSession)
	}
	h.authCallbacks[req.authorizationURL] = session
	h.authCallbackMu.Unlock()

	defer func() {
		h.authCallbackMu.Lock()
		if h.authCallbacks[req.authorizationURL] == session {
			delete(h.authCallbacks, req.authorizationURL)
		}
		h.authCallbackMu.Unlock()

		cancel()
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = srv.Shutdown(shutdownCtx)
		shutdownCancel()
		_ = srv.Close()
		close(session.done)
	}()

	go func() {
		_ = srv.Serve(ln)
	}()

	if err := h.openExternal(req.authorizationURL, hooks); err != nil {
		return "", fmt.Errorf("open provider sign-in page: %w", err)
	}

	select {
	case cbURL := <-callbackCh:
		return cbURL, nil
	case <-sessionCtx.Done():
		if errors.Is(sessionCtx.Err(), context.DeadlineExceeded) {
			return "", errProviderAuthCallbackTimeout
		}
		return "", errProviderAuthCallbackCancel
	}
}

func (h *AssetHandler) cancelProviderAuthCallback(rawAuthURL string) {
	trimmed := strings.TrimSpace(rawAuthURL)
	if trimmed == "" {
		return
	}
	h.authCallbackMu.Lock()
	session := h.authCallbacks[trimmed]
	if session != nil {
		delete(h.authCallbacks, trimmed)
	}
	h.authCallbackMu.Unlock()

	if session == nil {
		return
	}
	session.cancel()
	if session.server != nil {
		_ = session.server.Close()
	}
	<-session.done
}

func (h *AssetHandler) cancelAllProviderAuthCallbacks() {
	h.authCallbackMu.Lock()
	sessions := make([]*providerAuthCallbackSession, 0, len(h.authCallbacks))
	for key, session := range h.authCallbacks {
		sessions = append(sessions, session)
		delete(h.authCallbacks, key)
	}
	h.authCallbackMu.Unlock()

	for _, session := range sessions {
		session.cancel()
		if session.server != nil {
			_ = session.server.Close()
		}
	}
}
