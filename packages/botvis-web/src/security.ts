/**
 * Client-side security guards for Botvis credentials.
 * Botvis stores only credential references (`credentialRef`) in control-plane state,
 * never raw API keys, OAuth tokens, or private key material.
 */

const ALLOWED_CREDENTIAL_REF_PREFIXES = [
  "keychain://",
  "keyring://",
  "env:",
  "oauth:",
  "1password://",
  "op://",
  "vault://",
  "secret://",
  "cred://",
  "ref:",
  "profile:",
] as const;

const PLAINTEXT_SECRET_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly pattern: RegExp;
}> = [
  {
    label: "OpenAI/Anthropic/xAI API key",
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/i,
  },
  {
    label: "GitHub personal access token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  { label: "AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { label: "Bearer token", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i },
  {
    label: "JWT token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  { label: "Private key block", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: "Long raw hex secret", pattern: /^[a-f0-9]{40,}$/i },
];

export interface CredentialRefValidationResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly matchedPattern?: string;
}

export function detectPlaintextSecret(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  for (const rule of PLAINTEXT_SECRET_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return rule.label;
    }
  }
  return null;
}

export function validateCredentialRef(value: string): CredentialRefValidationResult {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, reason: "Credential reference is required." };
  }
  if (/\s/.test(trimmed)) {
    return {
      ok: false,
      reason: "Credential reference cannot contain whitespace or inline headers.",
    };
  }
  const detected = detectPlaintextSecret(trimmed);
  if (detected !== null) {
    return {
      ok: false,
      matchedPattern: detected,
      reason: `Plaintext secret rejected (${detected}). Store a reference such as keychain://botvis/claude/default or env:ANTHROPIC_API_KEY instead.`,
    };
  }
  const hasAllowedPrefix = ALLOWED_CREDENTIAL_REF_PREFIXES.some((prefix) =>
    trimmed.toLowerCase().startsWith(prefix),
  );
  if (!hasAllowedPrefix) {
    return {
      ok: false,
      reason:
        "Credential reference must use a reference scheme (keychain://, env:, oauth:, 1password://, op://, vault://, secret://, cred://, ref:, profile:).",
    };
  }
  const suffix = trimmed.slice(trimmed.indexOf(":") + 1).replace(/^\/\//, "");
  if (suffix.trim().length < 2) {
    return {
      ok: false,
      reason: "Credential reference identifier after scheme is too short.",
    };
  }
  return { ok: true };
}
