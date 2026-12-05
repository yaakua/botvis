// @effect-diagnostics nodeBuiltinImport:off globalDate:off extendsNativeError:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export type KeychainMode = "macos" | "linux" | "windows" | "custom" | "mock";

/**
 * Pluggable secret store backend hook for Linux (libsecret/secret-tool),
 * Windows (Credential Manager / DPAPI), or host-provided secret services.
 */
export interface SecretStoreBackend {
  readonly name: string;
  setSecret(service: string, account: string, secret: string): Promise<void>;
  getSecret(service: string, account: string): Promise<string | null>;
  deleteSecret(service: string, account: string): Promise<boolean>;
}

export interface KeychainServiceOptions {
  mode?: KeychainMode | undefined;
  servicePrefix?: string | undefined;
  securityBinary?: string | undefined;
  linuxSecretToolBinary?: string | undefined;
  backend?: SecretStoreBackend | undefined;
  timeoutMs?: number | undefined;
}

export interface ParsedCredentialRef {
  scheme: "keychain" | "env" | "vault" | "provider-session" | "ref";
  service: string;
  account: string;
  raw: string;
}

export interface RedactionResult<T> {
  redacted: T;
  excludedSecrets: string[];
}

export class PlaintextSecretError extends Error {
  readonly code = "PLAINTEXT_SECRET_REJECTED";

  constructor(message: string) {
    super(message);
    this.name = "PlaintextSecretError";
  }
}

const VALID_CREDENTIAL_REF_PREFIXES = [
  "keychain://",
  "keychain:",
  "env:",
  "vault://",
  "vault:",
  "provider-session://",
  "ref://",
];

const SECRET_REGEX_RULES: Array<{ name: string; regex: RegExp; replacement?: string }> = [
  {
    name: "pattern:private_key_block",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED:PRIVATE_KEY]",
  },
  {
    name: "pattern:anthropic_key",
    regex: /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
    replacement: "[REDACTED:API_KEY]",
  },
  {
    name: "pattern:openai_key",
    regex: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: "[REDACTED:API_KEY]",
  },
  {
    name: "pattern:github_token",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    name: "pattern:github_pat",
    regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    name: "pattern:slack_token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: "[REDACTED:SLACK_TOKEN]",
  },
  {
    name: "pattern:aws_access_key",
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED:AWS_KEY]",
  },
  {
    name: "pattern:google_api_key",
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replacement: "[REDACTED:API_KEY]",
  },
  {
    name: "pattern:bearer_token",
    regex: /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
    replacement: "Bearer [REDACTED:TOKEN]",
  },
  {
    name: "pattern:basic_auth",
    regex: /\bBasic\s+[A-Za-z0-9+/=]{12,}/gi,
    replacement: "Basic [REDACTED:TOKEN]",
  },
  {
    name: "pattern:credential_assignment",
    regex:
      /\b(api[_-]?key|api[_-]?secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|private[_-]?key|password|passwd|pwd|token)\b(\s*[:=]\s*["']?)([^\s"',;}{]{4,})(["']?)/gi,
  },
];

const SENSITIVE_FIELD_RE =
  /^(?:api[_-]?key|api[_-]?secret|secret|secret[_-]?key|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|password|passwd|pwd|private[_-]?key|authorization|cookie|set[_-]?cookie|credential|raw[_-]?secret|plaintext[_-]?secret)$/i;

const SAFE_FIELD_NAMES = new Set([
  "credentialref",
  "credential_ref",
  "excludedsecrets",
  "excluded_secrets",
  "tokenbudget",
  "inputtokens",
  "outputtokens",
  "totaltokens",
  "tokens",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns true if the given string appears to contain a raw/plaintext credential.
 */
export function containsPlaintextSecret(value: string): boolean {
  if (!value || typeof value !== "string") return false;
  for (const rule of SECRET_REGEX_RULES) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(value)) {
      rule.regex.lastIndex = 0;
      return true;
    }
    rule.regex.lastIndex = 0;
  }
  return false;
}

/**
 * Checks whether a value is a safe credential reference (never a plaintext secret).
 */
export function isValidCredentialRef(credentialRef: string): boolean {
  if (typeof credentialRef !== "string") return false;
  const trimmed = credentialRef.trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (/\s/.test(trimmed)) return false;
  if (containsPlaintextSecret(trimmed)) return false;
  return VALID_CREDENTIAL_REF_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * Throws PlaintextSecretError if the given credentialRef is missing, malformed, or contains a plaintext secret.
 */
export function assertValidCredentialRef(credentialRef: string): void {
  if (typeof credentialRef !== "string" || !credentialRef.trim()) {
    throw new PlaintextSecretError(
      "credentialRef is required and must be a non-empty reference string",
    );
  }
  if (containsPlaintextSecret(credentialRef)) {
    throw new PlaintextSecretError(
      "Plaintext credentials are prohibited in credentialRef; store the secret in Keychain and pass a keychain://botvis/... or env: reference",
    );
  }
  if (!isValidCredentialRef(credentialRef)) {
    throw new PlaintextSecretError(
      `Invalid credentialRef "${credentialRef}". Expected a reference prefix such as keychain://, env:, vault://, or provider-session://`,
    );
  }
}

export function parseCredentialRef(
  credentialRef: string,
  defaultService = "botvis",
): ParsedCredentialRef {
  assertValidCredentialRef(credentialRef);
  const trimmed = credentialRef.trim();

  if (trimmed.startsWith("keychain://")) {
    const rest = trimmed.slice("keychain://".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx > 0) {
      const service = rest.slice(0, slashIdx);
      const account = rest.slice(slashIdx + 1);
      if (account) {
        return { scheme: "keychain", service, account, raw: trimmed };
      }
    }
    return { scheme: "keychain", service: defaultService, account: rest, raw: trimmed };
  }

  if (trimmed.startsWith("keychain:")) {
    const parts = trimmed.slice("keychain:".length).split(":");
    const first = parts[0];
    const second = parts[1];
    if (parts.length >= 2 && first && second) {
      return {
        scheme: "keychain",
        service: first,
        account: parts.slice(1).join(":"),
        raw: trimmed,
      };
    }
    return { scheme: "keychain", service: defaultService, account: first ?? trimmed, raw: trimmed };
  }

  if (trimmed.startsWith("env:")) {
    const envVar = trimmed.slice("env:".length);
    return { scheme: "env", service: "env", account: envVar, raw: trimmed };
  }

  if (trimmed.startsWith("vault://") || trimmed.startsWith("vault:")) {
    const rest = trimmed.startsWith("vault://")
      ? trimmed.slice("vault://".length)
      : trimmed.slice("vault:".length);
    return { scheme: "vault", service: "vault", account: rest, raw: trimmed };
  }

  if (trimmed.startsWith("provider-session://")) {
    const rest = trimmed.slice("provider-session://".length);
    return { scheme: "provider-session", service: "provider-session", account: rest, raw: trimmed };
  }

  const rest = trimmed.slice("ref://".length);
  return { scheme: "ref", service: defaultService, account: rest, raw: trimmed };
}

/**
 * Redacts API keys, tokens, passwords, Bearer headers, private keys, and known secrets from a string.
 */
export function redactString(
  input: string,
  knownSecrets: readonly string[] = [],
): RedactionResult<string> {
  if (!input) return { redacted: input, excludedSecrets: [] };

  let output = input;
  const excluded = new Set<string>();

  for (const secret of knownSecrets) {
    if (!secret || secret.length < 4) continue;
    if (output.includes(secret)) {
      const re = new RegExp(escapeRegExp(secret), "g");
      output = output.replace(re, "[REDACTED:SECRET]");
      excluded.add("known_secret");
    }
  }

  for (const rule of SECRET_REGEX_RULES) {
    rule.regex.lastIndex = 0;
    if (rule.name === "pattern:credential_assignment") {
      output = output.replace(
        rule.regex,
        (_match, key: string, sep: string, value: string, quote: string) => {
          const normalizedVal = value.trim();
          if (normalizedVal.startsWith("[REDACTED") || isValidCredentialRef(normalizedVal)) {
            return `${key}${sep}${value}${quote}`;
          }
          excluded.add(`field:${key.toLowerCase()}`);
          return `${key}${sep}[REDACTED]${quote}`;
        },
      );
    } else if (rule.replacement) {
      const replacement = rule.replacement;
      output = output.replace(rule.regex, () => {
        excluded.add(rule.name);
        return replacement;
      });
    }
    rule.regex.lastIndex = 0;
  }

  return {
    redacted: output,
    excludedSecrets: Array.from(excluded).sort(),
  };
}

/**
 * Deeply redacts secrets from strings, arrays, and plain objects, returning both the sanitized
 * clone and the sorted list of redacted field/pattern names for `excludedSecrets`.
 */
export function redactSecrets<T>(
  input: T,
  knownSecrets: readonly string[] = [],
): RedactionResult<T> {
  const excluded = new Set<string>();
  const seen = new WeakMap<object, unknown>();

  const walk = (value: unknown, keyPath: string[]): unknown => {
    if (typeof value === "string") {
      const { redacted, excludedSecrets } = redactString(value, knownSecrets);
      for (const item of excludedSecrets) excluded.add(item);
      return redacted;
    }

    if (value === null || value === undefined || typeof value !== "object") {
      return value;
    }

    if (value instanceof Date) {
      return new Date(value.getTime());
    }

    if (seen.has(value)) {
      return seen.get(value);
    }

    if (Array.isArray(value)) {
      const cloned: unknown[] = [];
      seen.set(value, cloned);
      for (let i = 0; i < value.length; i += 1) {
        cloned.push(walk(value[i], [...keyPath, String(i)]));
      }
      return cloned;
    }

    const record = value as Record<string, unknown>;
    const cloned: Record<string, unknown> = {};
    seen.set(value, cloned);

    for (const [key, fieldVal] of Object.entries(record)) {
      const lowerKey = key.toLowerCase();
      if (
        !SAFE_FIELD_NAMES.has(lowerKey) &&
        SENSITIVE_FIELD_RE.test(key) &&
        fieldVal !== null &&
        fieldVal !== undefined &&
        fieldVal !== ""
      ) {
        if (typeof fieldVal === "string" && isValidCredentialRef(fieldVal)) {
          cloned[key] = fieldVal;
        } else {
          const label =
            keyPath.length > 0 ? `field:${[...keyPath, key].join(".")}` : `field:${key}`;
          excluded.add(label);
          cloned[key] = "[REDACTED]";
        }
        continue;
      }

      if (lowerKey === "excludedsecrets" && Array.isArray(fieldVal)) {
        cloned[key] = [...fieldVal];
        continue;
      }

      cloned[key] = walk(fieldVal, [...keyPath, key]);
    }

    return cloned;
  };

  const redacted = walk(input, []) as T;

  return {
    redacted,
    excludedSecrets: Array.from(excluded).sort(),
  };
}

/**
 * Cross-platform credential-ref service supporting macOS Keychain, Linux `secret-tool`,
 * pluggable backends, and non-interactive mock mode (`BOTVIS_KEYCHAIN_MODE=mock`).
 */
export class KeychainService {
  readonly mode: KeychainMode;
  private readonly servicePrefix: string;
  private readonly securityBinary: string;
  private readonly linuxSecretToolBinary: string;
  private readonly backend: SecretStoreBackend | undefined;
  private readonly timeoutMs: number;
  private readonly mockStore = new Map<string, string>();

  constructor(options: KeychainServiceOptions = {}) {
    this.servicePrefix = options.servicePrefix ?? "botvis";
    this.securityBinary = options.securityBinary ?? "/usr/bin/security";
    this.linuxSecretToolBinary = options.linuxSecretToolBinary ?? "/usr/bin/secret-tool";
    this.backend = options.backend;
    this.timeoutMs = options.timeoutMs ?? 5_000;

    const envMode = process.env.BOTVIS_KEYCHAIN_MODE?.toLowerCase();
    if (options.mode) {
      this.mode = options.mode;
    } else if (options.backend) {
      this.mode = "custom";
    } else if (envMode === "mock") {
      this.mode = "mock";
    } else if (envMode === "macos") {
      this.mode = "macos";
    } else if (envMode === "linux") {
      this.mode = "linux";
    } else if (envMode === "windows") {
      this.mode = "windows";
    } else if (NodeFS.existsSync(this.securityBinary)) {
      this.mode = "macos";
    } else if (NodeFS.existsSync(this.linuxSecretToolBinary)) {
      this.mode = "linux";
    } else {
      this.mode = "mock";
    }
  }

  private mockKey(parsed: ParsedCredentialRef): string {
    return `${parsed.scheme}:${parsed.service}:${parsed.account}`;
  }

  async setSecret(credentialRef: string, secret: string): Promise<void> {
    if (!secret || typeof secret !== "string") {
      throw new Error("Secret value must be a non-empty string");
    }
    const parsed = parseCredentialRef(credentialRef, this.servicePrefix);
    if (parsed.scheme === "env") {
      throw new Error(`Cannot write secret to env reference "${credentialRef}"`);
    }

    if (this.backend && parsed.scheme === "keychain") {
      await this.backend.setSecret(parsed.service, parsed.account, secret);
      return;
    }

    if (
      this.mode === "mock" ||
      this.mode === "windows" ||
      this.mode === "custom" ||
      parsed.scheme !== "keychain"
    ) {
      this.mockStore.set(this.mockKey(parsed), secret);
      return;
    }

    if (this.mode === "linux") {
      await new Promise<void>((resolve, reject) => {
        const child = NodeChildProcess.spawn(
          this.linuxSecretToolBinary,
          [
            "store",
            `--label=Botvis ${parsed.service}/${parsed.account}`,
            "service",
            parsed.service,
            "account",
            parsed.account,
          ],
          { stdio: ["pipe", "ignore", "pipe"] },
        );
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `secret-tool exited with code ${String(code)}`));
        });
        child.stdin.end(secret);
      });
      return;
    }

    await execFileAsync(
      this.securityBinary,
      ["add-generic-password", "-U", "-s", parsed.service, "-a", parsed.account, "-w", secret],
      { timeout: this.timeoutMs },
    );
  }

  async getSecret(credentialRef: string): Promise<string | null> {
    const parsed = parseCredentialRef(credentialRef, this.servicePrefix);

    if (parsed.scheme === "env") {
      return process.env[parsed.account] ?? null;
    }

    if (this.backend && parsed.scheme === "keychain") {
      return this.backend.getSecret(parsed.service, parsed.account);
    }

    if (
      this.mode === "mock" ||
      this.mode === "windows" ||
      this.mode === "custom" ||
      parsed.scheme !== "keychain"
    ) {
      return this.mockStore.get(this.mockKey(parsed)) ?? null;
    }

    if (this.mode === "linux") {
      try {
        const { stdout } = await execFileAsync(
          this.linuxSecretToolBinary,
          ["lookup", "service", parsed.service, "account", parsed.account],
          { timeout: this.timeoutMs },
        );
        const value = stdout.replace(/\r?\n$/, "");
        return value.length > 0 ? value : null;
      } catch {
        return null;
      }
    }

    try {
      const { stdout } = await execFileAsync(
        this.securityBinary,
        ["find-generic-password", "-s", parsed.service, "-a", parsed.account, "-w"],
        { timeout: this.timeoutMs },
      );
      const value = stdout.replace(/\r?\n$/, "");
      return value.length > 0 ? value : null;
    } catch (error) {
      const err = error as Omit<NodeJS.ErrnoException, "code"> & {
        code?: string | number;
        stderr?: string;
      };
      // Exit code 44 = errSecItemNotFound, 36/51 = keychain locked or non-interactive UI denied.
      if (
        String(err.code) === "44" ||
        err.code === "ENOENT" ||
        (typeof err.stderr === "string" &&
          (/could not be found/i.test(err.stderr) ||
            /user interaction is not allowed/i.test(err.stderr)))
      ) {
        return null;
      }
      return null;
    }
  }

  async deleteSecret(credentialRef: string): Promise<boolean> {
    const parsed = parseCredentialRef(credentialRef, this.servicePrefix);

    if (parsed.scheme === "env") {
      return false;
    }

    if (this.backend && parsed.scheme === "keychain") {
      return this.backend.deleteSecret(parsed.service, parsed.account);
    }

    if (
      this.mode === "mock" ||
      this.mode === "windows" ||
      this.mode === "custom" ||
      parsed.scheme !== "keychain"
    ) {
      return this.mockStore.delete(this.mockKey(parsed));
    }

    if (this.mode === "linux") {
      try {
        await execFileAsync(
          this.linuxSecretToolBinary,
          ["clear", "service", parsed.service, "account", parsed.account],
          { timeout: this.timeoutMs },
        );
        return true;
      } catch {
        return false;
      }
    }

    try {
      await execFileAsync(
        this.securityBinary,
        ["delete-generic-password", "-s", parsed.service, "-a", parsed.account],
        { timeout: this.timeoutMs },
      );
      return true;
    } catch {
      return false;
    }
  }

  async hasSecret(credentialRef: string): Promise<boolean> {
    const parsed = parseCredentialRef(credentialRef, this.servicePrefix);
    if (parsed.scheme === "provider-session") {
      return true;
    }
    const secret = await this.getSecret(credentialRef);
    return secret !== null;
  }

  /**
   * Returns all secrets currently loaded in mock memory for redaction testing (never logs them).
   */
  getKnownMockSecrets(): string[] {
    return Array.from(this.mockStore.values());
  }
}
