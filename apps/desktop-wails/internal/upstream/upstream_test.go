package upstream

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSupervisorStandaloneMode(t *testing.T) {
	t.Setenv("BOTVIS_UPSTREAM_URL", "")
	sup := NewSupervisor(Options{
		Standalone: true,
		BaseDir:    t.TempDir(),
	})
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start standalone: %v", err)
	}
	defer func() { _ = sup.Stop(context.Background()) }()

	st := sup.Status()
	if st.Mode != "standalone" || st.Enabled || st.Ready {
		t.Fatalf("unexpected standalone status: %+v", st)
	}
	if sup.IsReady() {
		t.Fatalf("expected IsReady() == false in standalone")
	}

	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/.well-known/t3/environment", nil)
	sup.ReverseProxy().ServeHTTP(rr, req)
	if rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 in standalone ReverseProxy, got %d", rr.Code)
	}

	provs, err := sup.FetchProviders(context.Background())
	if err != nil || len(provs) != 0 {
		t.Fatalf("expected empty providers in standalone, got (%v, %v)", provs, err)
	}
}

func TestSupervisorExternalURLProxyWebSocketAndFetchProviders(t *testing.T) {
	// Mock upstream HTTP + WebSocket upgrade server.
	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/t3/environment":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"environmentId":"env-ext-1","serverVersion":"0.0.45"}`))
		case "/api/extensions/botvis.core/providers":
			if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
				http.Error(w, "missing auth", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"providers":[{"id":"codex","name":"Codex CLI","available":true,"authenticated":true,"installed":true,"models":["gpt-5.3-codex"]}]}`))
		case "/ws":
			if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
				http.Error(w, "expected websocket upgrade", http.StatusBadRequest)
				return
			}
			hj, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "hijack unsupported", http.StatusInternalServerError)
				return
			}
			conn, rw, err := hj.Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			key := r.Header.Get("Sec-WebSocket-Key")
			h := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
			accept := base64.StdEncoding.EncodeToString(h[:])
			_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\n" +
				"Upgrade: websocket\r\n" +
				"Connection: Upgrade\r\n" +
				"Sec-WebSocket-Accept: " + accept + "\r\n\r\n")
			_ = rw.Flush()
			// Echo bytes back over the upgraded raw socket to prove bidirectional WS tunneling.
			_, _ = io.Copy(conn, conn)
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockSrv.Close()

	sup := NewSupervisor(Options{
		ExternalURL:      mockSrv.URL,
		BootstrapSecret:  "test-boot-secret",
		BaseDir:          t.TempDir(),
		ReadinessTimeout: 5 * time.Second,
		PollInterval:     20 * time.Millisecond,
	})
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start external: %v", err)
	}
	defer func() { _ = sup.Stop(context.Background()) }()

	st := sup.Status()
	if st.Mode != "external" || !st.Ready || st.EnvironmentID != "env-ext-1" || st.ServerVersion != "0.0.45" {
		t.Fatalf("unexpected external status: %+v", st)
	}

	providers, err := sup.FetchProviders(context.Background())
	if err != nil {
		t.Fatalf("FetchProviders: %v", err)
	}
	if len(providers) != 1 || providers[0].ID != "codex" || providers[0].Source != "upcomputer" {
		t.Fatalf("unexpected providers: %+v", providers)
	}

	// Verify stdlib httputil.ReverseProxy handles WebSocket 101 upgrade & bidirectional tunnel.
	proxySrv := httptest.NewServer(sup.ReverseProxy())
	defer proxySrv.Close()

	conn, err := net.DialTimeout("tcp", strings.TrimPrefix(proxySrv.URL, "http://"), 2*time.Second)
	if err != nil {
		t.Fatalf("dial proxySrv: %v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))

	_, err = conn.Write([]byte("GET /ws HTTP/1.1\r\n" +
		"Host: localhost\r\n" +
		"Connection: Upgrade\r\n" +
		"Upgrade: websocket\r\n" +
		"Sec-WebSocket-Version: 13\r\n" +
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"))
	if err != nil {
		t.Fatalf("write upgrade request: %v", err)
	}

	reader := bufio.NewReader(conn)
	statusLine, err := reader.ReadString('\n')
	if err != nil || !strings.Contains(statusLine, "101 Switching Protocols") {
		t.Fatalf("expected 101 Switching Protocols, got %q (err=%v)", statusLine, err)
	}
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("read upgrade headers: %v", err)
		}
		if line == "\r\n" {
			break
		}
	}

	const pingPayload = "hello-ws-tunnel"
	if _, err := conn.Write([]byte(pingPayload)); err != nil {
		t.Fatalf("write ws payload: %v", err)
	}
	echoBuf := make([]byte, len(pingPayload))
	if _, err := io.ReadFull(reader, echoBuf); err != nil {
		t.Fatalf("read echoed ws payload: %v", err)
	}
	if string(echoBuf) != pingPayload {
		t.Fatalf("expected echoed %q, got %q", pingPayload, string(echoBuf))
	}
}

func TestSupervisorManagedNodeProcessBootstrapAndShutdownHandshake(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node binary not available in PATH")
	}
	t.Setenv("BOTVIS_UPSTREAM_URL", "")

	tmpDir := t.TempDir()
	markerFile := filepath.Join(tmpDir, "shutdown-marker.txt")
	entryScript := filepath.Join(tmpDir, "fake-upstream.mjs")

	// Realistic Node script implementing --bootstrap-fd <fd> (matching apps/server/src/bootstrap.ts
	// /dev/fd/<fd> + readline), fd 4 telemetry shutdown, /oauth/token, and /api/auth/session.
	script := `
import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import readline from "node:readline";

const markerFile = process.env.TEST_MARKER_FILE;
const fdArgIdx = process.argv.indexOf("--bootstrap-fd");
const bootFd = fdArgIdx >= 0 ? Number(process.argv[fdArgIdx + 1]) : 0;
const streamFd = fs.openSync("/dev/fd/" + bootFd, "r");
const bootStream = fs.createReadStream("", { fd: streamFd, encoding: "utf8", autoClose: true });
const rl = readline.createInterface({ input: bootStream, crlfDelay: Infinity });
rl.once("line", (line) => {
  const boot = JSON.parse(line);
  rl.close();
  bootStream.destroy();

  const issuedTokens = new Set(["up_tok_desktop_1"]);
  const server = http.createServer((req, res) => {
    if (req.url === "/.well-known/t3/environment") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ environmentId: "env-node-mock", serverVersion: "1.2.3", t3Home: boot.t3Home }));
      return;
    }
    if (req.url === "/oauth/token" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const params = new URLSearchParams(raw);
        if (params.get("subject_token") !== boot.desktopBootstrapToken) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_credential" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          access_token: "up_tok_desktop_1",
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "access:write orchestration:operate orchestration:read"
        }));
      });
      return;
    }
    if (req.url === "/api/auth/session") {
      const authz = req.headers.authorization || "";
      const tok = authz.startsWith("Bearer ") ? authz.slice(7) : "";
      res.writeHead(200, { "content-type": "application/json" });
      if (issuedTokens.has(tok)) {
        res.end(JSON.stringify({
          authenticated: true,
          scopes: ["access:write", "orchestration:operate", "orchestration:read"],
          permissions: ["access:write", "orchestration:operate", "orchestration:read"],
          sessionMethod: "bearer-access-token"
        }));
      } else {
        res.end(JSON.stringify({ authenticated: false }));
      }
      return;
    }
    if (req.url === "/api/extensions/botvis.core/providers") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ providers: [{ id: "claude", name: "Claude", available: true, models: ["claude-sonnet-4-5"] }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(boot.port, boot.host, () => {
    if (boot.desktopTelemetryFd) {
      const sock = new net.Socket({ fd: boot.desktopTelemetryFd, readable: true, writable: false });
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        for (const msgLine of buf.split("\n")) {
          if (!msgLine.trim()) continue;
          const msg = JSON.parse(msgLine);
          if (msg.type === "desktopShutdownRequest") {
            fs.writeFileSync(markerFile, JSON.stringify({
              t3Home: boot.t3Home,
              type: msg.type,
              bootFd,
              shellEnvironmentPrepared: boot.shellEnvironmentPrepared,
            }));
            server.close(() => process.exit(0));
          }
        }
      });
    }
  });
});
`
	if err := os.WriteFile(entryScript, []byte(script), 0o600); err != nil {
		t.Fatalf("write fake-upstream.mjs: %v", err)
	}
	t.Setenv("TEST_MARKER_FILE", markerFile)

	sup := NewSupervisor(Options{
		EntryPath:        entryScript,
		RepoRoot:         tmpDir,
		BaseDir:          tmpDir,
		BootstrapSecret:  "managed-secret",
		ReadinessTimeout: 8 * time.Second,
		PollInterval:     25 * time.Millisecond,
		StopGraceTimeout: 4 * time.Second,
	})

	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start managed node: %v", err)
	}

	st := sup.Status()
	if st.Mode != "managed" || !st.Running || !st.Ready || st.PID == 0 || st.EnvironmentID != "env-node-mock" {
		t.Fatalf("unexpected managed status: %+v", st)
	}

	provs, err := sup.FetchProviders(context.Background())
	if err != nil || len(provs) != 1 || provs[0].ID != "claude" {
		t.Fatalf("FetchProviders managed mismatch: (%+v, %v)", provs, err)
	}

	tok, err := sup.ExchangeDesktopBearerToken(context.Background())
	if err != nil || tok != "up_tok_desktop_1" {
		t.Fatalf("ExchangeDesktopBearerToken mismatch: (%q, %v)", tok, err)
	}
	if scopes, ok := sup.ValidateAccessToken(context.Background(), tok); !ok || len(scopes) == 0 {
		t.Fatalf("ValidateAccessToken failed for exchanged token: (%v, %v)", scopes, ok)
	}
	if _, ok := sup.ValidateAccessToken(context.Background(), "invalid-token"); ok {
		t.Fatalf("ValidateAccessToken should reject unknown token")
	}

	if err := sup.Stop(context.Background()); err != nil {
		t.Fatalf("Stop managed node: %v", err)
	}

	markerBytes, err := os.ReadFile(markerFile)
	if err != nil {
		t.Fatalf("expected graceful shutdown marker file written via desktopShutdownRequest: %v", err)
	}
	var marker map[string]any
	if err := json.Unmarshal(markerBytes, &marker); err != nil {
		t.Fatalf("decode marker: %v", err)
	}
	if marker["t3Home"] != tmpDir || marker["type"] != "desktopShutdownRequest" {
		t.Fatalf("unexpected marker contents: %+v", marker)
	}
	if prepared, ok := marker["shellEnvironmentPrepared"].(bool); !ok || prepared {
		t.Fatalf("expected shellEnvironmentPrepared=false so upstream server hydrates login shell PATH, got %#v", marker["shellEnvironmentPrepared"])
	}
}

func TestSupervisorRealUpstreamBinMjs(t *testing.T) {
	if os.Getenv("BOTVIS_TEST_REAL_UPSTREAM") != "1" {
		t.Skip("set BOTVIS_TEST_REAL_UPSTREAM=1 to run live apps/server/dist/bin.mjs integration test")
	}
	repoRoot, err := filepath.Abs(filepath.Join("..", "..", "..", ".."))
	if err != nil {
		t.Fatalf("resolve repoRoot: %v", err)
	}
	entryPath := filepath.Join(repoRoot, "apps", "server", "dist", "bin.mjs")
	if _, err := os.Stat(entryPath); err != nil {
		t.Skipf("real upstream entry %s not built: %v", entryPath, err)
	}

	tmpDir := t.TempDir()
	t.Setenv("BOTVIS_UPSTREAM_URL", "")
	t.Setenv("BOTVIS_HOME", tmpDir)
	t.Setenv("BOTVIS_HOME_DIR", tmpDir)
	t.Setenv("UPCOMPUTER_HOME", tmpDir)
	t.Setenv("T3CODE_HOME", tmpDir)

	sup := NewSupervisor(Options{
		EntryPath:        entryPath,
		RepoRoot:         repoRoot,
		BaseDir:          tmpDir,
		BootstrapSecret:  "real-upstream-test-secret",
		ReadinessTimeout: 30 * time.Second,
		PollInterval:     100 * time.Millisecond,
		StopGraceTimeout: 6 * time.Second,
	})
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start real bin.mjs: %v (status=%+v)", err, sup.Status())
	}
	defer func() {
		if err := sup.Stop(context.Background()); err != nil {
			t.Errorf("Stop real bin.mjs: %v", err)
		}
	}()

	st := sup.Status()
	if !st.Ready || st.EnvironmentID == "" {
		t.Fatalf("expected ready real upstream with environmentId, got %+v", st)
	}

	provs, err := sup.FetchProviders(context.Background())
	if err != nil {
		t.Fatalf("FetchProviders real bin.mjs: %v", err)
	}
	t.Logf("Real upstream status=%+v providers=%d", st, len(provs))

	tok, err := sup.ExchangeDesktopBearerToken(context.Background())
	if err != nil || tok == "" {
		t.Fatalf("ExchangeDesktopBearerToken real bin.mjs: (%q, %v)", tok, err)
	}
	if scopes, ok := sup.ValidateAccessToken(context.Background(), tok); !ok || len(scopes) == 0 {
		t.Fatalf("ValidateAccessToken real bin.mjs failed: (%v, %v)", scopes, ok)
	}
}

func TestSupervisorBuildChildEnvPassesBackendURLAndDesktopVersion(t *testing.T) {
	envMap := func(entries []string) map[string]string {
		m := make(map[string]string, len(entries))
		for _, e := range entries {
			if k, v, ok := strings.Cut(e, "="); ok {
				m[k] = v
			}
		}
		return m
	}

	t.Run("injects backend URL and desktop version when unset in env", func(t *testing.T) {
		orig, had := os.LookupEnv("BOTVIS_BACKEND_URL")
		_ = os.Unsetenv("BOTVIS_BACKEND_URL")
		t.Cleanup(func() {
			if had {
				_ = os.Setenv("BOTVIS_BACKEND_URL", orig)
			} else {
				_ = os.Unsetenv("BOTVIS_BACKEND_URL")
			}
		})

		sup := NewSupervisor(Options{
			BaseDir:        t.TempDir(),
			BackendURL:     "https://botvis.dev",
			DesktopVersion: "0.2.0",
		})
		got := envMap(sup.buildChildEnv())
		if got["BOTVIS_BACKEND_URL"] != "https://botvis.dev" {
			t.Fatalf("expected BOTVIS_BACKEND_URL=https://botvis.dev, got %q", got["BOTVIS_BACKEND_URL"])
		}
		if got["T3CODE_DESKTOP_VERSION"] != "0.2.0" {
			t.Fatalf("expected T3CODE_DESKTOP_VERSION=0.2.0, got %q", got["T3CODE_DESKTOP_VERSION"])
		}
		if got["BOTVIS_DATA_DIR"] != sup.opts.BaseDir {
			t.Fatalf("expected BOTVIS_DATA_DIR to default to BaseDir %q, got %q", sup.opts.BaseDir, got["BOTVIS_DATA_DIR"])
		}
	})

	t.Run("prefers explicit DataDir over BaseDir for BOTVIS_DATA_DIR", func(t *testing.T) {
		baseDir := t.TempDir()
		dataDir := t.TempDir()
		sup := NewSupervisor(Options{
			BaseDir: baseDir,
			DataDir: dataDir,
		})
		got := envMap(sup.buildChildEnv())
		if got["BOTVIS_DATA_DIR"] != dataDir {
			t.Fatalf("expected BOTVIS_DATA_DIR=%q, got %q", dataDir, got["BOTVIS_DATA_DIR"])
		}
		if got["BOTVIS_HOME"] != baseDir {
			t.Fatalf("expected BOTVIS_HOME=%q, got %q", baseDir, got["BOTVIS_HOME"])
		}
	})

	t.Run("preserves existing BOTVIS_BACKEND_URL in env including empty string", func(t *testing.T) {
		t.Setenv("BOTVIS_BACKEND_URL", "")
		sup := NewSupervisor(Options{
			BaseDir:        t.TempDir(),
			BackendURL:     "https://botvis.dev",
			DesktopVersion: "0.2.0",
		})
		got := envMap(sup.buildChildEnv())
		if val, ok := got["BOTVIS_BACKEND_URL"]; !ok || val != "" {
			t.Fatalf("expected explicit empty BOTVIS_BACKEND_URL preserved, got ok=%v val=%q", ok, val)
		}
	})
}

func TestSupervisorCreatePairingCredentialAndRelayEnvironmentRewrite(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/oauth/token":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"access_token":"admin-bearer-tok","expires_in":3600}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/auth/pairing-token":
			if got := r.Header.Get("Authorization"); got != "Bearer admin-bearer-tok" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"pair-1","credential":"upstream-pair-secret","label":"Phone","expiresAt":"2026-12-09T00:00:00Z"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/.well-known/t3/environment":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"environmentId":"env-1","label":"Demo","capabilities":{"repositoryIdentity":true,"accessTokenRenewal":true}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	sup := NewSupervisor(Options{
		ExternalURL:     srv.URL,
		BaseDir:         t.TempDir(),
		BootstrapSecret: "test-secret",
	})
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("sup.Start: %v", err)
	}
	defer func() { _ = sup.Stop(context.Background()) }()

	label := "Phone"
	cred, err := sup.CreatePairingCredential(context.Background(), &label)
	if err != nil {
		t.Fatalf("CreatePairingCredential: %v", err)
	}
	if cred.ID != "pair-1" || cred.Credential != "upstream-pair-secret" || cred.Label != "Phone" {
		t.Fatalf("unexpected pairing credential: %+v", cred)
	}

	proxy := sup.ReverseProxy()

	// Direct loopback request keeps accessTokenRenewal intact.
	directRec := httptest.NewRecorder()
	directReq := httptest.NewRequest(http.MethodGet, "/.well-known/t3/environment", nil)
	proxy.ServeHTTP(directRec, directReq)
	if directRec.Code != http.StatusOK {
		t.Fatalf("direct /.well-known/t3/environment got %d", directRec.Code)
	}
	var directDoc map[string]any
	if err := json.Unmarshal(directRec.Body.Bytes(), &directDoc); err != nil {
		t.Fatalf("unmarshal direct doc: %v", err)
	}
	directCaps := directDoc["capabilities"].(map[string]any)
	if directCaps["accessTokenRenewal"] != true {
		t.Fatalf("expected direct accessTokenRenewal=true, got %v", directCaps["accessTokenRenewal"])
	}

	// Relay-forwarded request disables DPoP accessTokenRenewal.
	relayRec := httptest.NewRecorder()
	relayReq := httptest.NewRequest(http.MethodGet, "/.well-known/t3/environment", nil)
	relayReq.Header.Set("X-Botvis-Relay-Forwarded", "1")
	proxy.ServeHTTP(relayRec, relayReq)
	if relayRec.Code != http.StatusOK {
		t.Fatalf("relay /.well-known/t3/environment got %d", relayRec.Code)
	}
	var relayDoc map[string]any
	if err := json.Unmarshal(relayRec.Body.Bytes(), &relayDoc); err != nil {
		t.Fatalf("unmarshal relay doc: %v", err)
	}
	relayCaps := relayDoc["capabilities"].(map[string]any)
	if relayCaps["accessTokenRenewal"] != false {
		t.Fatalf("expected relay accessTokenRenewal=false, got %v", relayCaps["accessTokenRenewal"])
	}
}

func TestBootstrapPipeStrategyAndWindowsPayload(t *testing.T) {
	useExtra, bootFd, telFd := bootstrapPipeStrategy("windows")
	if useExtra || bootFd != 0 || telFd != 0 {
		t.Fatalf("windows strategy: got useExtra=%v bootFd=%d telFd=%d, want false/0/0", useExtra, bootFd, telFd)
	}

	payload := DesktopBackendBootstrap{
		Mode:               "desktop",
		NoBrowser:          true,
		Port:               3774,
		Host:               "127.0.0.1",
		DesktopTelemetryFd: telFd,
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal bootstrap payload: %v", err)
	}
	if strings.Contains(string(raw), "desktopTelemetryFd") {
		t.Fatalf("expected windows bootstrap JSON to omit desktopTelemetryFd, got %s", string(raw))
	}

	for _, unixOS := range []string{"darwin", "linux"} {
		uExtra, uBoot, uTel := bootstrapPipeStrategy(unixOS)
		if !uExtra || uBoot != 3 || uTel != 4 {
			t.Fatalf("%s strategy: got useExtra=%v bootFd=%d telFd=%d, want true/3/4", unixOS, uExtra, uBoot, uTel)
		}
	}
}

func TestSupervisorRestartWithEntryHotSwapAndRollback(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node binary not available in PATH")
	}

	tmpDir := t.TempDir()
	writeMockServer := func(dirName, version string) string {
		distDir := filepath.Join(tmpDir, dirName, "dist")
		if err := os.MkdirAll(distDir, 0o755); err != nil {
			t.Fatal(err)
		}
		entry := filepath.Join(distDir, "bin.mjs")
		script := `import fs from "node:fs";
import http from "node:http";
const fdIdx = process.argv.indexOf("--bootstrap-fd");
const bootFd = Number(process.argv[fdIdx + 1]);
let raw = "";
const s = fs.createReadStream(null, { fd: bootFd, encoding: "utf8" });
s.on("data", (c) => { raw += c; });
s.on("end", () => {
  const boot = JSON.parse(raw.trim());
  const srv = http.createServer((req, res) => {
    if (req.url === "/.well-known/t3/environment") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ environmentId: "env-ota-test", serverVersion: ` + "`" + version + "`" + ` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  srv.listen(boot.port, boot.host);
});
`
		if err := os.WriteFile(entry, []byte(script), 0o600); err != nil {
			t.Fatal(err)
		}
		return entry
	}

	v1Entry := writeMockServer("srv-v1", "26.1227.1")
	v2Entry := writeMockServer("srv-v2", "26.1227.5")
	badDir := filepath.Join(tmpDir, "srv-bad", "dist")
	if err := os.MkdirAll(badDir, 0o755); err != nil {
		t.Fatal(err)
	}
	badEntry := filepath.Join(badDir, "bin.mjs")
	if err := os.WriteFile(badEntry, []byte("process.exit(1);\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	sup := NewSupervisor(Options{
		EntryPath:        v1Entry,
		BaseDir:          tmpDir,
		BootstrapSecret:  "ota-restart-secret",
		ReadinessTimeout: 5 * time.Second,
		PollInterval:     25 * time.Millisecond,
		StopGraceTimeout: 1 * time.Second,
	})
	defer func() { _ = sup.Stop(context.Background()) }()

	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start v1: %v", err)
	}
	if st := sup.Status(); !st.Ready || st.ServerVersion != "26.1227.1" {
		t.Fatalf("expected v1 ready, got %+v", st)
	}

	// Hot-swap to v2 OTA server bundle.
	if err := sup.RestartWithEntry(context.Background(), v2Entry); err != nil {
		t.Fatalf("RestartWithEntry v2: %v", err)
	}
	if st := sup.Status(); !st.Ready || st.ServerVersion != "26.1227.5" || filepath.Clean(st.EntryPath) != filepath.Clean(v2Entry) {
		t.Fatalf("expected v2 ready after hot-swap, got %+v", st)
	}

	// Failing OTA entry automatically rolls back to v2 so the desktop stays healthy.
	if err := sup.RestartWithEntry(context.Background(), badEntry); err == nil {
		t.Fatal("expected RestartWithEntry to fail for crashing server entry")
	}
	if st := sup.Status(); !st.Ready || st.ServerVersion != "26.1227.5" || filepath.Clean(st.EntryPath) != filepath.Clean(v2Entry) {
		t.Fatalf("expected automatic rollback to v2, got %+v", st)
	}
}

func TestSupervisorBuildChildEnvPassesWebDistDir(t *testing.T) {
	tmp := t.TempDir()
	validWebDir := filepath.Join(tmp, "web")
	if err := os.MkdirAll(validWebDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(validWebDir, "index.html"), []byte("<html></html>"), 0o644); err != nil {
		t.Fatal(err)
	}

	sup := NewSupervisor(Options{
		BaseDir:    tmp,
		WebDistDir: validWebDir,
	})
	env := sup.buildChildEnv()
	found := false
	for _, entry := range env {
		if entry == "BOTVIS_WEB_DIST="+validWebDir {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected BOTVIS_WEB_DIST=%s in child env", validWebDir)
	}

	supMissing := NewSupervisor(Options{
		BaseDir:    tmp,
		WebDistDir: filepath.Join(tmp, "missing-web"),
	})
	for _, entry := range supMissing.buildChildEnv() {
		if entry == "BOTVIS_WEB_DIST="+filepath.Join(tmp, "missing-web") {
			t.Fatalf("did not expect invalid WebDistDir to be exported: %s", entry)
		}
	}
}

func TestSupervisorOwnsSchedulingLifecycle(t *testing.T) {
	t.Setenv("BOTVIS_UPSTREAM_URL", "")
	tmp := t.TempDir()
	dummyEntry := filepath.Join(tmp, "bin.mjs")
	if err := os.WriteFile(dummyEntry, []byte("export {};\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// 1. Standalone mode never delegates scheduling to upstream, even if an entry or URL is present.
	standaloneSup := NewSupervisor(Options{
		Standalone:  true,
		EntryPath:   dummyEntry,
		ExternalURL: "http://127.0.0.1:19999",
		BaseDir:     tmp,
	})
	if standaloneSup.OwnsScheduling() {
		t.Fatal("expected OwnsScheduling() == false in standalone mode before Start")
	}
	if err := standaloneSup.Start(context.Background()); err != nil {
		t.Fatalf("standalone Start: %v", err)
	}
	if standaloneSup.OwnsScheduling() {
		t.Fatal("expected OwnsScheduling() == false in standalone mode after Start")
	}

	// 2. Non-standalone with no external URL and missing entry falls back to unavailable (no upstream).
	unavailSup := NewSupervisor(Options{
		Standalone: false,
		EntryPath:  filepath.Join(tmp, "missing-bin.mjs"),
		BaseDir:    tmp,
	})
	if unavailSup.OwnsScheduling() {
		t.Fatal("expected OwnsScheduling() == false when upstream entry is missing")
	}
	if err := unavailSup.Start(context.Background()); err != nil {
		t.Fatalf("unavailable Start: %v", err)
	}
	if unavailSup.OwnsScheduling() {
		t.Fatal("expected OwnsScheduling() == false in unavailable mode after Start")
	}

	// 3. Configured external upstream owns scheduling before Start, while Ready, after Stop, and on error.
	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/.well-known/t3/environment" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"environmentId":"env-owns","serverVersion":"26.1.1"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer mockSrv.Close()

	extSup := NewSupervisor(Options{
		ExternalURL:      mockSrv.URL,
		BaseDir:          tmp,
		ReadinessTimeout: 3 * time.Second,
		PollInterval:     20 * time.Millisecond,
	})
	if extSup.IsReady() || !extSup.OwnsScheduling() {
		t.Fatalf("expected external supervisor before Start: IsReady=false, OwnsScheduling=true (got ready=%v owns=%v)", extSup.IsReady(), extSup.OwnsScheduling())
	}
	if err := extSup.Start(context.Background()); err != nil {
		t.Fatalf("external Start: %v", err)
	}
	if !extSup.IsReady() || !extSup.OwnsScheduling() {
		t.Fatalf("expected external supervisor ready: ready=%v owns=%v", extSup.IsReady(), extSup.OwnsScheduling())
	}
	if err := extSup.Stop(context.Background()); err != nil {
		t.Fatalf("external Stop: %v", err)
	}
	if extSup.IsReady() || !extSup.OwnsScheduling() {
		t.Fatalf("expected external supervisor after Stop to stay scheduling owner: ready=%v owns=%v", extSup.IsReady(), extSup.OwnsScheduling())
	}

	// Unreachable external upstream still owns scheduling even in error status.
	deadSrv := httptest.NewServer(http.NotFoundHandler())
	deadURL := deadSrv.URL
	deadSrv.Close()
	errExtSup := NewSupervisor(Options{
		ExternalURL:      deadURL,
		BaseDir:          tmp,
		ReadinessTimeout: 80 * time.Millisecond,
		PollInterval:     20 * time.Millisecond,
	})
	_ = errExtSup.Start(context.Background())
	if errExtSup.IsReady() || !errExtSup.OwnsScheduling() {
		t.Fatalf("expected errored external supervisor to stay scheduling owner: ready=%v owns=%v mode=%s", errExtSup.IsReady(), errExtSup.OwnsScheduling(), errExtSup.Status().Mode)
	}

	// 4. Managed upstream owns scheduling before Start, while Ready, and across Stop / OTA restart gap.
	managedSup := NewSupervisor(Options{
		EntryPath: dummyEntry,
		BaseDir:   tmp,
	})
	if managedSup.IsReady() || !managedSup.OwnsScheduling() {
		t.Fatalf("expected managed supervisor before Start: ready=%v owns=%v", managedSup.IsReady(), managedSup.OwnsScheduling())
	}
	// Simulate an OTA/restart transition where IsReady drops to false after Stop.
	if err := managedSup.Stop(context.Background()); err != nil {
		t.Fatalf("managed Stop: %v", err)
	}
	if managedSup.IsReady() || !managedSup.OwnsScheduling() {
		t.Fatalf("expected managed supervisor after Stop to keep OwnsScheduling=true: ready=%v owns=%v", managedSup.IsReady(), managedSup.OwnsScheduling())
	}

	// Also verify with a real Node subprocess hot-swap if node is available.
	if _, err := exec.LookPath("node"); err != nil {
		return
	}
	writeFakeServer := func(name, version string) string {
		p := filepath.Join(tmp, name)
		script := `
import http from "node:http";
import fs from "node:fs";
import readline from "node:readline";
const fdArgIdx = process.argv.indexOf("--bootstrap-fd");
const bootFd = fdArgIdx >= 0 ? Number(process.argv[fdArgIdx + 1]) : 0;
const streamFd = fs.openSync("/dev/fd/" + bootFd, "r");
const bootStream = fs.createReadStream("", { fd: streamFd, encoding: "utf8", autoClose: true });
const rl = readline.createInterface({ input: bootStream, crlfDelay: Infinity });
rl.once("line", (line) => {
  const boot = JSON.parse(line);
  rl.close();
  bootStream.destroy();
  const server = http.createServer((req, res) => {
    if (req.url === "/.well-known/t3/environment") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ environmentId: "env-managed-owns", serverVersion: "` + version + `" }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(boot.port, boot.host);
  if (boot.desktopTelemetryFd) {
    try {
      const tStream = fs.createReadStream("", { fd: fs.openSync("/dev/fd/" + boot.desktopTelemetryFd, "r"), encoding: "utf8" });
      tStream.on("data", (chunk) => {
        if (String(chunk).includes("desktopShutdownRequest")) {
          server.close(() => process.exit(0));
        }
      });
    } catch {}
  }
});
`
		if err := os.WriteFile(p, []byte(script), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	v1 := writeFakeServer("owns-v1.mjs", "26.1.1")
	v2 := writeFakeServer("owns-v2.mjs", "26.1.2")

	liveSup := NewSupervisor(Options{
		EntryPath:        v1,
		BaseDir:          tmp,
		BootstrapSecret:  "owns-secret",
		ReadinessTimeout: 5 * time.Second,
		PollInterval:     20 * time.Millisecond,
		StopGraceTimeout: 1 * time.Second,
	})
	defer func() { _ = liveSup.Stop(context.Background()) }()

	if err := liveSup.Start(context.Background()); err != nil {
		t.Fatalf("liveSup Start: %v", err)
	}
	if !liveSup.IsReady() || !liveSup.OwnsScheduling() {
		t.Fatalf("expected live managed supervisor ready and owning scheduling")
	}

	// Poll OwnsScheduling concurrently during RestartWithEntry; it must never flip to false.
	doneRestart := make(chan error, 1)
	go func() {
		doneRestart <- liveSup.RestartWithEntry(context.Background(), v2)
	}()
	for {
		if !liveSup.OwnsScheduling() {
			t.Fatal("OwnsScheduling() dipped to false during managed upstream OTA restart")
		}
		select {
		case err := <-doneRestart:
			if err != nil {
				t.Fatalf("RestartWithEntry: %v", err)
			}
			return
		case <-time.After(5 * time.Millisecond):
		}
	}
}
