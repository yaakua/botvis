// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  probeCodexNativeComputerUse,
  resolveCodexCallerContext,
} from "./CodexNativeComputerUse.ts";

function makeTempCodexHome() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "codex-native-cu-"));
  const homeDir = NodePath.join(root, "home");
  const codexHome = NodePath.join(homeDir, ".codex");
  NodeFS.mkdirSync(codexHome, { recursive: true });
  return {
    root,
    homeDir,
    codexHome,
    cleanup: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

describe("CodexNativeComputerUse", () => {
  it("detects healthy computer-use in config.toml and flags broken relative paths", () => {
    const env = makeTempCodexHome();
    try {
      const skyBin = NodePath.join(env.codexHome, "computer-use/SkyComputerUseClient");
      NodeFS.mkdirSync(NodePath.dirname(skyBin), { recursive: true });
      NodeFS.writeFileSync(skyBin, "#!/bin/sh\n", { mode: 0o755 });

      const tomlPath = NodePath.join(env.codexHome, "config.toml");

      // Broken relative path with cwd = "." -> detected but unhealthy
      NodeFS.writeFileSync(
        tomlPath,
        [
          "[mcp_servers.computer-use]",
          'command = "./SkyComputerUseClient"',
          'cwd = "."',
          "enabled = true",
        ].join("\n"),
      );
      const broken = probeCodexNativeComputerUse({
        homeDir: env.homeDir,
        codexHome: env.codexHome,
      });
      expect(broken.detected).toBe(true);
      expect(broken.healthy).toBe(false);
      expect(broken.serverName).toBe("computer-use");

      // Valid absolute path -> detected and healthy
      NodeFS.writeFileSync(
        tomlPath,
        [
          "[mcp_servers.computer-use]",
          `command = ${JSON.stringify(skyBin)}`,
          `cwd = ${JSON.stringify(NodePath.dirname(skyBin))}`,
          "enabled = true",
        ].join("\n"),
      );
      const healthy = probeCodexNativeComputerUse({
        homeDir: env.homeDir,
        codexHome: env.codexHome,
      });
      expect(healthy.detected).toBe(true);
      expect(healthy.healthy).toBe(true);
      expect(healthy.serverName).toBe("computer-use");
    } finally {
      env.cleanup();
    }
  });

  it("detects healthy cua_repl in Codex plugin cache and respects plugin disable flags", () => {
    const env = makeTempCodexHome();
    try {
      const nodeReplBin = NodePath.join(env.root, "node_repl");
      NodeFS.writeFileSync(nodeReplBin, "#!/bin/sh\n", { mode: 0o755 });

      const pluginMcp = NodePath.join(
        env.codexHome,
        "plugins/cache/openai-bundled/unified-computer-use/26.1120.50957/.mcp.json",
      );
      NodeFS.mkdirSync(NodePath.dirname(pluginMcp), { recursive: true });
      NodeFS.writeFileSync(
        pluginMcp,
        JSON.stringify({
          mcpServers: {
            cua_repl: {
              command: nodeReplBin,
              args: ["--require-browser-access"],
              enabled: true,
            },
          },
        }),
      );

      const healthy = probeCodexNativeComputerUse({
        homeDir: env.homeDir,
        codexHome: env.codexHome,
      });
      expect(healthy.detected).toBe(true);
      expect(healthy.healthy).toBe(true);
      expect(healthy.serverName).toBe("cua_repl");

      // Disabling unified-computer-use plugin in config.toml ignores cua_repl
      NodeFS.writeFileSync(
        NodePath.join(env.codexHome, "config.toml"),
        ['[plugins."unified-computer-use@openai-bundled"]', "enabled = false"].join("\n"),
      );
      const disabled = probeCodexNativeComputerUse({
        homeDir: env.homeDir,
        codexHome: env.codexHome,
      });
      expect(disabled.detected).toBe(false);
      expect(disabled.healthy).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  it("resolves Codex vs non-Codex caller contexts from providerInstances", () => {
    const instances = {
      "codex-work": {
        driver: "codex",
        config: { shadowHomePath: "/tmp/codex-work-home" },
      },
      "claude-main": {
        driver: "claudeAgent",
        config: { homePath: "/tmp/claude-home" },
      },
    };
    expect(resolveCodexCallerContext("codex-work", instances)).toEqual({
      isCodex: true,
      codexHome: "/tmp/codex-work-home",
    });
    expect(resolveCodexCallerContext("claude-main", instances)).toEqual({
      isCodex: false,
    });
    expect(resolveCodexCallerContext("codex", undefined)).toEqual({
      isCodex: true,
    });
    expect(resolveCodexCallerContext("claudeAgent", undefined)).toEqual({
      isCodex: false,
    });
  });
});
