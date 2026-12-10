package shell

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DesktopSSHTarget matches @t3tools/contracts DesktopSshEnvironmentTarget.
type DesktopSSHTarget struct {
	Alias    string  `json:"alias"`
	Hostname string  `json:"hostname"`
	Username *string `json:"username"`
	Port     *int    `json:"port"`
}

// DesktopSSHEnsureOptions matches @t3tools/contracts DesktopSshEnvironmentEnsureOptions.
type DesktopSSHEnsureOptions struct {
	IssuePairingToken bool  `json:"issuePairingToken,omitempty"`
	AutoInstall       *bool `json:"autoInstall,omitempty"`
}

// DesktopSSHHostTestResult matches @t3tools/contracts DesktopSshHostTestResult.
type DesktopSSHHostTestResult struct {
	OK              bool   `json:"ok"`
	Hostname        string `json:"hostname,omitempty"`
	OS              string `json:"os,omitempty"`
	Arch            string `json:"arch,omitempty"`
	HasBotvisServer bool   `json:"hasBotvisServer"`
	Error           string `json:"error,omitempty"`
}

const defaultBotvisServerReleaseBaseURL = "https://downloads.botvis.dev/server/latest"

func botvisServerReleaseBaseURL() string {
	if raw := strings.TrimSpace(os.Getenv("BOTVIS_SERVER_RELEASE_BASE_URL")); raw != "" {
		return strings.TrimRight(raw, "/")
	}
	return defaultBotvisServerReleaseBaseURL
}

// DesktopSSHBootstrap matches @t3tools/contracts DesktopSshEnvironmentBootstrap.
type DesktopSSHBootstrap struct {
	Target           DesktopSSHTarget `json:"target"`
	HTTPBaseURL      string           `json:"httpBaseUrl"`
	WSBaseURL        string           `json:"wsBaseUrl"`
	PairingToken     *string          `json:"pairingToken"`
	RemotePort       int              `json:"remotePort,omitempty"`
	RemoteServerKind string           `json:"remoteServerKind,omitempty"`
}

// DesktopSSHPasswordPromptRequest matches @t3tools/contracts DesktopSshPasswordPromptRequest.
type DesktopSSHPasswordPromptRequest struct {
	RequestID   string  `json:"requestId"`
	Destination string  `json:"destination"`
	Username    *string `json:"username"`
	Prompt      string  `json:"prompt"`
	ExpiresAt   string  `json:"expiresAt"`
}

type sshEventEnvelope struct {
	Type      string                           `json:"type"`
	Request   *DesktopSSHPasswordPromptRequest `json:"request,omitempty"`
	RequestID string                           `json:"requestId,omitempty"`
}

type sshPasswordPromptWaiter struct {
	ch chan *string
}

type sshTunnelEntry struct {
	key              string
	target           DesktopSSHTarget
	localPort        int
	remotePort       int
	remoteServerKind string
	remoteServerHome string
	httpBaseURL      string
	wsBaseURL        string
	cmd              *exec.Cmd
	cancel           context.CancelFunc
	done             chan struct{}
	stderrMu         sync.Mutex
	stderrBuf        bytes.Buffer
}

func (e *sshTunnelEntry) isAlive() bool {
	if e == nil || e.done == nil {
		return false
	}
	select {
	case <-e.done:
		return false
	default:
		return true
	}
}

func (e *sshTunnelEntry) stderrString() string {
	if e == nil {
		return ""
	}
	e.stderrMu.Lock()
	defer e.stderrMu.Unlock()
	return strings.TrimSpace(e.stderrBuf.String())
}

func (e *sshTunnelEntry) stop() {
	if e == nil {
		return
	}
	if e.cancel != nil {
		e.cancel()
	}
	if e.cmd != nil && e.cmd.Process != nil {
		_ = e.cmd.Process.Kill()
	}
	if e.done != nil {
		select {
		case <-e.done:
		case <-time.After(2 * time.Second):
		}
	}
}

type sshTunnelManager struct {
	sshBin       string
	stateDir     string
	httpClient   *http.Client
	probeTimeout time.Duration
	readyTimeout time.Duration
	cmdTimeout   time.Duration

	mu        sync.Mutex
	tunnels   map[string]*sshTunnelEntry
	keyLocks  map[string]*sync.Mutex
	closed    bool
	askpassMu sync.Mutex

	promptMu      sync.Mutex
	pendingPrompt map[string]*sshPasswordPromptWaiter
	subscribers   map[chan sshEventEnvelope]struct{}
	promptTimeout time.Duration
}

func newSSHTunnelManager(stateDir string, httpClient *http.Client) *sshTunnelManager {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 5 * time.Second}
	}
	sshBin := "ssh"
	if runtime.GOOS == "windows" {
		sshBin = "ssh.exe"
	}
	return &sshTunnelManager{
		sshBin:        sshBin,
		stateDir:      stateDir,
		httpClient:    httpClient,
		probeTimeout:  3 * time.Second,
		readyTimeout:  20 * time.Second,
		cmdTimeout:    90 * time.Second,
		tunnels:       make(map[string]*sshTunnelEntry),
		keyLocks:      make(map[string]*sync.Mutex),
		pendingPrompt: make(map[string]*sshPasswordPromptWaiter),
		subscribers:   make(map[chan sshEventEnvelope]struct{}),
		promptTimeout: 2 * time.Minute,
	}
}

func (m *sshTunnelManager) lockForKey(key string) *sync.Mutex {
	m.mu.Lock()
	defer m.mu.Unlock()
	lk, ok := m.keyLocks[key]
	if !ok {
		lk = &sync.Mutex{}
		m.keyLocks[key] = lk
	}
	return lk
}

func (m *sshTunnelManager) SubscribeEvents() (<-chan sshEventEnvelope, func()) {
	ch := make(chan sshEventEnvelope, 16)
	m.promptMu.Lock()
	m.subscribers[ch] = struct{}{}
	m.promptMu.Unlock()
	unsub := func() {
		m.promptMu.Lock()
		if _, ok := m.subscribers[ch]; ok {
			delete(m.subscribers, ch)
			close(ch)
		}
		m.promptMu.Unlock()
	}
	return ch, unsub
}

func (m *sshTunnelManager) hasEventSubscribers() bool {
	m.promptMu.Lock()
	defer m.promptMu.Unlock()
	return len(m.subscribers) > 0
}

func (m *sshTunnelManager) broadcastEvent(ev sshEventEnvelope) {
	m.promptMu.Lock()
	defer m.promptMu.Unlock()
	for ch := range m.subscribers {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (m *sshTunnelManager) ResolvePasswordPrompt(requestID string, password *string) error {
	requestID = strings.TrimSpace(requestID)
	if requestID == "" {
		return errors.New("requestId is required")
	}
	m.promptMu.Lock()
	waiter, ok := m.pendingPrompt[requestID]
	if ok {
		delete(m.pendingPrompt, requestID)
	}
	m.promptMu.Unlock()
	if !ok {
		return errors.New("SSH verification prompt is no longer pending")
	}
	select {
	case waiter.ch <- password:
	default:
	}
	m.broadcastEvent(sshEventEnvelope{
		Type:      "settled",
		RequestID: requestID,
	})
	return nil
}

func (m *sshTunnelManager) requestPassword(ctx context.Context, target DesktopSSHTarget, prompt string) (*string, error) {
	if !m.hasEventSubscribers() {
		return nil, nil
	}
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	reqID := hex.EncodeToString(raw)
	waiter := &sshPasswordPromptWaiter{ch: make(chan *string, 1)}

	m.promptMu.Lock()
	m.pendingPrompt[reqID] = waiter
	m.promptMu.Unlock()

	defer func() {
		m.promptMu.Lock()
		_, stillPending := m.pendingPrompt[reqID]
		if stillPending {
			delete(m.pendingPrompt, reqID)
		}
		m.promptMu.Unlock()
		if stillPending {
			m.broadcastEvent(sshEventEnvelope{
				Type:      "settled",
				RequestID: reqID,
			})
		}
	}()

	dest := strings.TrimSpace(target.Alias)
	if dest == "" {
		dest = strings.TrimSpace(target.Hostname)
	}
	expiresAt := time.Now().Add(m.promptTimeout).UTC().Format(time.RFC3339)
	m.broadcastEvent(sshEventEnvelope{
		Type: "prompt",
		Request: &DesktopSSHPasswordPromptRequest{
			RequestID:   reqID,
			Destination: dest,
			Username:    target.Username,
			Prompt:      prompt,
			ExpiresAt:   expiresAt,
		},
	})

	timer := time.NewTimer(m.promptTimeout)
	defer timer.Stop()
	select {
	case pw := <-waiter.ch:
		return pw, nil
	case <-timer.C:
		return nil, errors.New("SSH password prompt expired")
	case <-ctx.Done():
		return nil, errors.New("SSH password prompt cancelled")
	}
}

func (m *sshTunnelManager) Close() {
	m.mu.Lock()
	m.closed = true
	entries := make([]*sshTunnelEntry, 0, len(m.tunnels))
	for k, e := range m.tunnels {
		entries = append(entries, e)
		delete(m.tunnels, k)
	}
	m.mu.Unlock()

	for _, e := range entries {
		e.stop()
	}

	m.promptMu.Lock()
	for id, w := range m.pendingPrompt {
		select {
		case w.ch <- nil:
		default:
		}
		delete(m.pendingPrompt, id)
	}
	m.promptMu.Unlock()
}

func sshTargetConnectionKey(t DesktopSSHTarget) string {
	user := ""
	if t.Username != nil {
		user = strings.TrimSpace(*t.Username)
	}
	port := ""
	if t.Port != nil && *t.Port > 0 {
		port = strconv.Itoa(*t.Port)
	}
	return fmt.Sprintf("%s\x00%s\x00%s\x00%s", strings.TrimSpace(t.Alias), strings.TrimSpace(t.Hostname), user, port)
}

func sshRemoteStateKey(t DesktopSSHTarget) string {
	sum := sha256.Sum256([]byte(sshTargetConnectionKey(t)))
	return hex.EncodeToString(sum[:])[:16]
}

func buildSSHHostSpec(t DesktopSSHTarget) (string, error) {
	dest := strings.TrimSpace(t.Alias)
	if dest == "" {
		dest = strings.TrimSpace(t.Hostname)
	}
	if dest == "" {
		return "", errors.New("SSH target is missing its alias or hostname")
	}
	if t.Username != nil && strings.TrimSpace(*t.Username) != "" {
		return strings.TrimSpace(*t.Username) + "@" + dest, nil
	}
	return dest, nil
}

func normalizeSSHTarget(t DesktopSSHTarget) DesktopSSHTarget {
	out := DesktopSSHTarget{
		Alias:    strings.TrimSpace(t.Alias),
		Hostname: strings.TrimSpace(t.Hostname),
	}
	if out.Alias == "" {
		out.Alias = out.Hostname
	}
	if out.Hostname == "" {
		out.Hostname = out.Alias
	}
	if t.Username != nil {
		u := strings.TrimSpace(*t.Username)
		if u != "" {
			out.Username = &u
		}
	}
	if t.Port != nil && *t.Port > 0 && *t.Port <= 65535 {
		p := *t.Port
		out.Port = &p
	}
	return out
}

func (m *sshTunnelManager) resolveTargetViaSSHConfig(ctx context.Context, target DesktopSSHTarget) DesktopSSHTarget {
	target = normalizeSSHTarget(target)
	if target.Alias == "" {
		return target
	}
	resolveCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	args := []string{"-G"}
	if target.Port != nil {
		args = append(args, "-p", strconv.Itoa(*target.Port))
	}
	hostArg := target.Alias
	if target.Username != nil {
		hostArg = *target.Username + "@" + hostArg
	}
	args = append(args, "--", hostArg)
	out, err := exec.CommandContext(resolveCtx, m.sshBin, args...).Output()
	if err != nil {
		return target
	}
	resolved := parseSSHGOutput(target.Alias, string(out))
	if target.Hostname == "" || target.Hostname == target.Alias {
		if resolved.Hostname != "" {
			target.Hostname = resolved.Hostname
		}
	}
	if target.Username == nil && resolved.Username != nil {
		target.Username = resolved.Username
	}
	if target.Port == nil && resolved.Port != nil {
		target.Port = resolved.Port
	}
	return target
}

func parseSSHGOutput(alias string, stdout string) DesktopSSHTarget {
	values := make(map[string]string)
	scanner := bufio.NewScanner(strings.NewReader(stdout))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		key := strings.ToLower(fields[0])
		if _, exists := values[key]; !exists {
			values[key] = strings.Join(fields[1:], " ")
		}
	}
	hostname := strings.TrimSpace(values["hostname"])
	if hostname == "" {
		hostname = alias
	}
	var username *string
	if u := strings.TrimSpace(values["user"]); u != "" {
		username = &u
	}
	var port *int
	if p, err := strconv.Atoi(strings.TrimSpace(values["port"])); err == nil && p > 0 && p <= 65535 {
		port = &p
	}
	return DesktopSSHTarget{
		Alias:    alias,
		Hostname: hostname,
		Username: username,
		Port:     port,
	}
}

func (m *sshTunnelManager) baseSSHArgs(target DesktopSSHTarget, batchMode bool) []string {
	bm := "yes"
	if !batchMode {
		bm = "no"
	}
	args := []string{
		"-o", "BatchMode=" + bm,
		"-o", "ConnectTimeout=10",
		"-o", "RemoteCommand=none",
		"-o", "RequestTTY=no",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
	}
	if target.Port != nil && *target.Port > 0 {
		args = append(args, "-p", strconv.Itoa(*target.Port))
	}
	return args
}

func (m *sshTunnelManager) ensureAskpassHelper() (string, error) {
	m.askpassMu.Lock()
	defer m.askpassMu.Unlock()

	dir := filepath.Join(os.TempDir(), "botvis-ssh-askpass")
	if m.stateDir != "" {
		dir = filepath.Join(m.stateDir, "ssh-askpass")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if runtime.GOOS == "windows" {
		ps1Path := filepath.Join(dir, "ssh-askpass.ps1")
		cmdPath := filepath.Join(dir, "ssh-askpass.cmd")
		ps1 := "if ($null -ne $env:T3_SSH_AUTH_SECRET) {\r\n  [Console]::Out.WriteLine($env:T3_SSH_AUTH_SECRET)\r\n  exit 0\r\n}\r\nexit 1\r\n"
		cmd := "@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File \"%~dp0ssh-askpass.ps1\" %*\r\n"
		if err := os.WriteFile(ps1Path, []byte(ps1), 0o600); err != nil {
			return "", err
		}
		if err := os.WriteFile(cmdPath, []byte(cmd), 0o600); err != nil {
			return "", err
		}
		return cmdPath, nil
	}
	shPath := filepath.Join(dir, "ssh-askpass.sh")
	sh := "#!/bin/sh\nif [ \"${T3_SSH_AUTH_SECRET+x}\" = \"x\" ]; then\n  printf \"%s\\n\" \"$T3_SSH_AUTH_SECRET\"\n  exit 0\nfi\nexit 1\n"
	if err := os.WriteFile(shPath, []byte(sh), 0o700); err != nil {
		return "", err
	}
	_ = os.Chmod(shPath, 0o700)
	return shPath, nil
}

func (m *sshTunnelManager) sshEnv(authSecret *string) ([]string, error) {
	env := os.Environ()
	if authSecret == nil {
		return env, nil
	}
	helper, err := m.ensureAskpassHelper()
	if err != nil {
		return nil, err
	}
	filtered := make([]string, 0, len(env)+4)
	for _, kv := range env {
		if strings.HasPrefix(kv, "SSH_ASKPASS=") ||
			strings.HasPrefix(kv, "SSH_ASKPASS_REQUIRE=") ||
			strings.HasPrefix(kv, "T3_SSH_AUTH_SECRET=") ||
			strings.HasPrefix(kv, "DISPLAY=") {
			continue
		}
		filtered = append(filtered, kv)
	}
	filtered = append(filtered,
		"SSH_ASKPASS="+helper,
		"SSH_ASKPASS_REQUIRE=force",
		"DISPLAY=botvis-ssh-askpass:0",
		"T3_SSH_AUTH_SECRET="+*authSecret,
	)
	return filtered, nil
}

func isSSHAuthFailure(stderr string) bool {
	lower := strings.ToLower(stderr)
	if strings.Contains(lower, "host key verification failed") {
		return false
	}
	return strings.Contains(lower, "permission denied") ||
		strings.Contains(lower, "passphrase") ||
		strings.Contains(lower, "password:") ||
		strings.Contains(lower, "keyboard-interactive") ||
		strings.Contains(lower, "authentication failed")
}

func formatHostKeyError(target DesktopSSHTarget, hostSpec string, stderr string) string {
	if !strings.Contains(stderr, "Host key verification failed") {
		return ""
	}
	cmdParts := []string{"ssh"}
	if target.Port != nil && *target.Port > 0 {
		cmdParts = append(cmdParts, "-p", strconv.Itoa(*target.Port))
	}
	cmdParts = append(cmdParts, hostSpec)
	cmdStr := strings.Join(cmdParts, " ")
	if strings.Contains(stderr, "REMOTE HOST IDENTIFICATION HAS CHANGED") {
		return fmt.Sprintf("The host key for %s has changed since it was trusted. If expected, remove the old key with ssh-keygen -R, run `%s` in a terminal to verify the new fingerprint, then try again.\n\n%s", hostSpec, cmdStr, strings.TrimSpace(stderr))
	}
	return fmt.Sprintf("SSH could not verify the host key for %s. Run `%s` in a terminal to verify the host key fingerprint, then try again.\n\n%s", hostSpec, cmdStr, strings.TrimSpace(stderr))
}

func (m *sshTunnelManager) runSSHCommandOnce(
	ctx context.Context,
	target DesktopSSHTarget,
	remoteArgs []string,
	stdin string,
	authSecret *string,
) (string, string, error) {
	hostSpec, err := buildSSHHostSpec(target)
	if err != nil {
		return "", "", err
	}
	cmdCtx, cancel := context.WithTimeout(ctx, m.cmdTimeout)
	defer cancel()

	args := m.baseSSHArgs(target, authSecret == nil)
	args = append(args, "--", hostSpec)
	args = append(args, remoteArgs...)

	cmd := exec.CommandContext(cmdCtx, m.sshBin, args...)
	env, err := m.sshEnv(authSecret)
	if err != nil {
		return "", "", err
	}
	cmd.Env = env
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	var stdoutBuf, stderrBuf bytes.Buffer
	cmd.Stdout = &stdoutBuf
	cmd.Stderr = &stderrBuf

	runErr := cmd.Run()
	stdout := stdoutBuf.String()
	stderr := stderrBuf.String()
	if runErr != nil {
		if hk := formatHostKeyError(target, hostSpec, stderr); hk != "" {
			return stdout, stderr, errors.New(hk)
		}
		msg := strings.TrimSpace(stderr)
		if msg == "" {
			msg = strings.TrimSpace(stdout)
		}
		if msg == "" {
			msg = runErr.Error()
		}
		return stdout, stderr, errors.New(msg)
	}
	return stdout, stderr, nil
}

func (m *sshTunnelManager) runSSHWithAuth(
	ctx context.Context,
	target DesktopSSHTarget,
	remoteArgs []string,
	stdin string,
	authSecret **string,
) (string, error) {
	const maxPromptAttempts = 3
	for attempt := 0; attempt <= maxPromptAttempts; attempt++ {
		var secret *string
		if authSecret != nil {
			secret = *authSecret
		}
		stdout, stderr, err := m.runSSHCommandOnce(ctx, target, remoteArgs, stdin, secret)
		if err == nil {
			return stdout, nil
		}
		if !isSSHAuthFailure(stderr) || attempt >= maxPromptAttempts || !m.hasEventSubscribers() {
			return "", err
		}
		promptText := fmt.Sprintf("Enter SSH password or key passphrase for %s", target.Alias)
		if attempt > 0 {
			promptText = fmt.Sprintf("Authentication failed. Re-enter SSH password or key passphrase for %s", target.Alias)
		}
		pw, promptErr := m.requestPassword(ctx, target, promptText)
		if promptErr != nil {
			return "", promptErr
		}
		if pw == nil {
			return "", errors.New("SSH authentication cancelled by user")
		}
		if authSecret != nil {
			*authSecret = pw
		}
	}
	return "", errors.New("SSH authentication failed")
}

type remoteLaunchOutput struct {
	RemotePort int    `json:"remotePort"`
	ServerKind string `json:"serverKind"`
	ServerHome string `json:"serverHome"`
}

type remotePairingOutput struct {
	Credential string `json:"credential"`
}

func extractLastJSONObject(raw string, dst any) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return errors.New("empty output")
	}
	if err := json.Unmarshal([]byte(trimmed), dst); err == nil {
		return nil
	}
	lines := strings.Split(trimmed, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if strings.HasPrefix(line, "{") && strings.HasSuffix(line, "}") {
			if err := json.Unmarshal([]byte(line), dst); err == nil {
				return nil
			}
		}
	}
	start := strings.LastIndex(trimmed, "{")
	end := strings.LastIndex(trimmed, "}")
	if start >= 0 && end > start {
		if err := json.Unmarshal([]byte(trimmed[start:end+1]), dst); err == nil {
			return nil
		}
	}
	return fmt.Errorf("could not parse JSON from output: %s", trimmed)
}

func remoteLoginShellArgs(scriptArgs ...string) []string {
	extra := ""
	if len(scriptArgs) > 0 {
		quoted := make([]string, 0, len(scriptArgs))
		for _, a := range scriptArgs {
			quoted = append(quoted, shellSingleQuote(a))
		}
		extra = " -- " + strings.Join(quoted, " ")
	}
	inner := fmt.Sprintf(`case "${SHELL##*/}" in bash|zsh|ksh|fish|nu) exec "$SHELL" -l -c "exec sh -s%s" ;; *) exec sh -l -s%s ;; esac`, extra, extra)
	return []string{"sh", "-c", shellSingleQuote(inner)}
}

func shellSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'"
}

func reserveLocalLoopbackPort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port, nil
}

func (m *sshTunnelManager) probeLoopbackHTTP(ctx context.Context, baseURL string) bool {
	probeCtx, cancel := context.WithTimeout(ctx, m.probeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/.well-known/t3/environment", nil)
	if err != nil {
		return false
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64*1024))
	_ = resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func (m *sshTunnelManager) startLocalTunnel(
	ctx context.Context,
	key string,
	target DesktopSSHTarget,
	remotePort int,
	remoteServerKind string,
	remoteServerHome string,
	authSecret *string,
) (*sshTunnelEntry, error) {
	hostSpec, err := buildSSHHostSpec(target)
	if err != nil {
		return nil, err
	}
	localPort, err := reserveLocalLoopbackPort()
	if err != nil {
		return nil, fmt.Errorf("reserve local tunnel port: %w", err)
	}

	tunnelCtx, cancel := context.WithCancel(context.Background())
	args := m.baseSSHArgs(target, authSecret == nil)
	args = append(args,
		"-N", "-T",
		"-o", "ExitOnForwardFailure=yes",
		"-L", fmt.Sprintf("127.0.0.1:%d:127.0.0.1:%d", localPort, remotePort),
		"--", hostSpec,
	)

	cmd := exec.CommandContext(tunnelCtx, m.sshBin, args...)
	env, err := m.sshEnv(authSecret)
	if err != nil {
		cancel()
		return nil, err
	}
	cmd.Env = env

	entry := &sshTunnelEntry{
		key:              key,
		target:           target,
		localPort:        localPort,
		remotePort:       remotePort,
		remoteServerKind: remoteServerKind,
		remoteServerHome: remoteServerHome,
		httpBaseURL:      fmt.Sprintf("http://127.0.0.1:%d/", localPort),
		wsBaseURL:        fmt.Sprintf("ws://127.0.0.1:%d/", localPort),
		cmd:              cmd,
		cancel:           cancel,
		done:             make(chan struct{}),
	}

	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("start ssh tunnel: %w", err)
	}

	go func() {
		defer close(entry.done)
		buf := make([]byte, 4096)
		for {
			n, readErr := stderrPipe.Read(buf)
			if n > 0 {
				entry.stderrMu.Lock()
				if entry.stderrBuf.Len() < 16384 {
					_, _ = entry.stderrBuf.Write(buf[:n])
				}
				entry.stderrMu.Unlock()
			}
			if readErr != nil {
				break
			}
		}
		_ = cmd.Wait()
	}()

	deadline := time.NewTimer(m.readyTimeout)
	defer deadline.Stop()
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()

	for {
		if m.probeLoopbackHTTP(ctx, entry.httpBaseURL) {
			return entry, nil
		}
		select {
		case <-entry.done:
			stderr := entry.stderrString()
			if hk := formatHostKeyError(target, hostSpec, stderr); hk != "" {
				return nil, errors.New(hk)
			}
			if stderr != "" {
				return nil, fmt.Errorf("SSH tunnel exited: %s", stderr)
			}
			return nil, fmt.Errorf("SSH tunnel to %s exited before becoming ready", hostSpec)
		case <-ctx.Done():
			entry.stop()
			return nil, ctx.Err()
		case <-deadline.C:
			stderr := entry.stderrString()
			entry.stop()
			if stderr != "" {
				return nil, fmt.Errorf("SSH tunnel to %s timed out waiting for remote server on port %d: %s", hostSpec, remotePort, stderr)
			}
			return nil, fmt.Errorf("SSH tunnel to %s timed out waiting for remote server on port %d", hostSpec, remotePort)
		case <-ticker.C:
		}
	}
}

func (m *sshTunnelManager) EnsureEnvironment(
	ctx context.Context,
	rawTarget DesktopSSHTarget,
	opts DesktopSSHEnsureOptions,
) (DesktopSSHBootstrap, error) {
	resolved := m.resolveTargetViaSSHConfig(ctx, rawTarget)
	if _, err := buildSSHHostSpec(resolved); err != nil {
		return DesktopSSHBootstrap{}, err
	}

	key := sshTargetConnectionKey(resolved)
	lk := m.lockForKey(key)
	lk.Lock()
	defer lk.Unlock()

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return DesktopSSHBootstrap{}, errors.New("SSH tunnel manager is closed")
	}
	existing := m.tunnels[key]
	m.mu.Unlock()

	var authSecret *string

	if existing != nil && existing.isAlive() && m.probeLoopbackHTTP(ctx, existing.httpBaseURL) {
		var pairingToken *string
		if opts.IssuePairingToken {
			tok, err := m.issueRemotePairingToken(ctx, resolved, existing.remoteServerHome, &authSecret)
			if err != nil {
				return DesktopSSHBootstrap{}, err
			}
			pairingToken = &tok
		}
		return DesktopSSHBootstrap{
			Target:           resolved,
			HTTPBaseURL:      existing.httpBaseURL,
			WSBaseURL:        existing.wsBaseURL,
			PairingToken:     pairingToken,
			RemotePort:       existing.remotePort,
			RemoteServerKind: existing.remoteServerKind,
		}, nil
	}

	if existing != nil {
		existing.stop()
		m.mu.Lock()
		if m.tunnels[key] == existing {
			delete(m.tunnels, key)
		}
		m.mu.Unlock()
	}

	stateKey := sshRemoteStateKey(resolved)
	autoInstallFlag := "1"
	if opts.AutoInstall != nil && !*opts.AutoInstall {
		autoInstallFlag = "0"
	}
	launchStdout, err := m.runSSHWithAuth(
		ctx,
		resolved,
		remoteLoginShellArgs(stateKey, autoInstallFlag, botvisServerReleaseBaseURL()),
		remoteLaunchOrReuseScript,
		&authSecret,
	)
	if err != nil {
		return DesktopSSHBootstrap{}, err
	}
	var launchOut remoteLaunchOutput
	if err := extractLastJSONObject(launchStdout, &launchOut); err != nil {
		return DesktopSSHBootstrap{}, fmt.Errorf("SSH remote launch returned unparseable output: %w", err)
	}
	if launchOut.RemotePort <= 0 || launchOut.RemotePort > 65535 {
		return DesktopSSHBootstrap{}, fmt.Errorf("SSH remote launch returned invalid port: %d", launchOut.RemotePort)
	}
	if launchOut.ServerKind == "" {
		launchOut.ServerKind = "external"
	}

	var pairingToken *string
	if opts.IssuePairingToken {
		tok, err := m.issueRemotePairingToken(ctx, resolved, launchOut.ServerHome, &authSecret)
		if err != nil {
			return DesktopSSHBootstrap{}, err
		}
		pairingToken = &tok
	}

	entry, err := m.startLocalTunnel(ctx, key, resolved, launchOut.RemotePort, launchOut.ServerKind, launchOut.ServerHome, authSecret)
	if err != nil {
		return DesktopSSHBootstrap{}, err
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		entry.stop()
		return DesktopSSHBootstrap{}, errors.New("SSH tunnel manager is closed")
	}
	m.tunnels[key] = entry
	m.mu.Unlock()

	return DesktopSSHBootstrap{
		Target:           resolved,
		HTTPBaseURL:      entry.httpBaseURL,
		WSBaseURL:        entry.wsBaseURL,
		PairingToken:     pairingToken,
		RemotePort:       entry.remotePort,
		RemoteServerKind: entry.remoteServerKind,
	}, nil
}

func (m *sshTunnelManager) issueRemotePairingToken(
	ctx context.Context,
	target DesktopSSHTarget,
	serverHome string,
	authSecret **string,
) (string, error) {
	stateKey := sshRemoteStateKey(target)
	stdout, err := m.runSSHWithAuth(ctx, target, remoteLoginShellArgs(stateKey, serverHome), remotePairingScript, authSecret)
	if err != nil {
		return "", err
	}
	var out remotePairingOutput
	if err := extractLastJSONObject(stdout, &out); err != nil {
		return "", fmt.Errorf("SSH pairing returned unparseable output: %w", err)
	}
	cred := strings.TrimSpace(out.Credential)
	if cred == "" {
		return "", errors.New("SSH pairing did not return a credential")
	}
	return cred, nil
}

func (m *sshTunnelManager) DisconnectEnvironment(ctx context.Context, rawTarget DesktopSSHTarget) error {
	resolved := m.resolveTargetViaSSHConfig(ctx, rawTarget)
	key := sshTargetConnectionKey(resolved)
	lk := m.lockForKey(key)
	lk.Lock()
	defer lk.Unlock()

	m.mu.Lock()
	entry := m.tunnels[key]
	if entry != nil {
		delete(m.tunnels, key)
	}
	m.mu.Unlock()

	wasManaged := false
	serverHome := ""
	if entry != nil {
		wasManaged = entry.remoteServerKind == "managed"
		serverHome = entry.remoteServerHome
		entry.stop()
	}

	if wasManaged {
		stateKey := sshRemoteStateKey(resolved)
		var authSecret *string
		_, _ = m.runSSHWithAuth(ctx, resolved, []string{"sh", "-s", "--", stateKey, serverHome}, remoteStopScript, &authSecret)
	}
	return nil
}

const remotePathHydrationSnippet = `prepend_path_if_dir() {
  if [ -d "$1" ]; then
    case ":$PATH:" in
      *":$1:"*) ;;
      *) PATH="$1:$PATH" ;;
    esac
  fi
}
prepend_path_if_dir "/opt/homebrew/bin"
prepend_path_if_dir "/usr/local/bin"
prepend_path_if_dir "$HOME/.local/bin"
prepend_path_if_dir "$HOME/.volta/bin"
prepend_path_if_dir "/Applications/Botvis.app/Contents/Resources/server/bin"
if [ -d "$HOME/.nvm/versions/node" ]; then
  for _d in "$HOME/.nvm/versions/node"/*/bin; do
    prepend_path_if_dir "$_d"
  done
fi
export PATH
`

const remoteRunnerDiscoverySnippet = `RUNNER_KIND=""
RUNNER_BIN=""
RUNNER_SCRIPT=""
discover_runner() {
  if command -v botvis >/dev/null 2>&1; then
    RUNNER_KIND="cli"
    RUNNER_BIN="$(command -v botvis)"
    return 0
  fi
  if command -v t3 >/dev/null 2>&1; then
    RUNNER_KIND="cli"
    RUNNER_BIN="$(command -v t3)"
    return 0
  fi
  for _cand in "$HOME/.botvis/runtime/versions"/*/botvis "$HOME/.t3/runtime/versions"/*/t3; do
    if [ -x "$_cand" ]; then
      RUNNER_KIND="cli"
      RUNNER_BIN="$_cand"
    fi
  done
  if [ -n "$RUNNER_BIN" ]; then
    return 0
  fi
  if [ -x "/Applications/Botvis.app/Contents/Resources/server/bin/node" ] && [ -f "/Applications/Botvis.app/Contents/Resources/server/dist/bin.mjs" ]; then
    RUNNER_KIND="node-script"
    RUNNER_BIN="/Applications/Botvis.app/Contents/Resources/server/bin/node"
    RUNNER_SCRIPT="/Applications/Botvis.app/Contents/Resources/server/dist/bin.mjs"
    return 0
  fi
  if [ -n "${ADOPTED_PID:-}" ]; then
    _pargs="$(ps -ww -o args= -p "$ADOPTED_PID" 2>/dev/null || true)"
    case "$_pargs" in
      *bin.mjs*)
        _node_bin="$(printf '%s\n' "$_pargs" | awk '{print $1}')"
        _script_path="$(printf '%s\n' "$_pargs" | awk '{for(i=2;i<=NF;i++) if($i ~ /bin\.mjs$/){print $i; exit}}')"
        if [ -x "$_node_bin" ] && [ -f "$_script_path" ]; then
          RUNNER_KIND="node-script"
          RUNNER_BIN="$_node_bin"
          RUNNER_SCRIPT="$_script_path"
          return 0
        fi
        ;;
    esac
  fi
  if [ -x "$HOME/.botvis/bin/botvis-server" ]; then
    RUNNER_KIND="botvis-server"
    RUNNER_BIN="$HOME/.botvis/bin/botvis-server"
    return 0
  fi
  if command -v botvis-server >/dev/null 2>&1; then
    RUNNER_KIND="botvis-server"
    RUNNER_BIN="$(command -v botvis-server)"
    return 0
  fi
  return 1
}
run_cli() {
  if [ "$RUNNER_KIND" = "node-script" ]; then
    "$RUNNER_BIN" "$RUNNER_SCRIPT" "$@"
  else
    "$RUNNER_BIN" "$@"
  fi
}
`

const remoteLaunchOrReuseScript = `set -eu
` + remotePathHydrationSnippet + `
STATE_KEY="$1"
AUTO_INSTALL="${2:-1}"
RELEASE_BASE_URL="${3:-https://downloads.botvis.dev/server/latest}"

probe_http() {
  _port="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --connect-timeout 2 --max-time 3 "http://127.0.0.1:${_port}/.well-known/t3/environment" >/dev/null 2>&1
    return $?
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q -T 3 -O /dev/null "http://127.0.0.1:${_port}/.well-known/t3/environment" >/dev/null 2>&1
    return $?
  fi
  if command -v node >/dev/null 2>&1; then
    node -e 'const http=require("node:http");const req=http.get({host:"127.0.0.1",port:Number(process.argv[1]),path:"/.well-known/t3/environment",timeout:2500},res=>{res.resume();process.exit(res.statusCode>=200&&res.statusCode<300?0:1)});req.on("error",()=>process.exit(1));req.on("timeout",()=>{req.destroy();process.exit(1)});' "$_port" >/dev/null 2>&1
    return $?
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import sys,urllib.request; r=urllib.request.urlopen(f"http://127.0.0.1:{sys.argv[1]}/.well-known/t3/environment",timeout=2.5); sys.exit(0 if 200<=r.status<300 else 1)' "$_port" >/dev/null 2>&1
    return $?
  fi
  return 1
}

read_runtime_json() {
  _file="$1"
  [ -f "$_file" ] || return 1
  if command -v node >/dev/null 2>&1; then
    node -e 'const fs=require("node:fs");try{const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const pid=Number(d.pid),port=Number(d.port);if(!Number.isInteger(pid)||pid<=0||!Number.isInteger(port)||port<=0)process.exit(1);process.kill(pid,0);process.stdout.write(pid+" "+port);}catch{process.exit(1);}' "$_file" 2>/dev/null
    return $?
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,os,sys; d=json.load(open(sys.argv[1])); pid=int(d["pid"]); port=int(d["port"]); os.kill(pid,0); print(f"{pid} {port}")' "$_file" 2>/dev/null
    return $?
  fi
  _pid="$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$_file" | head -n 1)"
  _port="$(sed -n 's/.*"port"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$_file" | head -n 1)"
  if [ -n "$_pid" ] && [ -n "$_port" ] && kill -0 "$_pid" 2>/dev/null; then
    printf '%s %s\n' "$_pid" "$_port"
    return 0
  fi
  return 1
}

pick_free_port() {
  _start="$1"
  if command -v node >/dev/null 2>&1; then
    node -e 'const net=require("node:net");const start=Number(process.argv[1])||3773;function canBind(p){return new Promise(r=>{const s=net.createServer();s.unref();s.once("error",()=>r(false));s.listen(p,"127.0.0.1",()=>s.close(e=>r(!e)));});}(async()=>{for(let p=start;p<start+200;p++){if(await canBind(p)){process.stdout.write(String(p));return;}}process.exit(1);})();' "$_start"
    return $?
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import socket,sys; start=int(sys.argv[1])
for p in range(start,start+200):
  s=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
  try:
    s.bind(("127.0.0.1",p))
    print(p); sys.exit(0)
  except OSError:
    pass
  finally:
    s.close()
sys.exit(1)' "$_start"
    return $?
  fi
  printf '%s\n' "$_start"
}

REMOTE_PORT=""
SERVER_KIND=""
SERVER_HOME=""
ADOPTED_PID=""

for _home in "${BOTVIS_HOME:-}" "${T3CODE_HOME:-}" "$HOME/.botvis" "$HOME/.t3"; do
  [ -n "$_home" ] || continue
  _info="$(read_runtime_json "$_home/userdata/server-runtime.json" || true)"
  if [ -n "$_info" ]; then
    _rpid="${_info%% *}"
    _rport="${_info#* }"
    if probe_http "$_rport"; then
      REMOTE_PORT="$_rport"
      SERVER_HOME="$_home"
      ADOPTED_PID="$_rpid"
      _mpid="$(cat "$_home/ssh-launch/$STATE_KEY/pid" 2>/dev/null || true)"
      if [ -n "$_mpid" ] && [ "$_mpid" = "$_rpid" ]; then
        SERVER_KIND="managed"
      else
        SERVER_KIND="external"
      fi
      break
    fi
  fi
done

if [ -z "$REMOTE_PORT" ]; then
  for _home in "${BOTVIS_HOME:-}" "${T3CODE_HOME:-}" "$HOME/.botvis" "$HOME/.t3"; do
    [ -n "$_home" ] || continue
    _mpid="$(cat "$_home/ssh-launch/$STATE_KEY/pid" 2>/dev/null || true)"
    _mport="$(cat "$_home/ssh-launch/$STATE_KEY/port" 2>/dev/null || true)"
    if [ -n "$_mpid" ] && [ -n "$_mport" ] && kill -0 "$_mpid" 2>/dev/null && probe_http "$_mport"; then
      REMOTE_PORT="$_mport"
      SERVER_HOME="$_home"
      SERVER_KIND="managed"
      ADOPTED_PID="$_mpid"
      break
    fi
  done
fi

` + remoteRunnerDiscoverySnippet + `

if [ -z "$REMOTE_PORT" ]; then
  if ! discover_runner; then
    if [ "$AUTO_INSTALL" = "1" ]; then
      _uname_s="$(uname -s 2>/dev/null || echo unknown)"
      _uname_m="$(uname -m 2>/dev/null || echo unknown)"
      case "$_uname_s" in
        Linux) _os="linux" ;;
        Darwin) _os="darwin" ;;
        *)
          printf 'Automatic Botvis server install is not supported on %s/%s. Install botvis-server manually or use Lightweight SSH mode.\n' "$_uname_s" "$_uname_m" >&2
          exit 1
          ;;
      esac
      case "$_uname_m" in
        x86_64|amd64) _arch="amd64" ;;
        aarch64|arm64) _arch="arm64" ;;
        *)
          printf 'Automatic Botvis server install is not supported on %s/%s. Install botvis-server manually or use Lightweight SSH mode.\n' "$_uname_s" "$_uname_m" >&2
          exit 1
          ;;
      esac
      _bin_dir="$HOME/.botvis/bin"
      mkdir -p "$_bin_dir"
      _target_bin="$_bin_dir/botvis-server"
      _tmp_bin="$_target_bin.tmp.$$"
      _dl_url="${RELEASE_BASE_URL%/}/botvis-server-${_os}-${_arch}"
      _dl_ok=0
      if command -v curl >/dev/null 2>&1; then
        if curl -fsSL --connect-timeout 10 --max-time 60 "$_dl_url" -o "$_tmp_bin" 2>/dev/null; then
          _dl_ok=1
        fi
      elif command -v wget >/dev/null 2>&1; then
        if wget -q --timeout=30 -O "$_tmp_bin" "$_dl_url" 2>/dev/null; then
          _dl_ok=1
        fi
      else
        printf 'Remote host needs curl or wget to auto-install botvis-server from %s. Install curl/wget, install botvis-server manually, or use Lightweight SSH mode.\n' "$_dl_url" >&2
        exit 1
      fi
      if [ "$_dl_ok" -ne 1 ] || [ ! -s "$_tmp_bin" ]; then
        rm -f "$_tmp_bin"
        printf 'Could not download botvis-server for %s/%s from %s. Check remote internet access, install botvis-server manually, or use Lightweight SSH mode.\n' "$_os" "$_arch" "$_dl_url" >&2
        exit 1
      fi
      chmod 0755 "$_tmp_bin"
      mv -f "$_tmp_bin" "$_target_bin"
      RUNNER_KIND="botvis-server"
      RUNNER_BIN="$_target_bin"
    else
      printf 'No running Botvis server or installed botvis/t3 CLI was found on this remote host. Start a Botvis server on the remote host or install the botvis/t3 CLI, then try again.\n' >&2
      exit 1
    fi
  fi
  SERVER_HOME="${BOTVIS_HOME:-${T3CODE_HOME:-$HOME/.botvis}}"
  STATE_DIR="$SERVER_HOME/ssh-launch/$STATE_KEY"
  mkdir -p "$STATE_DIR"
  PREF_PORT="$(cat "$STATE_DIR/port" 2>/dev/null || true)"
  if [ -z "$PREF_PORT" ]; then
    PREF_PORT="3773"
  fi
  REMOTE_PORT="$(pick_free_port "$PREF_PORT")"
  LOG_FILE="$STATE_DIR/server.log"
  rm -f "$LOG_FILE"
  if [ "$RUNNER_KIND" = "botvis-server" ]; then
    nohup env T3CODE_NO_BROWSER=1 BOTVIS_NO_BROWSER=1 "$RUNNER_BIN" --host 127.0.0.1 --port "$REMOTE_PORT" --base-dir "$SERVER_HOME" >>"$LOG_FILE" 2>&1 < /dev/null &
  else
    nohup env T3CODE_NO_BROWSER=1 BOTVIS_NO_BROWSER=1 sh -c 'exec "$@"' _ "$RUNNER_BIN" ${RUNNER_SCRIPT:+"$RUNNER_SCRIPT"} serve --host 127.0.0.1 --port "$REMOTE_PORT" --base-dir "$SERVER_HOME" >>"$LOG_FILE" 2>&1 < /dev/null &
  fi
  REMOTE_PID="$!"
  printf '%s\n' "$REMOTE_PID" >"$STATE_DIR/pid"
  printf '%s\n' "$REMOTE_PORT" >"$STATE_DIR/port"
  printf 'managed\n' >"$STATE_DIR/managed"
  _waited=0
  _ready=0
  while [ "$_waited" -lt 150 ]; do
    if probe_http "$REMOTE_PORT"; then
      _ready=1
      break
    fi
    if ! kill -0 "$REMOTE_PID" 2>/dev/null; then
      break
    fi
    sleep 0.2
    _waited=$((_waited + 1))
  done
  if [ "$_ready" -ne 1 ]; then
    printf 'Remote Botvis server did not become ready on 127.0.0.1:%s.\n' "$REMOTE_PORT" >&2
    if [ -s "$LOG_FILE" ]; then
      tail -n 60 "$LOG_FILE" >&2 2>/dev/null || true
    fi
    kill "$REMOTE_PID" 2>/dev/null || true
    rm -f "$STATE_DIR/pid" "$STATE_DIR/port" "$STATE_DIR/managed"
    exit 1
  fi
  SERVER_KIND="managed"
fi

_esc_home="$(printf '%s' "$SERVER_HOME" | sed 's/\\/\\\\/g; s/"/\\"/g')"
printf '{"remotePort":%s,"serverKind":"%s","serverHome":"%s"}\n' "$REMOTE_PORT" "${SERVER_KIND:-external}" "$_esc_home"
`

const remotePairingScript = `set -eu
` + remotePathHydrationSnippet + `
STATE_KEY="$1"
SERVER_HOME="${2:-}"
if [ -z "$SERVER_HOME" ]; then
  if [ -f "$HOME/.botvis/userdata/server-runtime.json" ]; then
    SERVER_HOME="$HOME/.botvis"
  elif [ -f "$HOME/.t3/userdata/server-runtime.json" ]; then
    SERVER_HOME="$HOME/.t3"
  else
    SERVER_HOME="${BOTVIS_HOME:-${T3CODE_HOME:-$HOME/.botvis}}"
  fi
fi

ADOPTED_PID=""
if [ -f "$SERVER_HOME/userdata/server-runtime.json" ]; then
  ADOPTED_PID="$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$SERVER_HOME/userdata/server-runtime.json" | head -n 1)"
fi
if [ -z "$ADOPTED_PID" ] && [ -f "$SERVER_HOME/ssh-launch/$STATE_KEY/pid" ]; then
  ADOPTED_PID="$(cat "$SERVER_HOME/ssh-launch/$STATE_KEY/pid" 2>/dev/null || true)"
fi

` + remoteRunnerDiscoverySnippet + `

if ! discover_runner; then
  printf 'Could not find a botvis or t3 CLI on the remote host to issue a pairing token.\n' >&2
  exit 1
fi

if [ "$RUNNER_KIND" = "botvis-server" ]; then
  "$RUNNER_BIN" pair --base-dir "$SERVER_HOME" --json
else
  run_cli auth pairing create --base-dir "$SERVER_HOME" --json
fi
`

const remoteHostProbeScript = `set -eu
_host="$(hostname 2>/dev/null || uname -n 2>/dev/null || echo '')"
_os="$(uname -s 2>/dev/null || echo '')"
_arch="$(uname -m 2>/dev/null || echo '')"
_has=false
` + remotePathHydrationSnippet + `
` + remoteRunnerDiscoverySnippet + `
if discover_runner; then
  _has=true
fi
_esc_host="$(printf '%s' "$_host" | tr -d '\r\n"' )"
_esc_os="$(printf '%s' "$_os" | tr -d '\r\n"' )"
_esc_arch="$(printf '%s' "$_arch" | tr -d '\r\n"' )"
printf '{"hostname":"%s","os":"%s","arch":"%s","hasBotvisServer":%s}\n' "$_esc_host" "$_esc_os" "$_esc_arch" "$_has"
`

// TestHost verifies SSH connectivity to target without installing or mutating anything on the remote host.
func (m *sshTunnelManager) TestHost(ctx context.Context, target DesktopSSHTarget) DesktopSSHHostTestResult {
	resolved := normalizeSSHTarget(target)
	if resolved.Alias == "" {
		return DesktopSSHHostTestResult{OK: false, Error: "SSH target is missing its alias or hostname"}
	}
	var authSecret *string
	stdout, err := m.runSSHWithAuth(ctx, resolved, []string{"sh", "-s"}, remoteHostProbeScript, &authSecret)
	if err != nil {
		return DesktopSSHHostTestResult{OK: false, Error: err.Error()}
	}
	var parsed struct {
		Hostname        string `json:"hostname"`
		OS              string `json:"os"`
		Arch            string `json:"arch"`
		HasBotvisServer bool   `json:"hasBotvisServer"`
	}
	if err := extractLastJSONObject(stdout, &parsed); err != nil {
		return DesktopSSHHostTestResult{
			OK:       true,
			Hostname: resolved.Hostname,
		}
	}
	return DesktopSSHHostTestResult{
		OK:              true,
		Hostname:        parsed.Hostname,
		OS:              parsed.OS,
		Arch:            parsed.Arch,
		HasBotvisServer: parsed.HasBotvisServer,
	}
}

// OpenTerminal launches the user's native terminal emulator with an interactive SSH session to target.
func (m *sshTunnelManager) OpenTerminal(target DesktopSSHTarget) error {
	resolved := normalizeSSHTarget(target)
	hostSpec, err := buildSSHHostSpec(resolved)
	if err != nil {
		return err
	}
	sshArgs := []string{"ssh"}
	if resolved.Port != nil && *resolved.Port > 0 {
		sshArgs = append(sshArgs, "-p", strconv.Itoa(*resolved.Port))
	}
	sshArgs = append(sshArgs, hostSpec)

	switch runtime.GOOS {
	case "darwin":
		var quoted []string
		for _, a := range sshArgs {
			quoted = append(quoted, shellSingleQuote(a))
		}
		shellCmd := strings.Join(quoted, " ")
		appleScriptCmd := strings.ReplaceAll(strings.ReplaceAll(shellCmd, "\\", "\\\\"), "\"", "\\\"")
		script := fmt.Sprintf(`tell application "Terminal"
activate
do script "%s"
end tell`, appleScriptCmd)
		return exec.Command("osascript", "-e", script).Start()
	case "windows":
		cmdArgs := append([]string{"/c", "start", ""}, sshArgs...)
		return exec.Command("cmd", cmdArgs...).Start()
	default:
		candidates := [][]string{
			append([]string{"x-terminal-emulator", "-e"}, sshArgs...),
			append([]string{"gnome-terminal", "--"}, sshArgs...),
			append([]string{"konsole", "-e"}, sshArgs...),
			append([]string{"xterm", "-e"}, sshArgs...),
		}
		for _, c := range candidates {
			if _, err := exec.LookPath(c[0]); err == nil {
				return exec.Command(c[0], c[1:]...).Start()
			}
		}
		return fmt.Errorf("no supported terminal emulator found to run: %s", strings.Join(sshArgs, " "))
	}
}

const remoteStopScript = `set -eu
STATE_KEY="$1"
SERVER_HOME="${2:-$HOME/.botvis}"
STATE_DIR="$SERVER_HOME/ssh-launch/$STATE_KEY"
PID_FILE="$STATE_DIR/pid"
PORT_FILE="$STATE_DIR/port"
MANAGED_FILE="$STATE_DIR/managed"
REMOTE_MANAGED="$(cat "$MANAGED_FILE" 2>/dev/null || true)"
REMOTE_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
if [ "$REMOTE_MANAGED" = "managed" ] && [ -n "$REMOTE_PID" ] && kill -0 "$REMOTE_PID" 2>/dev/null; then
  kill "$REMOTE_PID" 2>/dev/null || true
  _i=0
  while kill -0 "$REMOTE_PID" 2>/dev/null && [ "$_i" -lt 20 ]; do
    _i=$((_i + 1))
    sleep 0.1
  done
fi
rm -f "$PID_FILE" "$PORT_FILE" "$MANAGED_FILE"
printf '{"stopped":true}\n'
`
