import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  applyMcpConnectorsOrganize,
  buildMcpConnectorsOrganizePlan,
  deleteCodexTomlServer,
  deleteMcpConnectorSources,
  readStashedMcpEntries,
  setCodexTomlServerEnabled,
  setCodexTomlServerUrl,
  toggleMcpConnectorSources,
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
});
