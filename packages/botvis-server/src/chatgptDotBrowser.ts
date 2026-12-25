// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { ChatGptDotBinding, ChatGptDotBrowserAvailability } from "@botvis/contracts";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import {
  buildEgoBrowserDotRelayScript,
  CHATGPT_DOTS_HOME_URL,
  CHATGPT_SETTINGS_URL,
  DOT_COMPOSER_SELECTOR,
  DOT_DOM_READ_ACTIVITY_JS,
  DOT_DOM_READ_DRAFT_JS,
  DOT_DOM_READ_MESSAGES_JS,
  DOT_DOM_READ_SETTINGS_EMAIL_JS,
  DOT_SEND_BUTTON_SELECTOR,
  hashChatGptEmail,
  isSafeManagedProfilePath,
  isValidChatGptDotUrl,
  normalizeChatGptEmail,
  type DotWebDomMessage,
} from "./chatgptDotProtocol.ts";

export interface DotDriverActionResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
  readonly boundUrl?: string | undefined;
  readonly verifiedEmail?: string | undefined;
  readonly messages?: DotWebDomMessage[] | undefined;
  readonly before?: string[] | undefined;
  readonly sentId?: string | null | undefined;
  readonly activity?: string | null | undefined;
  readonly browserName?: "chrome" | "msedge" | null | undefined;
}

export interface DotDriverSendInput {
  readonly binding: ChatGptDotBinding;
  readonly wireText: string;
  readonly localImagePaths: ReadonlyArray<string>;
  readonly uploadInlineImages: boolean;
}

export interface ChatGptDotBrowserDriver {
  getBrowserAvailability(): Promise<ChatGptDotBrowserAvailability>;
  isBrowserOpen(bindingId: string): boolean;
  isAwaitingLogin(bindingId: string): boolean;
  prepareLogin(binding: ChatGptDotBinding): Promise<DotDriverActionResult>;
  verifyAndBind(binding: ChatGptDotBinding): Promise<DotDriverActionResult>;
  sync(binding: ChatGptDotBinding): Promise<DotDriverActionResult>;
  send(input: DotDriverSendInput): Promise<DotDriverActionResult>;
  disconnect(bindingId: string): Promise<void>;
  clearProfileData(binding: ChatGptDotBinding): Promise<void>;
  dispose(): Promise<void>;
}

interface InstalledBrowserCandidate {
  readonly browserName: "chrome" | "msedge";
  readonly executablePath: string;
}

function browserCandidates(): InstalledBrowserCandidate[] {
  const env = process.env;
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Plain helper called outside Effect runtime.
  const platform = process.platform;
  if (platform === "darwin") {
    const roots = [
      "/Applications",
      ...(env.HOME ? [NodePath.posix.join(env.HOME, "Applications")] : []),
    ];
    return roots.flatMap((root) => [
      {
        browserName: "chrome" as const,
        executablePath: NodePath.posix.join(root, "Google Chrome.app/Contents/MacOS/Google Chrome"),
      },
      {
        browserName: "msedge" as const,
        executablePath: NodePath.posix.join(
          root,
          "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ),
      },
    ]);
  }
  if (platform === "win32") {
    const join = NodePath.win32.join;
    const out: InstalledBrowserCandidate[] = [];
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LocalAppData]) {
      if (!base) continue;
      out.push({
        browserName: "chrome",
        executablePath: join(base, "Google", "Chrome", "Application", "chrome.exe"),
      });
    }
    for (const base of [env["ProgramFiles(x86)"], env.ProgramFiles]) {
      if (!base) continue;
      out.push({
        browserName: "msedge",
        executablePath: join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
      });
    }
    return out;
  }
  const pathDirs = (env.PATH ?? "").split(NodePath.posix.delimiter).filter(Boolean);
  const candidates: InstalledBrowserCandidate[] = [
    { browserName: "chrome", executablePath: "/usr/bin/google-chrome" },
    { browserName: "chrome", executablePath: "/usr/bin/google-chrome-stable" },
    { browserName: "chrome", executablePath: "/opt/google/chrome/chrome" },
    { browserName: "msedge", executablePath: "/usr/bin/microsoft-edge" },
    { browserName: "msedge", executablePath: "/usr/bin/microsoft-edge-stable" },
    { browserName: "chrome", executablePath: "/usr/bin/chromium" },
    { browserName: "chrome", executablePath: "/usr/bin/chromium-browser" },
    ...pathDirs.flatMap((dir) => [
      { browserName: "chrome" as const, executablePath: NodePath.posix.join(dir, "google-chrome") },
      { browserName: "chrome" as const, executablePath: NodePath.posix.join(dir, "chromium") },
      {
        browserName: "msedge" as const,
        executablePath: NodePath.posix.join(dir, "microsoft-edge"),
      },
    ]),
  ];
  const seen = new Set<string>();
  return candidates.filter((c) => {
    if (seen.has(c.executablePath)) return false;
    seen.add(c.executablePath);
    return true;
  });
}

async function findInstalledBrowser(): Promise<InstalledBrowserCandidate | null> {
  for (const candidate of browserCandidates()) {
    try {
      await NodeFSP.access(candidate.executablePath, NodeFS.constants.X_OK);
      return candidate;
    } catch {
      // keep scanning
    }
  }
  return null;
}

export function findEgoBrowserBinary(): string | null {
  const localCandidate = NodePath.join(NodeOS.homedir(), ".local", "bin", "ego-browser");
  if (NodeFS.existsSync(localCandidate)) {
    try {
      NodeFS.accessSync(localCandidate, NodeFS.constants.X_OK);
      return localCandidate;
    } catch {
      // fall through to PATH scan
    }
  }
  const pathDirs = (process.env.PATH ?? "").split(NodePath.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = NodePath.join(dir, "ego-browser");
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      return candidate;
    } catch {
      // keep scanning
    }
  }
  return null;
}

async function allocateLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate local CDP port.")));
        return;
      }
      server.close((err) => {
        if (err) reject(err);
        else resolve(addr.port);
      });
    });
  });
}

async function probeCdpPort(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1_200),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForCdpReady(
  port: number,
  child: NodeChildProcess.ChildProcess,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Browser process exited before exposing local CDP (exitCode=${child.exitCode ?? "null"}).`,
      );
    }
    if (await probeCdpPort(port)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Chrome/Edge did not expose a local CDP endpoint in time.");
}

async function waitForChildExit(child: NodeChildProcess.ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) return;
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    child.once("exit", done);
    child.once("error", done);
  });
}

interface ManagedSession {
  readonly bindingId: string;
  readonly profilePath: string;
  readonly browserName: "chrome" | "msedge";
  readonly port: number;
  child: NodeChildProcess.ChildProcess | null;
  browser: Browser | null;
  context: BrowserContext | null;
  page: Page | null;
  awaitingLogin: boolean;
}

export class ManagedCdpDotBrowserDriver implements ChatGptDotBrowserDriver {
  private readonly managedProfilesRoot: string;
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(managedProfilesRoot: string) {
    this.managedProfilesRoot = NodePath.resolve(managedProfilesRoot);
  }

  async getBrowserAvailability(): Promise<ChatGptDotBrowserAvailability> {
    const found = await findInstalledBrowser();
    return {
      managedChromeInstalled: found !== null,
      browserName: found?.browserName ?? null,
      egoBrowserInstalled: findEgoBrowserBinary() !== null,
    };
  }

  isBrowserOpen(bindingId: string): boolean {
    const session = this.sessions.get(bindingId);
    if (!session) return false;
    return Boolean(session.child && session.child.exitCode === null && !session.child.killed);
  }

  isAwaitingLogin(bindingId: string): boolean {
    return this.sessions.get(bindingId)?.awaitingLogin === true;
  }

  private async runExclusive<T>(bindingId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.inFlight.get(bindingId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prev.then(() => gate);
    this.inFlight.set(bindingId, chain);
    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.inFlight.get(bindingId) === chain) {
        this.inFlight.delete(bindingId);
      }
    }
  }

  private assertSafeProfile(binding: ChatGptDotBinding): void {
    if (!isSafeManagedProfilePath(binding.profilePath, this.managedProfilesRoot, NodePath)) {
      throw new Error("Refused to operate outside the managed ChatGPT Dot profiles directory.");
    }
  }

  private async ensureSessionProcess(
    binding: ChatGptDotBinding,
    initialUrl: string,
  ): Promise<ManagedSession> {
    this.assertSafeProfile(binding);
    const existing = this.sessions.get(binding.id);
    if (existing && (await probeCdpPort(existing.port))) {
      return existing;
    }
    if (existing) {
      await this.closeSessionUnlocked(binding.id);
    }

    const installed = await findInstalledBrowser();
    if (!installed) {
      throw new Error("Google Chrome or Microsoft Edge is required for ChatGPT Dot.");
    }
    await NodeFSP.mkdir(binding.profilePath, { recursive: true, mode: 0o700 });
    const port = await allocateLocalPort();
    const args = [
      "--remote-debugging-address=127.0.0.1",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${binding.profilePath}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      initialUrl,
    ];
    const child = NodeChildProcess.spawn(installed.executablePath, args, {
      stdio: "ignore",
      windowsHide: false,
    });
    child.unref();

    const session: ManagedSession = {
      bindingId: binding.id,
      profilePath: binding.profilePath,
      browserName: installed.browserName,
      port,
      child,
      browser: null,
      context: null,
      page: null,
      awaitingLogin: false,
    };
    this.sessions.set(binding.id, session);
    try {
      await waitForCdpReady(port, child);
      return session;
    } catch (error) {
      await this.closeSessionUnlocked(binding.id);
      throw error;
    }
  }

  private async ensureConnectedPage(
    binding: ChatGptDotBinding,
    targetUrl: string,
    navigateIfMismatch: boolean,
  ): Promise<{ readonly session: ManagedSession; readonly page: Page }> {
    const session = await this.ensureSessionProcess(binding, targetUrl);
    if (!session.browser || !session.browser.isConnected()) {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
      const context = browser.contexts()[0];
      if (!context) {
        await browser.close().catch(() => undefined);
        throw new Error("Chrome/Edge CDP connection did not expose a persistent context.");
      }
      session.browser = browser;
      session.context = context;
      session.page = null;
      browser.on("disconnected", () => {
        if (session.browser === browser) {
          session.browser = null;
          session.context = null;
          session.page = null;
        }
      });
    }
    const context = session.context!;
    let page = session.page;
    if (!page || page.isClosed()) {
      const pages = context.pages();
      page =
        pages.find((p) => {
          const url = p.url();
          return (
            url.startsWith("https://chatgpt.com/dots") || url.startsWith("https://chatgpt.com")
          );
        }) ??
        pages[0] ??
        (await context.newPage());
      session.page = page;
    }
    if (navigateIfMismatch) {
      const cleanUrl = page.url().split("?")[0]?.split("#")[0] ?? "";
      if (binding.dotUrl && cleanUrl !== binding.dotUrl) {
        await page.goto(binding.dotUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
      } else if (!binding.dotUrl && !isValidChatGptDotUrl(cleanUrl)) {
        await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
      }
    }
    return { session, page };
  }

  async prepareLogin(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    return this.runExclusive(binding.id, async () => {
      try {
        const target = binding.dotUrl ?? CHATGPT_DOTS_HOME_URL;
        const { session, page } = await this.ensureConnectedPage(binding, target, false);
        const current = page.url().split("?")[0]?.split("#")[0] ?? "";
        if (!current.startsWith("https://chatgpt.com")) {
          await page
            .goto(target, { waitUntil: "domcontentloaded", timeout: 20_000 })
            .catch(() => undefined);
        }
        await page.bringToFront().catch(() => undefined);
        session.awaitingLogin = true;
        return { ok: true, browserName: session.browserName };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  async verifyAndBind(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    return this.runExclusive(binding.id, async () => {
      try {
        const target = binding.dotUrl ?? CHATGPT_DOTS_HOME_URL;
        const { session, page } = await this.ensureConnectedPage(binding, target, false);
        const context = session.context!;
        const findDotTab = () =>
          context
            .pages()
            .find((p) => isValidChatGptDotUrl(p.url().split("?")[0]?.split("#")[0] ?? ""));
        // If user opened Dot in a different tab inside the same profile window, prefer that tab.
        // Also allow a brief SPA redirect window when an already-signed-in profile lands on /dots.
        let activeDotPage = findDotTab() ?? page;
        let actualUrl = activeDotPage.url().split("?")[0]?.split("#")[0] ?? "";
        if (
          !isValidChatGptDotUrl(actualUrl) &&
          (actualUrl === "" ||
            actualUrl === "about:blank" ||
            actualUrl.startsWith("https://chatgpt.com/dots"))
        ) {
          const redirectDeadline = Date.now() + 6_000;
          while (Date.now() < redirectDeadline) {
            const matched = findDotTab();
            if (matched) {
              activeDotPage = matched;
              actualUrl = matched.url().split("?")[0]?.split("#")[0] ?? "";
              break;
            }
            actualUrl = activeDotPage.url().split("?")[0]?.split("#")[0] ?? "";
            if (isValidChatGptDotUrl(actualUrl)) break;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
        session.page = activeDotPage;

        if (!isValidChatGptDotUrl(actualUrl)) {
          return {
            ok: false,
            error:
              "Please sign in to ChatGPT and open your Dot conversation page (https://chatgpt.com/dots/<id>) first.",
          };
        }
        await activeDotPage.waitForSelector(DOT_COMPOSER_SELECTOR, { timeout: 12_000 });

        // Open a separate temporary tab to verify the signed-in email without disturbing Dot.
        const settingsPage = await context.newPage();
        let email: string | null = null;
        try {
          await settingsPage
            .goto(CHATGPT_SETTINGS_URL, { waitUntil: "domcontentloaded", timeout: 20_000 })
            .catch(() => undefined);
          const deadline = Date.now() + 12_000;
          while (Date.now() < deadline) {
            const rawEmail = await settingsPage
              .evaluate<string | null>(DOT_DOM_READ_SETTINGS_EMAIL_JS)
              .catch(() => null);
            const normalized = normalizeChatGptEmail(rawEmail);
            if (normalized) {
              email = normalized;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        } finally {
          await settingsPage.close().catch(() => undefined);
        }

        if (!email) {
          return {
            ok: false,
            error:
              "Could not verify the signed-in email from ChatGPT Account settings. Confirm you are logged in and retry.",
          };
        }
        const verifiedHash = hashChatGptEmail(email);
        if (binding.accountHash && verifiedHash !== binding.accountHash) {
          return {
            ok: false,
            error:
              "The signed-in ChatGPT email does not match the paired Codex account. Switch accounts in this isolated window and retry.",
          };
        }
        session.awaitingLogin = false;
        return {
          ok: true,
          boundUrl: actualUrl,
          verifiedEmail: email,
          browserName: session.browserName,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  async sync(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    return this.runExclusive(binding.id, async () => {
      try {
        const existing = this.sessions.get(binding.id);
        if (existing?.awaitingLogin) {
          return {
            ok: false,
            error: "Waiting for you to finish signing in and verify binding.",
          };
        }
        if (!binding.dotUrl) {
          return { ok: false, error: "This ChatGPT Dot companion is not bound yet." };
        }
        const { session, page } = await this.ensureConnectedPage(binding, binding.dotUrl, true);
        await page.waitForSelector(DOT_COMPOSER_SELECTOR, { timeout: 12_000 });
        const actualUrl = page.url().split("?")[0]?.split("#")[0] ?? "";
        if (!isValidChatGptDotUrl(actualUrl) || actualUrl !== binding.dotUrl) {
          return {
            ok: false,
            error: "Browser is not on the bound ChatGPT Dot conversation page. Please re-verify.",
            browserName: session.browserName,
          };
        }
        const messages = await page.evaluate<DotWebDomMessage[]>(DOT_DOM_READ_MESSAGES_JS);
        const activity = await page.evaluate<string | null>(DOT_DOM_READ_ACTIVITY_JS);
        return {
          ok: true,
          messages: Array.isArray(messages) ? messages : [],
          activity: activity ?? null,
          browserName: session.browserName,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  async send(input: DotDriverSendInput): Promise<DotDriverActionResult> {
    const { binding } = input;
    return this.runExclusive(binding.id, async () => {
      try {
        const existing = this.sessions.get(binding.id);
        if (existing?.awaitingLogin) {
          return {
            ok: false,
            error: "Waiting for you to finish signing in and verify binding.",
          };
        }
        if (!binding.dotUrl) {
          return { ok: false, error: "This ChatGPT Dot companion is not bound yet." };
        }
        const { session, page } = await this.ensureConnectedPage(binding, binding.dotUrl, true);
        await page.waitForSelector(DOT_COMPOSER_SELECTOR, { timeout: 12_000 });
        const actualUrl = page.url().split("?")[0]?.split("#")[0] ?? "";
        if (!isValidChatGptDotUrl(actualUrl) || actualUrl !== binding.dotUrl) {
          return {
            ok: false,
            error: "Browser is not on the bound ChatGPT Dot conversation page.",
            browserName: session.browserName,
          };
        }

        const before = await page.evaluate<DotWebDomMessage[]>(DOT_DOM_READ_MESSAGES_JS);
        const beforeIds = (Array.isArray(before) ? before : []).map((m) => m.id);
        const existingDraft = await page.evaluate<string>(DOT_DOM_READ_DRAFT_JS);
        if (existingDraft && existingDraft.trim().length > 0) {
          return {
            ok: false,
            error:
              "ChatGPT Dot web composer already has an unsent draft. Clear it in the browser before sending.",
            browserName: session.browserName,
          };
        }

        if (input.uploadInlineImages && input.localImagePaths.length > 0) {
          const fileInput = page.locator('input[type="file"]').first();
          await fileInput.setInputFiles([...input.localImagePaths], { timeout: 10_000 });
        }

        if (input.wireText.trim().length > 0) {
          const composer = page.locator(DOT_COMPOSER_SELECTOR).first();
          await composer.click({ timeout: 5_000 });
          await composer.fill(input.wireText, { timeout: 10_000 });
        }

        const sendBtn = page.locator(DOT_SEND_BUTTON_SELECTOR).first();
        const isReady = await sendBtn.isEnabled({ timeout: 8_000 }).catch(() => false);
        if (!isReady) {
          return {
            ok: false,
            error: "ChatGPT Dot send button is not ready yet. Check the browser tab.",
            browserName: session.browserName,
          };
        }
        await sendBtn.click({ timeout: 5_000 });

        const sendDeadline = Date.now() + 10_000;
        let after: DotWebDomMessage[] = [];
        while (Date.now() < sendDeadline) {
          const snapshot = await page
            .evaluate<DotWebDomMessage[]>(DOT_DOM_READ_MESSAGES_JS)
            .catch(() => []);
          after = Array.isArray(snapshot) ? snapshot : [];
          if (after.some((m) => m.mine && !beforeIds.includes(m.id))) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        const safeAfter = after;
        const sent = safeAfter.filter((m) => m.mine && !beforeIds.includes(m.id)).at(-1);
        const activity = await page.evaluate<string | null>(DOT_DOM_READ_ACTIVITY_JS);
        return {
          ok: true,
          messages: safeAfter,
          before: beforeIds,
          sentId: sent?.id ?? null,
          activity: activity ?? null,
          browserName: session.browserName,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  private async closeSessionUnlocked(bindingId: string): Promise<void> {
    const session = this.sessions.get(bindingId);
    if (!session) return;
    this.sessions.delete(bindingId);
    if (session.browser) {
      await session.browser.close().catch(() => undefined);
      session.browser = null;
      session.context = null;
      session.page = null;
    }
    const child = session.child;
    session.child = null;
    if (child && child.exitCode === null && !child.killed) {
      child.kill("SIGTERM");
      await Promise.race([
        waitForChildExit(child),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
      if (child.exitCode === null && !child.killed) {
        child.kill("SIGKILL");
      }
    }
  }

  async disconnect(bindingId: string): Promise<void> {
    await this.runExclusive(bindingId, () => this.closeSessionUnlocked(bindingId));
  }

  async clearProfileData(binding: ChatGptDotBinding): Promise<void> {
    this.assertSafeProfile(binding);
    await this.disconnect(binding.id);
    await NodeFSP.rm(binding.profilePath, { recursive: true, force: true });
  }

  async dispose(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    await Promise.all(ids.map((id) => this.closeSessionUnlocked(id)));
  }
}

export class EgoBrowserDotDriver implements ChatGptDotBrowserDriver {
  private readonly awaiting = new Set<string>();

  async getBrowserAvailability(): Promise<ChatGptDotBrowserAvailability> {
    const found = await findInstalledBrowser();
    return {
      managedChromeInstalled: found !== null,
      browserName: found?.browserName ?? null,
      egoBrowserInstalled: findEgoBrowserBinary() !== null,
    };
  }

  isBrowserOpen(_bindingId: string): boolean {
    return false;
  }

  isAwaitingLogin(bindingId: string): boolean {
    return this.awaiting.has(bindingId);
  }

  private async runRelay(
    action: "prepare" | "verify" | "sync" | "send",
    binding: ChatGptDotBinding,
    wireText = "",
  ): Promise<DotDriverActionResult> {
    const bin = findEgoBrowserBinary();
    if (!bin) {
      return {
        ok: false,
        error:
          "ego-browser is not installed on this machine. Switch transport to Managed Chrome/Edge.",
      };
    }
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "botvis-dot-"));
    try {
      await NodeFSP.chmod(tempDir, 0o700);
      const reqPath = NodePath.join(tempDir, "request.json");
      await NodeFSP.writeFile(reqPath, JSON.stringify({ action, binding, wireText }), {
        encoding: "utf8",
        mode: 0o600,
      });
      const script = `const INPUT_FILE=${JSON.stringify(reqPath)};\n${buildEgoBrowserDotRelayScript()}`;
      return await new Promise<DotDriverActionResult>((resolve) => {
        const child = NodeChildProcess.spawn(bin, ["nodejs", "-e", script], {
          env: {
            ...process.env,
            PATH: `${NodePath.join(NodeOS.homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}`,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          err += chunk.toString("utf8");
        });
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGTERM");
        }, 35_000);
        child.once("error", (spawnErr) => {
          clearTimeout(timer);
          resolve({ ok: false, error: spawnErr.message });
        });
        child.once("close", () => {
          clearTimeout(timer);
          const combined = `${out}\n${err}`;
          const lines = combined.split("\n").reverse();
          const line = lines.find((l) => l.startsWith("BOTVIS_DOT_RESULT:"));
          if (!line) {
            const detail = (err.trim() || out.trim()).slice(0, 180);
            resolve({
              ok: false,
              error: detail
                ? `ego-browser relay did not return a result (${detail}).`
                : "ego-browser relay did not return a result. Check ego-browser status.",
            });
            return;
          }
          try {
            const parsed = JSON.parse(
              line.slice("BOTVIS_DOT_RESULT:".length),
            ) as DotDriverActionResult;
            resolve(parsed);
          } catch {
            resolve({ ok: false, error: "Invalid JSON result returned by ego-browser relay." });
          }
        });
      });
    } finally {
      await NodeFSP.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async prepareLogin(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    const res = await this.runRelay("prepare", binding);
    if (res.ok) this.awaiting.add(binding.id);
    return res;
  }

  async verifyAndBind(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    const res = await this.runRelay("verify", binding);
    if (res.ok) this.awaiting.delete(binding.id);
    return res;
  }

  async sync(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    if (this.awaiting.has(binding.id)) {
      return { ok: false, error: "Waiting for you to finish signing in and verify binding." };
    }
    return this.runRelay("sync", binding);
  }

  async send(input: DotDriverSendInput): Promise<DotDriverActionResult> {
    if (this.awaiting.has(input.binding.id)) {
      return { ok: false, error: "Waiting for you to finish signing in and verify binding." };
    }
    return this.runRelay("send", input.binding, input.wireText);
  }

  async disconnect(bindingId: string): Promise<void> {
    this.awaiting.delete(bindingId);
  }

  async clearProfileData(binding: ChatGptDotBinding): Promise<void> {
    this.awaiting.delete(binding.id);
  }

  async dispose(): Promise<void> {
    this.awaiting.clear();
  }
}

export class CompositeChatGptDotBrowserDriver implements ChatGptDotBrowserDriver {
  private readonly managed: ManagedCdpDotBrowserDriver;
  private readonly ego: EgoBrowserDotDriver;

  constructor(managedProfilesRoot: string) {
    this.managed = new ManagedCdpDotBrowserDriver(managedProfilesRoot);
    this.ego = new EgoBrowserDotDriver();
  }

  private pick(binding: ChatGptDotBinding): ChatGptDotBrowserDriver {
    return binding.transport === "ego_browser" ? this.ego : this.managed;
  }

  private pickOther(binding: ChatGptDotBinding): ChatGptDotBrowserDriver {
    return binding.transport === "ego_browser" ? this.managed : this.ego;
  }

  getBrowserAvailability(): Promise<ChatGptDotBrowserAvailability> {
    return this.managed.getBrowserAvailability();
  }

  isBrowserOpen(bindingId: string): boolean {
    return this.managed.isBrowserOpen(bindingId) || this.ego.isBrowserOpen(bindingId);
  }

  isAwaitingLogin(bindingId: string): boolean {
    return this.managed.isAwaitingLogin(bindingId) || this.ego.isAwaitingLogin(bindingId);
  }

  async prepareLogin(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    await this.pickOther(binding)
      .disconnect(binding.id)
      .catch(() => undefined);
    return this.pick(binding).prepareLogin(binding);
  }

  async verifyAndBind(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    const res = await this.pick(binding).verifyAndBind(binding);
    if (res.ok) {
      await this.pickOther(binding)
        .disconnect(binding.id)
        .catch(() => undefined);
    }
    return res;
  }

  sync(binding: ChatGptDotBinding): Promise<DotDriverActionResult> {
    return this.pick(binding).sync(binding);
  }

  send(input: DotDriverSendInput): Promise<DotDriverActionResult> {
    return this.pick(input.binding).send(input);
  }

  async disconnect(bindingId: string): Promise<void> {
    await Promise.all([this.managed.disconnect(bindingId), this.ego.disconnect(bindingId)]);
  }

  async clearProfileData(binding: ChatGptDotBinding): Promise<void> {
    await this.pick(binding).clearProfileData(binding);
  }

  async dispose(): Promise<void> {
    await Promise.all([this.managed.dispose(), this.ego.dispose()]);
  }
}
