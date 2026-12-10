package shell

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestFakeSSHHelper is invoked as a subprocess by a tiny wrapper script in SSH tunnel tests.
// It simulates `ssh -G`, remote command execution (launch/pairing/stop), password auth via
// SSH_ASKPASS, host key errors, and real TCP port forwarding for `-L 127.0.0.1:local:127.0.0.1:remote`.
func TestFakeSSHHelper(t *testing.T) {
	if os.Getenv("BOTVIS_TEST_FAKE_SSH") != "1" {
		return
	}
	args := os.Args[1:]
	// Strip `-test.run=...` flags added by `go test`.
	for i, a := range args {
		if a == "--" {
			args = args[i+1:]
			break
		}
	}

	// 1. Handle `ssh -G`
	for _, a := range args {
		if a == "-G" {
			fmt.Println("hostname 106.10.20.30")
			fmt.Println("user root")
			fmt.Println("port 22")
			os.Exit(0)
		}
	}

	// 2. Simulate host key error if requested
	if os.Getenv("FAKE_SSH_HOST_KEY_ERROR") == "1" {
		fmt.Fprintln(os.Stderr, "Host key verification failed.")
		os.Exit(255)
	}

	// 3. Simulate password auth via SSH_ASKPASS if required
	if wantSecret := os.Getenv("FAKE_SSH_REQUIRE_PASSWORD"); wantSecret != "" {
		askpass := os.Getenv("SSH_ASKPASS")
		if askpass == "" {
			fmt.Fprintln(os.Stderr, "Permission denied (publickey,password).")
			os.Exit(255)
		}
		out, err := exec.Command(askpass, "root@106's password:").Output()
		if err != nil || strings.TrimSpace(string(out)) != wantSecret {
			fmt.Fprintln(os.Stderr, "Permission denied, please try again.")
			os.Exit(255)
		}
	}

	// 4. Handle tunnel forward `-L local:remote`
	for i := 0; i < len(args)-1; i++ {
		if args[i] == "-L" {
			spec := args[i+1]
			parts := strings.Split(spec, ":")
			if len(parts) != 4 {
				fmt.Fprintf(os.Stderr, "invalid -L spec: %s\n", spec)
				os.Exit(2)
			}
			localAddr := parts[0] + ":" + parts[1]
			remoteAddr := parts[2] + ":" + parts[3]
			ln, err := net.Listen("tcp", localAddr)
			if err != nil {
				fmt.Fprintf(os.Stderr, "listen %s: %v\n", localAddr, err)
				os.Exit(255)
			}
			for {
				conn, err := ln.Accept()
				if err != nil {
					os.Exit(0)
				}
				go func(c net.Conn) {
					defer c.Close()
					dst, err := net.Dial("tcp", remoteAddr)
					if err != nil {
						return
					}
					defer dst.Close()
					done := make(chan struct{}, 2)
					go func() { _, _ = io.Copy(dst, c); done <- struct{}{} }()
					go func() { _, _ = io.Copy(c, dst); done <- struct{}{} }()
					<-done
				}(conn)
			}
		}
	}

	// 5. Handle remote stdin scripts (launch / pairing / stop)
	stdinBytes, _ := io.ReadAll(os.Stdin)
	stdinStr := string(stdinBytes)
	switch {
	case strings.Contains(stdinStr, "auth pairing create"):
		fmt.Println(`{"credential":"pair_test_cred_123"}`)
		os.Exit(0)
	case strings.Contains(stdinStr, `"stopped":true`):
		fmt.Println(`{"stopped":true}`)
		os.Exit(0)
	default:
		remotePort := os.Getenv("FAKE_SSH_REMOTE_PORT")
		if remotePort == "" {
			remotePort = "3773"
		}
		serverKind := os.Getenv("FAKE_SSH_SERVER_KIND")
		if serverKind == "" {
			serverKind = "external"
		}
		fmt.Printf("{\"remotePort\":%s,\"serverKind\":\"%s\",\"serverHome\":\"/root/.botvis\"}\n", remotePort, serverKind)
		os.Exit(0)
	}
}

func writeFakeSSHWrapper(t *testing.T, extraEnv map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	wrapperPath := filepath.Join(dir, "fake-ssh.sh")
	var envLines strings.Builder
	envLines.WriteString("#!/bin/sh\n")
	envLines.WriteString("export BOTVIS_TEST_FAKE_SSH=1\n")
	for k, v := range extraEnv {
		envLines.WriteString(fmt.Sprintf("export %s=%s\n", k, shellSingleQuote(v)))
	}
	envLines.WriteString(fmt.Sprintf("exec %s -test.run=^TestFakeSSHHelper$ -- \"$@\"\n", shellSingleQuote(os.Args[0])))
	if err := os.WriteFile(wrapperPath, []byte(envLines.String()), 0o700); err != nil {
		t.Fatalf("write fake ssh wrapper: %v", err)
	}
	return wrapperPath
}

func startMockRemoteBotvisServer(t *testing.T) (*httptest.Server, int) {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/t3/environment", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"environmentId":"env-remote-106","label":"106-vps","serverVersion":"0.1.0"}`))
	})
	mux.HandleFunc("/oauth/token", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"bearer-remote-106","token_type":"Bearer"}`))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	_, portStr, err := net.SplitHostPort(srv.Listener.Addr().String())
	if err != nil {
		t.Fatalf("split remote addr: %v", err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatalf("parse remote port: %v", err)
	}
	return srv, port
}

func postIPCJSON(t *testing.T, baseURL, nonce, action string, payload any) (*http.Response, []byte) {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	req, err := http.NewRequest(http.MethodPost, baseURL+IPCPrefix+action, bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(BridgeNonceHeader, nonce)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", action, err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	return resp, body
}

func TestSSHEnvironmentEnsureReuseAndDisconnect(t *testing.T) {
	_, remotePort := startMockRemoteBotvisServer(t)
	fakeSSH := writeFakeSSHWrapper(t, map[string]string{
		"FAKE_SSH_REMOTE_PORT": strconv.Itoa(remotePort),
		"FAKE_SSH_SERVER_KIND": "external",
	})

	h, err := NewAssetHandler(AssetHandlerOptions{
		DesktopStateDir: t.TempDir(),
		BridgeNonce:     "ssh-test-nonce",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()
	h.sshManager.sshBin = fakeSSH

	srv := httptest.NewServer(h)
	defer srv.Close()

	user := "root"
	port := 22
	target := DesktopSSHTarget{
		Alias:    "106",
		Hostname: "106",
		Username: &user,
		Port:     &port,
	}

	// 1. Ensure with issuePairingToken: true
	resp, body := postIPCJSON(t, srv.URL, "ssh-test-nonce", "ensureSshEnvironment", map[string]any{
		"target":  target,
		"options": map[string]any{"issuePairingToken": true},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("ensureSshEnvironment expected 200, got %d: %s", resp.StatusCode, string(body))
	}
	var boot DesktopSSHBootstrap
	if err := json.Unmarshal(body, &boot); err != nil {
		t.Fatalf("unmarshal bootstrap: %v", err)
	}
	if boot.PairingToken == nil || *boot.PairingToken != "pair_test_cred_123" {
		t.Fatalf("expected pairingToken pair_test_cred_123, got %v", boot.PairingToken)
	}
	if boot.RemotePort != remotePort {
		t.Fatalf("expected remotePort %d, got %d", remotePort, boot.RemotePort)
	}
	if !strings.HasPrefix(boot.HTTPBaseURL, "http://127.0.0.1:") {
		t.Fatalf("unexpected httpBaseUrl: %q", boot.HTTPBaseURL)
	}
	if !strings.HasPrefix(boot.WSBaseURL, "ws://127.0.0.1:") {
		t.Fatalf("unexpected wsBaseUrl: %q", boot.WSBaseURL)
	}

	// 2. Verify fetchSshEnvironmentDescriptor works through the live forwarded tunnel
	descResp, descBody := postIPCJSON(t, srv.URL, "ssh-test-nonce", "fetchSshEnvironmentDescriptor", map[string]any{
		"httpBaseUrl": boot.HTTPBaseURL,
	})
	if descResp.StatusCode != http.StatusOK {
		t.Fatalf("fetchSshEnvironmentDescriptor got %d: %s", descResp.StatusCode, string(descBody))
	}
	if !strings.Contains(string(descBody), "env-remote-106") {
		t.Fatalf("unexpected descriptor body: %s", string(descBody))
	}

	// 3. Re-calling ensureSshEnvironment with issuePairingToken: false reuses the exact same tunnel
	resp2, body2 := postIPCJSON(t, srv.URL, "ssh-test-nonce", "ensureSshEnvironment", map[string]any{
		"target":  target,
		"options": map[string]any{"issuePairingToken": false},
	})
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("second ensureSshEnvironment got %d: %s", resp2.StatusCode, string(body2))
	}
	var boot2 DesktopSSHBootstrap
	if err := json.Unmarshal(body2, &boot2); err != nil {
		t.Fatalf("unmarshal second bootstrap: %v", err)
	}
	if boot2.HTTPBaseURL != boot.HTTPBaseURL {
		t.Fatalf("expected tunnel reuse %q, got %q", boot.HTTPBaseURL, boot2.HTTPBaseURL)
	}
	if boot2.PairingToken != nil {
		t.Fatalf("expected nil pairingToken when issuePairingToken=false, got %q", *boot2.PairingToken)
	}

	// 4. Disconnect tears down the tunnel
	discResp, discBody := postIPCJSON(t, srv.URL, "ssh-test-nonce", "disconnectSshEnvironment", map[string]any{
		"target": target,
	})
	if discResp.StatusCode != http.StatusNoContent {
		t.Fatalf("disconnectSshEnvironment expected 204, got %d: %s", discResp.StatusCode, string(discBody))
	}
	if h.sshManager.probeLoopbackHTTP(context.Background(), boot.HTTPBaseURL) {
		t.Fatalf("expected tunnel at %s to be closed after disconnect", boot.HTTPBaseURL)
	}
}

func TestSSHEnvironmentPasswordPromptOverSSE(t *testing.T) {
	_, remotePort := startMockRemoteBotvisServer(t)
	fakeSSH := writeFakeSSHWrapper(t, map[string]string{
		"FAKE_SSH_REMOTE_PORT":      strconv.Itoa(remotePort),
		"FAKE_SSH_REQUIRE_PASSWORD": "s3cr3t-pass",
	})

	h, err := NewAssetHandler(AssetHandlerOptions{
		DesktopStateDir: t.TempDir(),
		BridgeNonce:     "ssh-pw-nonce",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()
	h.sshManager.sshBin = fakeSSH

	srv := httptest.NewServer(h)
	defer srv.Close()

	// Subscribe to sshEvents SSE stream
	sseCtx, sseCancel := context.WithCancel(context.Background())
	defer sseCancel()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+IPCPrefix+"sshEvents?nonce=ssh-pw-nonce", nil)
	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatalf("GET sshEvents: %v", err)
	}
	defer sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK {
		t.Fatalf("sshEvents expected 200, got %d", sseResp.StatusCode)
	}

	eventsCh := make(chan sshEventEnvelope, 8)
	go func() {
		scanner := bufio.NewScanner(sseResp.Body)
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "data: ") {
				var ev sshEventEnvelope
				if json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev) == nil {
					eventsCh <- ev
				}
			}
		}
	}()

	// Wait briefly for SSE subscriber to register
	deadline := time.Now().Add(2 * time.Second)
	for !h.sshManager.hasEventSubscribers() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}

	user := "root"
	port := 22
	target := DesktopSSHTarget{Alias: "106", Hostname: "106", Username: &user, Port: &port}

	type ensureResult struct {
		status int
		body   []byte
	}
	resCh := make(chan ensureResult, 1)
	go func() {
		resp, body := postIPCJSON(t, srv.URL, "ssh-pw-nonce", "ensureSshEnvironment", map[string]any{
			"target":  target,
			"options": map[string]any{"issuePairingToken": true},
		})
		resCh <- ensureResult{status: resp.StatusCode, body: body}
	}()

	// Expect password prompt event
	var promptEv sshEventEnvelope
	select {
	case promptEv = <-eventsCh:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for SSH password prompt SSE event")
	}
	if promptEv.Type != "prompt" || promptEv.Request == nil || promptEv.Request.RequestID == "" {
		t.Fatalf("unexpected SSE event: %+v", promptEv)
	}

	// Respond with the right password
	pw := "s3cr3t-pass"
	resolveResp, resolveBody := postIPCJSON(t, srv.URL, "ssh-pw-nonce", "resolveSshPasswordPrompt", map[string]any{
		"requestId": promptEv.Request.RequestID,
		"password":  pw,
	})
	if resolveResp.StatusCode != http.StatusNoContent {
		t.Fatalf("resolveSshPasswordPrompt got %d: %s", resolveResp.StatusCode, string(resolveBody))
	}

	// Expect settled event
	select {
	case settledEv := <-eventsCh:
		if settledEv.Type != "settled" || settledEv.RequestID != promptEv.Request.RequestID {
			t.Fatalf("expected settled event for %s, got %+v", promptEv.Request.RequestID, settledEv)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for SSH prompt settled SSE event")
	}

	// Expect ensureSshEnvironment to succeed
	select {
	case res := <-resCh:
		if res.status != http.StatusOK {
			t.Fatalf("ensureSshEnvironment after password expected 200, got %d: %s", res.status, string(res.body))
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for ensureSshEnvironment result")
	}
}

func TestSSHEnvironmentHostKeyVerificationError(t *testing.T) {
	fakeSSH := writeFakeSSHWrapper(t, map[string]string{
		"FAKE_SSH_HOST_KEY_ERROR": "1",
	})
	h, err := NewAssetHandler(AssetHandlerOptions{
		DesktopStateDir: t.TempDir(),
		BridgeNonce:     "ssh-hk-nonce",
	})
	if err != nil {
		t.Fatalf("NewAssetHandler: %v", err)
	}
	defer h.Close()
	h.sshManager.sshBin = fakeSSH

	srv := httptest.NewServer(h)
	defer srv.Close()

	user := "root"
	port := 22
	resp, body := postIPCJSON(t, srv.URL, "ssh-hk-nonce", "ensureSshEnvironment", map[string]any{
		"target": DesktopSSHTarget{Alias: "106", Hostname: "106", Username: &user, Port: &port},
	})
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("expected 502 on host key error, got %d: %s", resp.StatusCode, string(body))
	}
	if !strings.Contains(string(body), "verify the host key") || !strings.Contains(string(body), "ssh -p 22 root@106") {
		t.Fatalf("expected actionable host key guidance, got: %s", string(body))
	}
}
