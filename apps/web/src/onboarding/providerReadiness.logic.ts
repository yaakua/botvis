import type { ExecutionEnvironmentPlatformOs, ServerProvider } from "@t3tools/contracts";
import {
  claudeMirrorInstallScriptUrl,
  codexMirrorInstallScriptUrl,
  DEFAULT_CLI_MIRROR_BASE_URL,
} from "@t3tools/shared/cliMirror";

export function getOnboardingProviderState(provider: ServerProvider | undefined) {
  if (provider === undefined) return "checking";
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (provider.statusPending === true) return "checking";
  if (!provider.installed && provider.status === "warning" && provider.auth.status === "unknown")
    return "checking";
  if (!provider.installed) return "install";
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  return "attention";
}

// These need no Node/npm, download from Botvis's R2 mirror (with official fallback),
// and install where provider maintenance recognizes native binaries.
const NATIVE_INSTALL_COMMANDS = {
  claudeAgent: {
    windows: `irm ${claudeMirrorInstallScriptUrl(DEFAULT_CLI_MIRROR_BASE_URL, "windows")} | iex`,
    posix: `curl -fsSL ${claudeMirrorInstallScriptUrl(DEFAULT_CLI_MIRROR_BASE_URL, "posix")} | bash`,
  },
  codex: {
    windows: `irm ${codexMirrorInstallScriptUrl(DEFAULT_CLI_MIRROR_BASE_URL, "windows")} | iex`,
    posix: `curl -fsSL ${codexMirrorInstallScriptUrl(DEFAULT_CLI_MIRROR_BASE_URL, "posix")} | sh`,
  },
} as const;

export function resolveOnboardingProviderInstallCommand(
  driver: keyof typeof NATIVE_INSTALL_COMMANDS,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  const commands = NATIVE_INSTALL_COMMANDS[driver];
  return platform === "windows" ? commands.windows : commands.posix;
}
