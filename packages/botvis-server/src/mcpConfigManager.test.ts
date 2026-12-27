import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  applyMcpConnectorsOrganize,
  autoRepairBrokenMcpConfigs,
  buildMcpConnectorsOrganizePlan,
  deleteCodexTomlServer,
  deleteMcpConnectorSources,
  detectMcpConfigRepairIssues,
  readStashedMcpEntries,
  setCodexTomlServerEnabled,
  setCodexTomlServerUrl,
  toggleMcpConnectorSources,
  writeMcpRepairSettings,
} from "./mcpConfigManager.ts";
import { discoverLocalMcpServers } from "./mcpConnectors.ts";

function makeTempEnv() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-mcp-mgr-"));
  const homeDir = NodePath.join(root, "home");
  const dataDir = NodePath.join(root, "data");
  NodeFS.mkdirSync(homeDir, { recursive: true });
  NodeFS.mkdirSync(dataDir, { recursive: true });
  return {
    root,
    homeDir,
    dataDir,
    cleanup: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

describe("mcpConfigManager", () => {
  it("toggles and deletes Codex TOML servers while preserving comments and other tables", () => {
    const sample = [
      "# Top comment",
      'model = "gpt-5"',
      "",
      "[mcp_servers.computer-use]",
      'command = "npx"',
      'args = ["-y", "computer-use"]',
      "",
      "[mcp_servers.computer-use.env]",
      'DISPLAY = ":0"',
      "",
      "[mcp_servers.youidian]",
      'url = "https://pay.imgto.link/api/admin/ops/mcp"',
      "",
      "[features]",
      "multi_agent = true",
      "",
    ].join("\n");

    const disabled = setCodexTomlServerEnabled(sample, "computer-use", false);
    expect(disabled.changed).toBe(true);
    expect(disabled.content).toContain("# Top comment");
    expect(disabled.content).toContain("enabled = false");
    expect(disabled.content).toContain("[mcp_servers.computer-use.env]");

    const reenabled = setCodexTomlServerEnabled(disabled.content, "computer-use", true);
    expect(reenabled.changed).toBe(true);
    expect(reenabled.content).toContain("enabled = true");
    expect(reenabled.content).not.toContain("enabled = false");

    const unified = setCodexTomlServerUrl(
      reenabled.content,
      "youidian",
      "https://pay.youidian.com/api/admin/ops/mcp",
    );
    expect(unified.changed).toBe(true);
    expect(unified.content).toContain('url = "https://pay.youidian.com/api/admin/ops/mcp"');

    const deleted = deleteCodexTomlServer(unified.content, "computer-use");
    expect(deleted.changed).toBe(true);
    expect(deleted.content).not.toContain("[mcp_servers.computer-use]");
    expect(deleted.content).not.toContain("[mcp_servers.computer-use.env]");
    expect(deleted.content).toContain("[mcp_servers.youidian]");
    expect(deleted.content).toContain("[features]");
  });

  it("stashes and losslessly restores Claude Code MCP entries while keeping them visible as disabled", () => {
    const env = makeTempEnv();
    try {
      const claudePath = NodePath.join(env.homeDir, ".claude.json");
      NodeFS.writeFileSync(
        claudePath,
        JSON.stringify(
          {
            mcpServers: {
              rube: {
                type: "http",
                url: "https://rube.app/mcp",
                headers: { Authorization: "Bearer secret-token-123" },
              },
              plausible: {
                type: "http",
                url: "https://appview.fafafa.ai/api/ext/mcp",
              },
            },
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );

      // Disable rube -> stashed out of ~/.claude.json
      const disableRes = toggleMcpConnectorSources(
        { dataDir: env.dataDir, homeDir: env.homeDir },
        [{ serverName: "rube", client: "claude", configPath: claudePath, projectPath: null }],
        false,
      );
      expect(disableRes.ok).toBe(true);
      expect(disableRes.modifiedCount).toBe(1);
      expect(disableRes.backupFiles).toHaveLength(1);
      expect(NodeFS.statSync(disableRes.backupFiles[0]!).mode & 0o777).toBe(0o600);

      const claudeAfterDisable = JSON.parse(NodeFS.readFileSync(claudePath, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(claudeAfterDisable.mcpServers.rube).toBeUndefined();
      expect(claudeAfterDisable.mcpServers.plausible).toBeDefined();

      // Still appears in inventory when merged with stashed entries
      const stashed = readStashedMcpEntries(env.dataDir);
      expect(stashed).toHaveLength(1);
      const discovered = discoverLocalMcpServers({
        homeDir: env.homeDir,
        stashedEntries: stashed,
      });
      const rube = discovered.items.find((item) => item.name === "rube");
      expect(rube?.status).toBe("disabled");
      expect(rube?.sources[0]?.stashed).toBe(true);

      // Re-enable -> exact lossless restore including headers
      const enableRes = toggleMcpConnectorSources(
        { dataDir: env.dataDir, homeDir: env.homeDir },
        [{ serverName: "rube", client: "claude", configPath: claudePath, projectPath: null }],
        true,
      );
      expect(enableRes.ok).toBe(true);
      const claudeRestored = JSON.parse(NodeFS.readFileSync(claudePath, "utf8")) as {
        mcpServers: { rube: { headers: { Authorization: string } } };
      };
      expect(claudeRestored.mcpServers.rube.headers.Authorization).toBe("Bearer secret-token-123");
      expect(readStashedMcpEntries(env.dataDir)).toHaveLength(0);

      // Disable again and then permanently delete -> clears stash too
      toggleMcpConnectorSources(
        { dataDir: env.dataDir, homeDir: env.homeDir },
        [{ serverName: "rube", client: "claude", configPath: claudePath, projectPath: null }],
        false,
      );
      const deleteRes = deleteMcpConnectorSources({ dataDir: env.dataDir, homeDir: env.homeDir }, [
        { serverName: "rube", client: "claude", configPath: claudePath, projectPath: null },
      ]);
      expect(deleteRes.ok).toBe(true);
      expect(readStashedMcpEntries(env.dataDir)).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });

  it("uses native enabled flag for OpenCode and disabled flag for Cursor/Antigravity/Gemini", () => {
    const env = makeTempEnv();
    try {
      const opencodePath = NodePath.join(env.homeDir, ".config", "opencode", "opencode.json");
      const cursorPath = NodePath.join(env.homeDir, ".cursor", "mcp.json");
      NodeFS.mkdirSync(NodePath.dirname(opencodePath), { recursive: true });
      NodeFS.mkdirSync(NodePath.dirname(cursorPath), { recursive: true });

      NodeFS.writeFileSync(
        opencodePath,
        JSON.stringify({ mcp: { plausible: { type: "remote", url: "https://a.example/mcp" } } }),
      );
      NodeFS.writeFileSync(
        cursorPath,
        JSON.stringify({ mcpServers: { plausible: { url: "https://a.example/mcp" } } }),
      );

      const res = toggleMcpConnectorSources(
        { dataDir: env.dataDir, homeDir: env.homeDir },
        [
          {
            serverName: "plausible",
            client: "opencode",
            configPath: opencodePath,
            projectPath: null,
          },
          { serverName: "plausible", client: "cursor", configPath: cursorPath, projectPath: null },
        ],
        false,
      );
      expect(res.ok).toBe(true);
      expect(res.modifiedCount).toBe(2);

      const opencodeDoc = JSON.parse(NodeFS.readFileSync(opencodePath, "utf8")) as {
        mcp: { plausible: { enabled?: boolean; disabled?: boolean } };
      };
      const cursorDoc = JSON.parse(NodeFS.readFileSync(cursorPath, "utf8")) as {
        mcpServers: { plausible: { enabled?: boolean; disabled?: boolean } };
      };
      expect(opencodeDoc.mcp.plausible.enabled).toBe(false);
      expect(opencodeDoc.mcp.plausible.disabled).toBeUndefined();
      expect(cursorDoc.mcpServers.plausible.disabled).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  it("refuses to modify config paths outside the allowlist", () => {
    const env = makeTempEnv();
    try {
      const outsidePath = NodePath.join(env.root, "evil.json");
      NodeFS.writeFileSync(
        outsidePath,
        JSON.stringify({ mcpServers: { foo: { url: "https://x" } } }),
      );
      const res = deleteMcpConnectorSources({ dataDir: env.dataDir, homeDir: env.homeDir }, [
        { serverName: "foo", client: "cursor", configPath: outsidePath, projectPath: null },
      ]);
      expect(res.ok).toBe(false);
      expect(res.errors[0]?.message).toContain("Refusing to modify unrecognized MCP config path");
      expect(NodeFS.existsSync(outsidePath)).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  it("detects alias duplicates, legacy Antigravity duplicates, config drift, and applies cleanup", () => {
    const env = makeTempEnv();
    try {
      const codexPath = NodePath.join(env.homeDir, ".codex", "config.toml");
      const claudePath = NodePath.join(env.homeDir, ".claude.json");
      const agModern = NodePath.join(env.homeDir, ".gemini", "config", "mcp_config.json");
      const agLegacy = NodePath.join(env.homeDir, ".gemini", "antigravity", "mcp_config.json");

      NodeFS.mkdirSync(NodePath.dirname(codexPath), { recursive: true });
      NodeFS.mkdirSync(NodePath.dirname(agModern), { recursive: true });
      NodeFS.mkdirSync(NodePath.dirname(agLegacy), { recursive: true });

      NodeFS.writeFileSync(
        codexPath,
        [
          "[mcp_servers.computer-use]",
          'command = "cu-a"',
          "",
          "[mcp_servers.computer_use]",
          'command = "cu-b"',
          "",
          "[mcp_servers.youidian]",
          'url = "https://pay.imgto.link/api/admin/ops/mcp"',
          "",
        ].join("\n"),
      );
      NodeFS.writeFileSync(
        claudePath,
        JSON.stringify({
          mcpServers: {
            youidian: { url: "https://pay.imgto.link/api/admin/ops/mcp" },
            plausible: { url: "https://appview.fafafa.ai/api/ext/mcp" },
          },
        }),
      );
      NodeFS.writeFileSync(
        agModern,
        JSON.stringify({
          mcpServers: {
            youidian: { url: "https://pay.youidian.com/api/admin/ops/mcp" },
            plausible: { url: "https://appview.fafafa.ai/api/ext/mcp" },
          },
        }),
      );
      NodeFS.writeFileSync(
        agLegacy,
        JSON.stringify({
          mcpServers: {
            plausible: { url: "https://appview.fafafa.ai/api/ext/mcp" },
          },
        }),
      );

      const plan = buildMcpConnectorsOrganizePlan({ dataDir: env.dataDir, homeDir: env.homeDir });
      expect(plan.actionableCount).toBe(2); // same_file_alias + legacy_config_duplicate
      expect(plan.driftCount).toBe(1); // youidian drift
      expect(plan.sharedCount).toBe(1); // plausible shared

      const aliasGroup = plan.groups.find((g) => g.kind === "same_file_alias");
      expect(aliasGroup?.entries.map((e) => e.serverName)).toEqual([
        "computer-use",
        "computer_use",
      ]);

      const applyRes = applyMcpConnectorsOrganize({ dataDir: env.dataDir, homeDir: env.homeDir }, [
        {
          op: "delete",
          serverName: "computer_use",
          client: "codex",
          configPath: codexPath,
          projectPath: null,
        },
        {
          op: "delete",
          serverName: "plausible",
          client: "antigravity",
          configPath: agLegacy,
          projectPath: null,
        },
        {
          op: "unify_endpoint",
          serverName: "youidian",
          sourceClient: "antigravity",
          sourceConfigPath: agModern,
          sourceProjectPath: null,
          targetClient: "claude",
          targetConfigPath: claudePath,
          targetProjectPath: null,
        },
      ]);
      expect(applyRes.ok).toBe(true);
      expect(applyRes.appliedCount).toBe(3);

      const codexAfter = NodeFS.readFileSync(codexPath, "utf8");
      expect(codexAfter).toContain("[mcp_servers.computer-use]");
      expect(codexAfter).not.toContain("[mcp_servers.computer_use]");

      const claudeAfter = JSON.parse(NodeFS.readFileSync(claudePath, "utf8")) as {
        mcpServers: { youidian: { url: string } };
      };
      expect(claudeAfter.mcpServers.youidian.url).toBe(
        "https://pay.youidian.com/api/admin/ops/mcp",
      );

      const legacyAfter = JSON.parse(NodeFS.readFileSync(agLegacy, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(legacyAfter.mcpServers.plausible).toBeUndefined();
    } finally {
      env.cleanup();
    }
  });

  it("detects and auto-repairs relative Codex paths, stale .app bundle paths in TOML and plugin .mcp.json, and versioned extension paths", () => {
    const env = makeTempEnv();
    try {
      const fakeAppsDir = NodePath.join(env.root, "Applications");
      const chatGptApp = NodePath.join(fakeAppsDir, "ChatGPT.app");
      const nodeReplBin = NodePath.join(chatGptApp, "Contents/Resources/cua_node/bin/node_repl");
      const nodeBin = NodePath.join(chatGptApp, "Contents/Resources/cua_node/bin/node");
      const nodeModulesDir = NodePath.join(
        chatGptApp,
        "Contents/Resources/cua_node/lib/node_modules",
      );
      const codexCliBin = NodePath.join(
        chatGptApp,
        "Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      );
      for (const f of [nodeReplBin, nodeBin, codexCliBin]) {
        NodeFS.mkdirSync(NodePath.dirname(f), { recursive: true });
        NodeFS.writeFileSync(f, "#!/bin/sh\n", { mode: 0o755 });
      }
      NodeFS.mkdirSync(nodeModulesDir, { recursive: true });

      const codexHome = NodePath.join(env.homeDir, ".codex");
      const skyBin = NodePath.join(
        codexHome,
        "computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient",
      );
      NodeFS.mkdirSync(NodePath.dirname(skyBin), { recursive: true });
      NodeFS.writeFileSync(skyBin, "#!/bin/sh\n", { mode: 0o755 });

      const stalePrefix =
        "/Applications/.gettokenswitch-codex-backups/404f3389062b/d561f563/Codex.app";
      const codexTomlPath = NodePath.join(codexHome, "config.toml");
      NodeFS.writeFileSync(
        codexTomlPath,
        [
          "# Keep this comment",
          `notify = [${JSON.stringify(skyBin)}, "turn-ended"]`,
          "",
          "[mcp_servers.computer-use]",
          'command = "./Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient"',
          'args = ["mcp"]',
          'cwd = "."',
          "enabled = true",
          "",
          "[mcp_servers.node_repl]",
          "args = []",
          `command = "${stalePrefix}/Contents/Resources/cua_node/bin/node_repl"`,
          "",
          "[mcp_servers.node_repl.env]",
          `NODE_REPL_NODE_MODULE_DIRS = "${stalePrefix}/Contents/Resources/cua_node/lib/node_modules"`,
          `NODE_REPL_NODE_PATH = "${stalePrefix}/Contents/Resources/cua_node/bin/node"`,
          `NODE_REPL_TRUSTED_CODE_PATHS = "${codexHome}:${stalePrefix}/Contents/Resources/cua_node/lib/node_modules"`,
          `CODEX_CLI_PATH = "${stalePrefix}/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"`,
          "",
        ].join("\n"),
      );

      // Stale Codex plugin .mcp.json (cua_repl)
      const cuaPluginMcp = NodePath.join(
        codexHome,
        "plugins/cache/openai-bundled/unified-computer-use/26.1120.50957/.mcp.json",
      );
      NodeFS.mkdirSync(NodePath.dirname(cuaPluginMcp), { recursive: true });
      NodeFS.writeFileSync(
        cuaPluginMcp,
        JSON.stringify(
          {
            mcpServers: {
              cua_repl: {
                command: `${stalePrefix}/Contents/Resources/cua_node/bin/node_repl`,
                args: ["--require-browser-access"],
                enabled: true,
                env: {
                  NODE_REPL_NODE_PATH: `${stalePrefix}/Contents/Resources/cua_node/bin/node`,
                  NODE_REPL_TRUSTED_CODE_PATHS: `${codexHome}:${stalePrefix}/Contents/Resources/cua_node/lib/node_modules`,
                  CODEX_CLI_PATH: `${stalePrefix}/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`,
                },
              },
            },
          },
          null,
          2,
        ),
      );

      // Valid relative plugin .mcp.json (computer-history) must NOT be flagged
      const historyPluginDir = NodePath.join(
        codexHome,
        "plugins/cache/openai-bundled/computer-history/1.0.1",
      );
      const historyLauncher = NodePath.join(historyPluginDir, "bin/computer-use-client-launcher");
      NodeFS.mkdirSync(NodePath.dirname(historyLauncher), { recursive: true });
      NodeFS.writeFileSync(historyLauncher, "#!/bin/sh\n", { mode: 0o755 });
      NodeFS.writeFileSync(
        NodePath.join(historyPluginDir, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            "computer-history": {
              command: "./bin/computer-use-client-launcher",
              args: ["computer-history", "mcp"],
              cwd: ".",
            },
          },
        }),
      );

      // Claude config: 1 outdated versioned extension path (auto-fixable) + 1 uninstalled missing binary (manual only)
      const extNewBin = NodePath.join(
        env.homeDir,
        ".antigravity/extensions/highagency.pencildev-0.7.0/out/mcp-server",
      );
      NodeFS.mkdirSync(NodePath.dirname(extNewBin), { recursive: true });
      NodeFS.writeFileSync(extNewBin, "#!/bin/sh\n", { mode: 0o755 });

      const claudePath = NodePath.join(env.homeDir, ".claude.json");
      NodeFS.writeFileSync(
        claudePath,
        JSON.stringify(
          {
            mcpServers: {
              pencil: {
                command: NodePath.join(
                  env.homeDir,
                  ".antigravity/extensions/highagency.pencildev-0.6.23/out/mcp-server",
                ),
                args: [],
              },
              "ghost-mcp": {
                command: "/nonexistent/ghost/bin/server",
                args: [],
              },
            },
          },
          null,
          2,
        ),
      );

      const scanOpts = {
        dataDir: env.dataDir,
        homeDir: env.homeDir,
        appSearchDirs: [fakeAppsDir],
      };

      // Discovery includes Codex plugin cua_repl
      const discovered = discoverLocalMcpServers({ homeDir: env.homeDir });
      expect(discovered.items.some((i) => i.name === "cua_repl")).toBe(true);

      // Detection finds all 5 issues and ignores valid computer-history
      const detected = detectMcpConfigRepairIssues(scanOpts);
      expect(detected.map((i) => i.serverName).toSorted()).toEqual([
        "computer-use",
        "cua_repl",
        "ghost-mcp",
        "node_repl",
        "pencil",
      ]);
      expect(detected.find((i) => i.serverName === "computer-use")?.autoFixable).toBe(true);
      expect(detected.find((i) => i.serverName === "node_repl")?.autoFixable).toBe(true);
      expect(detected.find((i) => i.serverName === "cua_repl")?.autoFixable).toBe(true);
      expect(detected.find((i) => i.serverName === "pencil")?.autoFixable).toBe(true);
      expect(detected.find((i) => i.serverName === "ghost-mcp")?.autoFixable).toBe(false);

      // When auto-repair is turned off, nothing is mutated
      writeMcpRepairSettings(env.dataDir, { autoRepairBrokenPaths: false });
      const pausedOutcome = autoRepairBrokenMcpConfigs(scanOpts);
      expect(pausedOutcome.repaired).toHaveLength(0);
      expect(pausedOutcome.remainingIssues).toHaveLength(5);

      // Re-enable auto-repair -> fixes all 4 high-confidence paths with backups, leaves ghost-mcp untouched
      writeMcpRepairSettings(env.dataDir, { autoRepairBrokenPaths: true });
      const healed = autoRepairBrokenMcpConfigs(scanOpts);
      expect(healed.repaired.map((r) => r.serverName).toSorted()).toEqual([
        "computer-use",
        "cua_repl",
        "node_repl",
        "pencil",
      ]);
      expect(healed.remainingIssues.map((i) => i.serverName)).toEqual(["ghost-mcp"]);

      // Verify TOML rewrite preserved comment and updated computer-use + node_repl + env paths
      const tomlAfter = NodeFS.readFileSync(codexTomlPath, "utf8");
      expect(tomlAfter).toContain("# Keep this comment");
      expect(tomlAfter).toContain(`command = ${JSON.stringify(skyBin)}`);
      expect(tomlAfter).toContain(
        `cwd = ${JSON.stringify(NodePath.join(codexHome, "computer-use"))}`,
      );
      expect(tomlAfter).toContain(`command = ${JSON.stringify(nodeReplBin)}`);
      expect(tomlAfter).toContain(
        `NODE_REPL_TRUSTED_CODE_PATHS = ${JSON.stringify(`${codexHome}:${nodeModulesDir}`)}`,
      );
      expect(tomlAfter).not.toContain(stalePrefix);

      // Verify Codex plugin .mcp.json updated cleanly and supports JSON toggle
      const cuaAfter = JSON.parse(NodeFS.readFileSync(cuaPluginMcp, "utf8")) as {
        mcpServers: {
          cua_repl: { command: string; enabled: boolean; env: Record<string, string> };
        };
      };
      expect(cuaAfter.mcpServers.cua_repl.command).toBe(nodeReplBin);
      expect(cuaAfter.mcpServers.cua_repl.env.NODE_REPL_NODE_PATH).toBe(nodeBin);
      expect(cuaAfter.mcpServers.cua_repl.env.CODEX_CLI_PATH).toBe(codexCliBin);

      // Verify Claude pencil updated to 0.7.0 while ghost-mcp was not removed
      const claudeAfter = JSON.parse(NodeFS.readFileSync(claudePath, "utf8")) as {
        mcpServers: { pencil: { command: string }; "ghost-mcp": { command: string } };
      };
      expect(claudeAfter.mcpServers.pencil.command).toBe(extNewBin);
      expect(claudeAfter.mcpServers["ghost-mcp"].command).toBe("/nonexistent/ghost/bin/server");

      // Idempotent second run
      const secondRun = autoRepairBrokenMcpConfigs(scanOpts);
      expect(secondRun.repaired).toHaveLength(0);
      expect(secondRun.remainingIssues.map((i) => i.serverName)).toEqual(["ghost-mcp"]);

      // Toggle Codex plugin .mcp.json via JSON `enabled` flag
      const toggleRes = toggleMcpConnectorSources(
        scanOpts,
        [{ serverName: "cua_repl", client: "codex", configPath: cuaPluginMcp, projectPath: null }],
        false,
      );
      expect(toggleRes.ok).toBe(true);
      const cuaDisabled = JSON.parse(NodeFS.readFileSync(cuaPluginMcp, "utf8")) as {
        mcpServers: { cua_repl: { enabled: boolean } };
      };
      expect(cuaDisabled.mcpServers.cua_repl.enabled).toBe(false);
    } finally {
      env.cleanup();
    }
  });
});
