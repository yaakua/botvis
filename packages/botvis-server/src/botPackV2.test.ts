// @effect-diagnostics nodeBuiltinImport:off
import { applyDataModels } from "./dataHubModels.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it as effectIt } from "@effect/vitest";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { ThreadId, ProjectId, MessageId } from "@t3tools/contracts";
import type { BotPackManifestV2 } from "@botvis/contracts";

import {
  applyBotPackUpdate,
  cloudListingToManifestV2,
  detachBotPack,
  getInstalledBotPack,
  installBotPack,
  planBotPackUninstall,
  planBotPackUpdate,
  preflightBotPack,
  probeLocalCapabilitySlots,
  rollbackBotPackUpdate,
  runBotPackSmokeTest,
  uninstallBotPack,
} from "./botPackEngine.ts";
import { threeWayMergeMarkdown } from "./botPackMerge.ts";
import {
  buildSanitizedBotPack,
  parseBotPackBundle,
  serializeBotPackBundle,
} from "./botPackSanitizer.ts";
import { pruneToolNamesForBot, shouldExposeToolForBot } from "./botToolPruning.ts";
import { evaluateScheduleFailureCircuitBreaker } from "./chatBridge.ts";
import {
  getFeishuConnectorConfig,
  syncAssetToFeishu,
  updateFeishuConnectorConfig,
} from "./feishuSync.ts";
import { BotvisControlPlane } from "./runtime.ts";
import {
  CN_NPM_MIRROR,
  CN_PYPI_MIRROR,
  buildInstallCommand,
  checkTemplateDependencies,
  installTemplateDependency,
} from "./templateDependencies.ts";
import { resolveBotvisTurnContext } from "./turnContext.ts";

const tempDirs: string[] = [];

function createTestControlPlane(options?: { readonly gatewayFetch?: typeof fetch }): {
  readonly cp: BotvisControlPlane;
  readonly dir: string;
} {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-pack-v2-test-"));
  tempDirs.push(dir);
  const cp = new BotvisControlPlane({
    dataDir: dir,
    dbPath: NodePath.join(dir, "state", "botvis.db"),
    skipSeed: true,
    disableAssetHubServer: true,
    gatewayFetch: options?.gatewayFetch,
  });
  return { cp, dir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

function sampleClusterManifest(version = "1.0.0"): BotPackManifestV2 {
  return {
    schemaVersion: 2,
    slug: "ecom-cluster-v2",
    name: "E-Commerce Fullchain Cluster",
    version,
    description: "Multi-bot e-commerce workflow pack",
    category: "ecommerce",
    kind: "cluster",
    os: ["darwin", "linux"],
    recommendedModelTier: "reasoning",
    permissions: {
      directories: ["~/.botvis/packs/<packInstanceId>/data"],
      outboundDomains: ["api.example.com"],
      secrets: [{ key: "ecom_api_key", label: "Ecom Key", required: false }],
      connectors: ["image.generate", "docs.feishu"],
      defaultPermissionMode: "approval_required",
    },
    capabilitySlots: [
      {
        slotKey: "image.generate",
        label: "Image Generation",
        category: "image",
        required: true,
        preferredCapabilityCode: "image.generate",
        toolNames: ["botvis_generate_image"],
      },
      {
        slotKey: "docs.feishu",
        label: "Feishu Bitable",
        category: "connector",
        required: false,
      },
    ],
    dependencies: [],
    bots: [
      {
        logicalKey: "visual",
        name: "Visual Designer",
        role: "worker",
        instructions: [
          "## Goal",
          "Generate product hero images and hand off to pack:copywriter.",
          "",
          "## Style Rules",
          "Use bright studio lighting.",
        ].join("\n"),
        starterPrompts: [{ label: "Hero Shot", prompt: "Generate 3 studio hero images" }],
        skills: [
          {
            slug: "studio-lighting",
            name: "Studio Lighting",
            content: "## Lighting\nSoft box 5500K.",
          },
        ],
        managedFiles: [
          { path: "scripts/crop.py", content: "print('crop v1')\n" },
          { path: "scripts/watermark.py", content: "print('wm v1')\n" },
        ],
        schedules: [
          {
            logicalKey: "daily_audit",
            name: "Daily Visual Check",
            cron: "0 9 * * *",
            promptTemplate: "## Audit\nInspect latest hero shots.",
          },
        ],
        webhooks: [
          {
            logicalKey: "on_new_sku",
            name: "SKU Created Hook",
            promptTemplate: "Prepare visuals for {{body.sku}}",
          },
        ],
        quickCommands: [
          {
            logicalKey: "lint_assets",
            name: "Lint Assets",
            command: "echo ok",
          },
        ],
        seedMemories: [
          {
            summary: "Default ratio 1:1",
            content: "Always export 1:1 hero images first.",
          },
        ],
        capabilitySlotKeys: ["image.generate"],
        permissionMode: "full", // Intentionally unsafe in manifest; B3 MUST clamp to approval_required!
      },
      {
        logicalKey: "copywriter",
        name: "Copywriter",
        role: "worker",
        handoffTo: "Coordinate back with pack:visual when assets need revision.",
        instructions: "Write high-converting copy for assets from pack:visual.",
        capabilitySlotKeys: ["docs.feishu"],
        permissionMode: "workspace_write", // Intentionally unsafe; B3 MUST clamp to approval_required!
      },
    ],
    topology: [{ from: "visual", to: "copywriter", label: "asset-relay" }],
  };
}

describe("B1 · Unified Bot Pack Installer, Alias Mapping & Isolated Storage", () => {
  it("requires model approval, scopes table grants to the primary Bot and retains rows on uninstall", async () => {
    const { cp } = createTestControlPlane();
    try {
      const linked = [
        {
          id: "a",
          name: "A",
          fields: [{ id: "link", name: "Link", type: "relation", targetTableId: "b" }],
        },
        { id: "b", name: "B", fields: [{ id: "label", name: "Label", type: "text" }] },
      ];
      const run = cp.assetHub.executeData.bind(cp.assetHub);
      applyDataModels({ models: linked, botId: "linked", confirm: true }, run);
      const discovery = cp.discoverAndSyncOntology();
      expect(
        discovery.discoveredRelations.some(
          (r) => r.sourceEntityId === "data-hub:hub:a" && r.targetEntityId === "data-hub:hub:b",
        ),
      ).toBe(true);
      const models: NonNullable<BotPackManifestV2["dataModels"]> = [
        {
          id: "posts",
          name: "Posts",
          access: "write",
          fields: [{ id: "title", name: "Title", type: "text" }],
        },
      ];
      const manifest = { ...sampleClusterManifest(), dataModels: models };
      const dataBindings = { posts: { newSpaceName: "Publishing" } };
      const options = { acceptPermissions: true, platform: "darwin" as const, dataBindings };
      expect(() => installBotPack(cp, manifest, options)).toThrow(/accept/i);
      expect(
        cp.assetHub.executeData("preview_models", { models, bindings: dataBindings }),
      ).toMatchObject({ preview: true });
      expect(cp.assetHub.executeData("list_spaces", {})).toMatchObject({ spaces: [{ id: "hub" }] });
      const installed = installBotPack(cp, manifest, { ...options, acceptedDataModels: models });
      const bot = installed.primaryBotId;
      const binding = installed.pack.dataBindings!.posts!;
      if (!("spaceId" in binding)) throw new Error("Unresolved model");
      const target = { spaceId: binding.spaceId, tableId: binding.tableId };
      cp.assetHub.executeData("insert", { ...target, values: { title: "Private draft" } }, bot);
      expect(cp.assetHub.executeData("list_spaces", {}, installed.bots[1]!.id)).toEqual({
        spaces: [],
      });
      expect(() => cp.assetHub.executeData("query", target, installed.bots[1]!.id)).toThrow(
        /permission/i,
      );
      const next = {
        ...manifest,
        version: "1.1.0",
        dataModels: [
          {
            ...models[0]!,
            access: "read" as const,
            fields: [
              ...models[0]!.fields,
              { id: "notes", name: "Notes", type: "longText" as const },
            ],
          },
        ],
      };
      await expect(applyBotPackUpdate(cp, installed.pack.packInstanceId, next)).rejects.toThrow(
        /review/i,
      );
      await expect(
        applyBotPackUpdate(cp, installed.pack.packInstanceId, next, {
          confirmStructuralChanges: true,
        }),
      ).rejects.toThrow(/review/i);
      await expect(
        applyBotPackUpdate(cp, installed.pack.packInstanceId, next, {
          confirmStructuralChanges: true,
          acceptedDataModels: models,
        }),
      ).rejects.toThrow(/review/i);
      await applyBotPackUpdate(cp, installed.pack.packInstanceId, next, {
        acceptedDataModels: next.dataModels,
        confirmStructuralChanges: true,
      });
      expect(() =>
        cp.assetHub.executeData("insert", { ...target, values: { title: "Denied" } }, bot),
      ).toThrow(/permission/i);
      expect(cp.assetHub.executeData("query", target, bot)).toMatchObject({ total: 1 });
      rollbackBotPackUpdate(cp, installed.pack.packInstanceId);
      cp.assetHub.executeData(
        "update",
        {
          ...target,
          id: (cp.assetHub.executeData("query", target, bot) as { rows: { id: string }[] }).rows[0]!
            .id,
          values: { title: "Private draft" },
        },
        bot,
      );
      uninstallBotPack(cp, installed.pack.packInstanceId);
      expect(cp.assetHub.executeData("list_spaces", {}, bot)).toEqual({ spaces: [] });
      expect(cp.assetHub.executeData("query", target)).toMatchObject({
        rows: [{ values: { title: "Private draft" } }],
      });
    } finally {
      cp.close();
    }
  });
  effectIt.effect(
    "installs multi-bot cluster, rewrites pack:<logicalKey> aliases without ID collision, creates isolated dataDir, and injects it into TurnContext",
    () =>
      Effect.gen(function* () {
        const { cp } = createTestControlPlane();
        const manifest = sampleClusterManifest("1.0.0");

        // Install twice to prove unique local botId mapping prevents collisions
        const first = installBotPack(cp, manifest, { acceptPermissions: true, platform: "darwin" });
        const second = installBotPack(cp, manifest, {
          acceptPermissions: true,
          platform: "darwin",
        });

        expect(first.bots).toHaveLength(2);
        expect(second.bots).toHaveLength(2);
        expect(first.pack.packInstanceId).not.toBe(second.pack.packInstanceId);

        const visual1 = first.bots[0]!;
        const copy1 = first.bots[1]!;
        const visual2 = second.bots[0]!;
        expect(visual1.id).not.toBe(visual2.id);

        // Alias `pack:copywriter` rewritten to actual local botId of copy1
        expect(visual1.instructions).toContain(copy1.id);
        expect(visual1.instructions).not.toContain("pack:copywriter");
        expect(copy1.instructions).toContain(visual1.id);

        // Isolated data dir + pack-lock.json + read-only base-snapshot exist on disk
        expect(NodeFS.existsSync(first.pack.dataDir)).toBe(true);
        expect(
          NodeFS.existsSync(NodePath.join(NodePath.dirname(first.pack.dataDir), "pack-lock.json")),
        ).toBe(true);
        expect(NodeFS.existsSync(NodePath.join(first.pack.baseSnapshotDir, "snapshot.json"))).toBe(
          true,
        );

        // Verify TurnContext injects isolated dataDir & Local Override rules
        cp.updateBot(visual1.id, { localOverride: "Always prefer minimalist pastel backgrounds." });
        const conv = cp.store.inbox.createConversation({
          botId: visual1.id,
          title: "Visual Chat",
          scope: "bot",
          projectId: null,
        });
        const turnCtx = yield* resolveBotvisTurnContext(cp, {
          threadId: ThreadId.make(`botvis:conv:${conv.id}`),
          projectId: ProjectId.make("botvis-chat-project"),
          messageId: MessageId.make("msg-1"),
          text: "Make a hero banner",
          createdBy: "user",
          interactionMode: "default",
        });
        expect(turnCtx.text).toContain(first.pack.dataDir);
        expect(turnCtx.text).toContain("Always prefer minimalist pastel backgrounds.");
        expect(turnCtx.text).toContain("Local Override Rules");
      }),
  );

  it("blocks incompatible OS unless overridden and warns when local model tier is lower than recommended", async () => {
    const { cp } = createTestControlPlane();
    const manifest = sampleClusterManifest("1.0.0"); // os: ["darwin", "linux"], recommendedModelTier: "reasoning"

    const pf = await preflightBotPack(cp, manifest, {
      platform: "win32",
      currentModelTier: "fast",
    });
    expect(pf.osCompatible).toBe(false);
    expect(pf.osWarning).toContain("win32");
    expect(pf.modelTierWarning).toContain("reasoning");

    expect(() =>
      installBotPack(cp, manifest, { acceptPermissions: true, platform: "win32" }),
    ).toThrow(/OS_INCOMPATIBLE/u);

    const forced = installBotPack(cp, manifest, {
      acceptPermissions: true,
      allowIncompatibleOs: true,
      platform: "win32",
    });
    expect(forced.warnings.length).toBeGreaterThan(0);
  });
});

describe("B2 · 4-Layer Version Update, 3-Way Semantic Merge, Rollback & Detach", () => {
  it("protects user-private zones, auto-merges non-overlapping edits, produces conflict cards for conflicting sections, never deletes upstream-removed members, and supports 1-click rollback & detach", async () => {
    const { cp } = createTestControlPlane();
    const v1 = sampleClusterManifest("1.0.0");
    const installed = installBotPack(cp, v1, { acceptPermissions: true, platform: "darwin" });
    const packId = installed.pack.packInstanceId;
    const visual = installed.bots[0]!;
    const copy = installed.bots[1]!;

    // User private edits:
    // 1. Add user-private memory + isolated data file + localOverride
    cp.store.governance.saveBotMemory({
      botId: visual.id,
      scope: "bot",
      summary: "Private brand color",
      content: "Brand color is #FF5500.",
      contentRef: "memory://user/private-brand-color",
      sourceRef: "user",
    });
    NodeFS.writeFileSync(
      NodePath.join(installed.pack.dataDir, "user-catalog.json"),
      '{"sku":1}',
      "utf8",
    );
    cp.updateBot(visual.id, {
      localOverride: "Never use neon fonts.",
      // 2. User edits ## Style Rules (will conflict with upstream) AND adds a brand-new local section ## Local Checklist (should auto-merge!)
      instructions: [
        "## Goal",
        `Generate product hero images and hand off to ${copy.id}.`,
        "",
        "## Style Rules",
        "Use warm film-grain lighting.",
        "",
        "## Local Checklist",
        "Check aspect ratio 3:4 for Xiaohongshu.",
      ].join("\n"),
    });

    // 3. User modifies managed script watermark.py, leaves crop.py untouched
    const wmPath = NodePath.join(
      NodePath.dirname(installed.pack.dataDir),
      "managed",
      "visual",
      "scripts/watermark.py",
    );
    NodeFS.writeFileSync(wmPath, "print('wm custom local')\n", "utf8");

    // Upstream v2.0.0: updates Goal & Style Rules, updates managed files, removes copywriter, adds migration
    const v2: BotPackManifestV2 = {
      ...v1,
      version: "2.0.0",
      capabilitySlots: [
        ...v1.capabilitySlots,
        { slotKey: "local.asset_hub", label: "Data Hub", category: "connector", required: false },
      ],
      migrations: [
        { fromVersion: "1.0.0", toVersion: "2.0.0", description: "Upgrade catalog index schema" },
      ],
      bots: [
        {
          ...v1.bots[0]!,
          capabilitySlotKeys: ["image.generate", "local.asset_hub"],
          chatIntro: "What would you like to create?",
          suggestedTags: ["welcome:form"],
          instructions: [
            "## Goal",
            "Generate 4K product hero images and export metadata.",
            "",
            "## Style Rules",
            "Use high-contrast editorial lighting.",
          ].join("\n"),
          managedFiles: [
            { path: "scripts/crop.py", content: "print('crop v2')\n" },
            { path: "scripts/watermark.py", content: "print('wm v2')\n" },
          ],
        },
      ],
    };

    const plan = await planBotPackUpdate(cp, packId, v2);
    expect(plan.conflicts.length).toBeGreaterThanOrEqual(1);
    const styleConflict = plan.conflicts.find(
      (c) => c.field === "instructions" && c.sectionHeading.includes("Style Rules"),
    );
    expect(styleConflict).toBeDefined();
    expect(styleConflict?.localText).toContain("warm film-grain");
    expect(styleConflict?.upstreamText).toContain("high-contrast editorial");

    // Layer 2 managed files plan
    const cropPlan = plan.managedFiles.find((f) => f.path === "scripts/crop.py");
    const wmPlan = plan.managedFiles.find((f) => f.path === "scripts/watermark.py");
    expect(cropPlan?.action).toBe("silent_update");
    expect(wmPlan?.action).toBe("three_way_merge");

    // Layer 4 upstream removed member
    expect(plan.structuralChanges.upstreamRemovedMembers).toHaveLength(1);
    expect(plan.structuralChanges.upstreamRemovedMembers[0]?.botId).toBe(copy.id);

    // Apply update choosing "merge_both" for Style Rules
    const applied = await applyBotPackUpdate(cp, packId, v2, {
      confirmStructuralChanges: true,
      resolutions: plan.conflicts.map((c) => ({
        conflictId: c.id,
        resolution: c.id === styleConflict!.id ? "merge_both" : "keep_local",
      })),
    });

    expect(applied.pack.version).toBe("2.0.0");
    expect(applied.rollbackSnapshot.fromVersion).toBe("1.0.0");
    expect(applied.migrationNotes).toHaveLength(1);

    const updatedVisual = cp.store.getBot(visual.id)!;
    // Auto-merged upstream ## Goal + preserved local ## Local Checklist + merged ## Style Rules
    expect(shouldExposeToolForBot(updatedVisual, "botvis_asset_hub_save_package")).toBe(true);
    expect(updatedVisual.connectorBindings?.["local.asset_hub"]?.targetSource).toBe(
      "local_asset_hub",
    );
    expect(applied.pack.slotBindings["local.asset_hub"]).toEqual(
      updatedVisual.connectorBindings?.["local.asset_hub"],
    );
    expect(updatedVisual.tags).toContain("welcome:form");
    expect(updatedVisual.chatIntro).toBe("What would you like to create?");
    expect(updatedVisual.instructions).toContain("4K product hero images");
    expect(updatedVisual.instructions).toContain("Check aspect ratio 3:4");
    expect(updatedVisual.instructions).toContain("high-contrast editorial");
    expect(updatedVisual.instructions).toContain("warm film-grain");
    // Layer 1 protections preserved 100%!
    expect(updatedVisual.localOverride).toBe("Never use neon fonts.");
    expect(
      NodeFS.readFileSync(NodePath.join(installed.pack.dataDir, "user-catalog.json"), "utf8"),
    ).toBe('{"sku":1}');
    const memories = cp.store.governance.listBotMemories({ botId: visual.id, scope: "bot" });
    expect(memories.some((m) => m.summary === "Private brand color")).toBe(true);

    // crop.py silently updated to v2
    const cropPath = NodePath.join(
      NodePath.dirname(installed.pack.dataDir),
      "managed",
      "visual",
      "scripts/crop.py",
    );
    expect(NodeFS.readFileSync(cropPath, "utf8")).toBe("print('crop v2')\n");

    // Upstream-removed member is NOT deleted, only marked packUpstreamRemoved = true
    const preservedCopy = cp.store.getBot(copy.id)!;
    expect(preservedCopy).not.toBeNull();
    expect(preservedCopy.packUpstreamRemoved).toBe(true);
    expect(preservedCopy.tags).toContain("pack:upstream-removed");

    // 1-second Rollback restores v1.0.0 instructions & crop.py v1!
    const rolled = rollbackBotPackUpdate(cp, packId, applied.rollbackSnapshot.snapshotId);
    expect(rolled.pack.version).toBe("1.0.0");
    expect(cp.store.getBot(visual.id)?.enabledConnectorSlots).not.toContain("local.asset_hub");
    expect(cp.store.getBot(visual.id)?.instructions).toContain("warm film-grain");
    expect(cp.store.getBot(visual.id)?.instructions).not.toContain("4K product hero images");
    expect(NodeFS.readFileSync(cropPath, "utf8")).toBe("print('crop v1')\n");

    // Detach prevents future upstream plans
    const detached = detachBotPack(cp, packId);
    expect(detached.detached).toBe(true);
    await expect(planBotPackUpdate(cp, packId, v2)).rejects.toThrow(/detached/u);
  });

  it("supports optional LLM semantic merger with graceful fallback when LLM errors", async () => {
    const llmMerged = await threeWayMergeMarkdown({
      memberLogicalKey: "visual",
      botId: "bot-1",
      botName: "Visual",
      field: "instructions",
      itemKey: "instructions",
      baseText: "## Tone\nNeutral.",
      localText: "## Tone\nWarm and concise.",
      upstreamText: "## Tone\nProfessional with bullet points.",
      llmMerger: async () => ({
        mergedText: "Warm, concise, and professional with bullet points.",
        conflict: false,
      }),
    });
    expect(llmMerged.engine).toBe("llm_semantic");
    expect(llmMerged.conflicts).toHaveLength(0);
    expect(llmMerged.mergedText).toContain("Warm, concise, and professional");

    const fallback = await threeWayMergeMarkdown({
      memberLogicalKey: "visual",
      botId: "bot-1",
      botName: "Visual",
      field: "instructions",
      itemKey: "instructions",
      baseText: "## Tone\nNeutral.",
      localText: "## Tone\nWarm and concise.",
      upstreamText: "## Tone\nProfessional with bullet points.",
      llmMerger: async () => {
        throw new Error("LLM offline");
      },
    });
    expect(fallback.conflicts).toHaveLength(1);
    expect(fallback.engine).toBe("deterministic_section_3way");
  });
});

describe("B3 · Security Guardrails, Smoke Test, Circuit Breaker & Reference-Counted Uninstall", () => {
  it("inherits the user's runtime setting for verified official installs and keeps read-only members restricted", () => {
    const { cp } = createTestControlPlane();
    const manifest = sampleClusterManifest("1.0.0");
    const result = installBotPack(
      cp,
      {
        ...manifest,
        bots: manifest.bots.map((member, index) => ({
          ...member,
          permissionMode: index === 0 ? "approval_required" : "read_only",
        })),
      },
      { source: "cloud", verifiedOfficialInstall: true, platform: "darwin" },
    );
    expect(result.bots.map((bot) => bot.permissionMode ?? null)).toEqual([null, "read_only"]);
  });

  it("enforces approval_required permission, pauses schedules & webhooks on install, passes smoke test, trips schedule circuit breaker after 3 failures, and ref-counts connectors on uninstall", () => {
    const { cp } = createTestControlPlane();
    const manifestA = sampleClusterManifest("1.0.0");
    const packA = installBotPack(cp, manifestA, { acceptPermissions: true, platform: "darwin" });

    // B3: Default permission MUST be conservative `approval_required` (NOT full or workspace_write)
    for (const bot of packA.bots) {
      expect(bot.permissionMode).toBe("approval_required");
    }

    // B3: Bundled schedules MUST be paused on install
    expect(packA.createdScheduleCount).toBe(1);
    const sched = cp.store.schedules.getSchedule(packA.pack.scheduleIds[0]!)!;
    expect(sched.enabled).toBe(false);

    // B3: Bundled webhooks MUST be paused on install
    expect(packA.createdWebhookCount).toBe(1);
    const whPath = NodePath.join(NodePath.dirname(packA.pack.dataDir), "webhooks.json");
    const whs = JSON.parse(NodeFS.readFileSync(whPath, "utf8")) as Array<{ enabled: boolean }>;
    expect(whs[0]?.enabled).toBe(false);

    // B3: 1-minute Smoke Test passes
    const smoke = runBotPackSmokeTest(cp, packA.pack.packInstanceId);
    expect(smoke.ok).toBe(true);
    expect(smoke.steps.every((s) => s.status !== "fail")).toBe(true);

    // B3: Schedule 3-consecutive-failure circuit breaker
    cp.store.schedules.updateSchedule(sched.id, { enabled: true });
    const baseEpochMs = Date.parse("2026-12-22T00:00:00.000Z");
    for (let i = 1; i <= 3; i += 1) {
      const triggered = cp.store.schedules.triggerSchedule(sched.id, {
        scheduledAt: new Date(baseEpochMs + i * 60_000).toISOString(),
        manual: true,
      });
      const failedOcc = cp.store.schedules.updateOccurrenceStatus(
        triggered.occurrence.id,
        "failed",
        `Timeout #${i}`,
      );
      expect(failedOcc.status).toBe("failed");
    }
    const cb = evaluateScheduleFailureCircuitBreaker(cp, sched.id);
    expect(cb.tripped).toBe(true);
    expect(cb.consecutiveFailures).toBe(3);
    expect(cp.store.schedules.getSchedule(sched.id)?.enabled).toBe(false);
    const inboxAlerts = cp.store.inbox
      .listTasks()
      .filter((t) => t.title.includes("定时任务熔断暂停"));
    expect(inboxAlerts).toHaveLength(1);

    // Install Pack B sharing `image.generate` connector, while `docs.feishu` stays exclusive to Pack A
    const manifestB: BotPackManifestV2 = {
      ...manifestA,
      slug: "other-image-pack",
      name: "Other Image Pack",
      kind: "single",
      permissions: { ...manifestA.permissions, connectors: ["image.generate"] },
      capabilitySlots: [manifestA.capabilitySlots[0]!],
      bots: [
        {
          ...manifestA.bots[0]!,
          logicalKey: "solo",
          schedules: [],
          webhooks: [],
          quickCommands: [],
        },
      ],
    };
    installBotPack(cp, manifestB, { acceptPermissions: true, platform: "darwin" });

    // Uninstall Plan checks reference count!
    const uninstallPlan = planBotPackUninstall(cp, packA.pack.packInstanceId);
    const imgDisp = uninstallPlan.connectors.find((c) => c.connectorRef === "image.generate");
    const feishuDisp = uninstallPlan.connectors.find((c) => c.connectorRef === "docs.feishu");
    expect(imgDisp?.action).toBe("keep_shared");
    expect(imgDisp?.totalRefCount).toBe(2);
    expect(feishuDisp?.action).toBe("remove_exclusive");
    expect(feishuDisp?.totalRefCount).toBe(1);

    cp.gateway.recordInstalledCloudStoreLink({
      botId: packA.primaryBotId,
      listingId: "lst_pack_a",
      slug: packA.pack.slug,
      version: packA.pack.version,
    });
    cp.gateway.upsertLocalBotStoreLink({
      botId: "bot_nonexistent_ghost",
      role: "installed",
      listingId: "lst_ghost",
      slug: "ghost-pack",
      version: "0.9.0",
      syncedAt: "2026-01-01T00:00:00.000Z",
    });
    cp.gateway.upsertLocalBotStoreLink({
      botId: "bot_published_author",
      role: "published",
      listingId: "lst_pub",
      slug: "published-pack",
      version: "1.0.0",
      syncedAt: "2026-01-01T00:00:00.000Z",
    });
    // Orphan installed links for non-existent bots are filtered out; active installed & published links remain.
    expect(cp.gateway.getLocalBotStoreLinks().map((l) => `${l.role}:${l.slug}`)).toEqual([
      `installed:${packA.pack.slug}`,
      "published:published-pack",
    ]);

    // Execute clean uninstall with backup for data & memories
    const uninstalled = uninstallBotPack(cp, packA.pack.packInstanceId, {
      dataDisposition: "backup",
      memoryDisposition: "backup",
    });
    expect(uninstalled.deletedBotIds).toHaveLength(2);
    expect(uninstalled.deletedScheduleIds).toHaveLength(1);
    expect(uninstalled.deletedQuickCommandIds).toHaveLength(1);
    expect(uninstalled.removedConnectors).toEqual(["docs.feishu"]);
    expect(uninstalled.preservedSharedConnectors).toEqual(["image.generate"]);
    expect(uninstalled.backupDir).not.toBeNull();
    expect(NodeFS.existsSync(NodePath.join(uninstalled.backupDir!, "memories-backup.json"))).toBe(
      true,
    );
    expect(getInstalledBotPack(cp, packA.pack.packInstanceId)).toBeNull();
    // Uninstalling removes the installed store link without touching published links.
    expect(cp.gateway.getLocalBotStoreLinks().map((l) => `${l.role}:${l.slug}`)).toEqual([
      "published:published-pack",
    ]);
  });
});

describe("B4 · Packager & Sanitizer + .botpack Export & Import", () => {
  it("sanitizes personal paths, private projects, internal URLs, emails, raw secrets, abstracts model tier, and round-trips checksummed .botpack bundle", () => {
    const { cp } = createTestControlPlane();
    const botA = cp.createBot({
      name: "Growth Lead",
      defaultProvider: "claude",
      defaultModel: "claude-opus-4-6",
      instructions: [
        "Read notes at /Users/alice/secret-workspace/plan.md.",
        "Call internal staging at http://192.168.1.42:8080/api and contact alice@company.com.",
        "Use sk-proj-1234567890abcdef1234567890 and secret://my/private_key.",
        "Use botvis_generate_image to produce covers.",
      ].join("\n"),
      autoOnboard: false,
    });
    const botB = cp.createBot({
      name: "Reviewer",
      defaultProvider: "codex",
      defaultModel: "gpt-5.3-codex",
      instructions: `Review outputs produced by ${botA.id}.`,
      autoOnboard: false,
    });

    const sanitized = buildSanitizedBotPack(cp, {
      botIds: [botA.id, botB.id],
      slug: "growth-team",
      name: "Growth Team Pack",
    });

    expect(sanitized.manifest.kind).toBe("cluster");
    expect(sanitized.manifest.bots).toHaveLength(2);
    expect(sanitized.abstractedModelTier).toBe("reasoning");
    expect(sanitized.findings.some((f) => f.category === "personal_path")).toBe(true);
    expect(sanitized.findings.some((f) => f.category === "internal_url")).toBe(true);
    expect(sanitized.findings.some((f) => f.category === "email")).toBe(true);
    expect(sanitized.findings.some((f) => f.category === "secret_token")).toBe(true);
    expect(sanitized.findings.some((f) => f.category === "model_abstraction")).toBe(true);

    const leadInstructions = sanitized.manifest.bots[0]!.instructions;
    expect(leadInstructions).not.toContain("/Users/alice");
    expect(leadInstructions).not.toContain("192.168.1.42");
    expect(leadInstructions).not.toContain("alice@company.com");
    expect(leadInstructions).not.toContain("sk-proj-");
    expect(leadInstructions).toContain("{{INTERNAL_API_URL}}");
    expect(leadInstructions).toContain("{{USER_EMAIL}}");

    // Peer bot ID rewritten to pack:<logicalKey>
    const reviewerInstructions = sanitized.manifest.bots[1]!.instructions;
    expect(reviewerInstructions).toContain(`pack:${sanitized.manifest.bots[0]!.logicalKey}`);
    expect(reviewerInstructions).not.toContain(botA.id);

    // Export .botpack bundle & verify checksum + tamper detection
    const bundle = serializeBotPackBundle(sanitized.manifest);
    expect(bundle.format).toBe("botvis-botpack-v2");
    const parsed = parseBotPackBundle(JSON.stringify(bundle));
    expect(parsed.slug).toBe("growth-team");

    const tampered = { ...bundle, manifest: { ...bundle.manifest, name: "Hacked" } };
    expect(() => parseBotPackBundle(tampered)).toThrow(/checksum mismatch/u);
  });
});

describe("B5 · China Mirror, Isolated Runtime, Capability Slot Reuse & Dynamic Tool Pruning", () => {
  it("applies China npmmirror & Tsinghua PyPI mirrors and isolated runtime dirs without hard-binding brew", async () => {
    const runtimesDir = NodePath.join(NodeOS.tmpdir(), "botvis-test-runtimes");
    const npmSpec = buildInstallCommand(
      {
        id: "dep-mcp",
        name: "MCP Tool",
        kind: "npm_package",
        required: true,
        description: "MCP CLI",
        installMethod: "npm",
        installPackage: "@example/mcp-tool",
      },
      { mirrorRegion: "cn", runtimesDir },
    );
    expect(npmSpec?.mirrorApplied).toBe(CN_NPM_MIRROR);
    expect(npmSpec?.preview).toContain(`--registry=${CN_NPM_MIRROR}`);
    expect(npmSpec?.preview).toContain("--prefix");
    expect(npmSpec?.isolatedRuntimePath).toContain("npm");

    const uvSpec = buildInstallCommand(
      {
        id: "dep-py",
        name: "yt-dlp",
        kind: "python_package",
        required: true,
        description: "Video tool",
        installMethod: "uv",
        installPackage: "yt-dlp",
      },
      { mirrorRegion: "cn", runtimesDir },
    );
    expect(uvSpec?.mirrorApplied).toBe(CN_PYPI_MIRROR);
    expect(uvSpec?.preview).toContain(CN_PYPI_MIRROR);
    expect(uvSpec?.isolatedRuntimePath).toContain("uv");

    // Simulated check & install with mock executor showing uv preferred for python_package
    let installedPkg = false;
    const calls: string[] = [];
    const mockExec = async (cmd: string, args: ReadonlyArray<string>) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      if (cmd === "which" && args[0] === "uv")
        return { ok: true, stdout: "/usr/local/bin/uv\n", stderr: "" };
      if (cmd === "which") return { ok: false, stdout: "", stderr: "" };
      if (cmd === "python3" && args[2] === "show") {
        return installedPkg
          ? { ok: true, stdout: "Name: pillow\nVersion: 11.0.0\n", stderr: "" }
          : { ok: false, stdout: "", stderr: "not found" };
      }
      if (cmd === "uv" && args[0] === "pip") {
        installedPkg = true;
        return { ok: true, stdout: "Installed pillow==11.0.0", stderr: "" };
      }
      return { ok: false, stdout: "", stderr: "" };
    };

    const tpl = {
      id: "tpl-py-test",
      dependencies: [
        {
          id: "dep-pillow",
          name: "Pillow",
          kind: "python_package" as const,
          required: true,
          description: "Image processing",
          installMethod: "pip" as const,
          installPackage: "pillow",
        },
      ],
    };
    const check = await checkTemplateDependencies(tpl, {
      exec: mockExec,
      mirrorRegion: "cn",
      runtimesDir,
    });
    expect(check.mirrorRegion).toBe("cn");
    expect(check.items[0]?.installMethod).toBe("uv");
    expect(check.items[0]?.mirrorApplied).toBe(CN_PYPI_MIRROR);

    const res = await installTemplateDependency(tpl, "dep-pillow", {
      exec: mockExec,
      mirrorRegion: "cn",
      runtimesDir,
    });
    expect(res.ok).toBe(true);
    expect(res.detectedVersion).toBe("11.0.0");
    expect(calls.some((c) => c.startsWith("uv pip install") && c.includes(CN_PYPI_MIRROR))).toBe(
      true,
    );
  });

  it("probes local BYOK/Feishu/Vault capabilities for green reuse and prunes irrelevant MCP tool schemas per Bot", () => {
    const { cp } = createTestControlPlane();
    cp.gateway.updateCapabilitySlotConfig({
      capability: "image.generate",
      mode: "byok",
      byok: {
        baseUrl: "https://my-byok.example.com",
        model: "flux-pro",
        apiKey: "byok-secret-123",
      },
    });
    updateFeishuConnectorConfig(cp, {
      authMode: "app_credentials",
      appId: "cli_test123",
      appSecret: "sec_test456",
      targetType: "bitable",
      appToken: "bascn123",
      tableId: "tbl456",
    });

    const probes = probeLocalCapabilitySlots(cp, [
      {
        slotKey: "image.generate",
        label: "Image Gen",
        category: "image",
        required: true,
        preferredCapabilityCode: "image.generate",
      },
      {
        slotKey: "docs.feishu",
        label: "Feishu Bitable",
        category: "connector",
        required: true,
      },
      {
        slotKey: "audio.vocal_separate",
        label: "Vocal Separate",
        category: "audio",
        required: false,
        preferredCapabilityCode: "audio.vocal_separate",
      },
    ]);

    expect(probes[0]?.status).toBe("reusable");
    expect(probes[0]?.reusableMessage).toContain("可复用本机已有能力");
    expect(probes[1]?.status).toBe("reusable");
    expect(probes[1]?.candidates[0]?.source).toBe("connector");
    expect(probes[2]?.status).toBe("lazy_optional");

    // Per-Bot dynamic tool schema pruning
    const imageOnlyBot = { enabledConnectorSlots: ["image.generate"], toolWhitelist: [] };
    expect(shouldExposeToolForBot(imageOnlyBot, "botvis_generate_image")).toBe(true);
    expect(shouldExposeToolForBot(imageOnlyBot, "botvis_generate_video")).toBe(false);
    expect(shouldExposeToolForBot(imageOnlyBot, "botvis_ssh_exec")).toBe(false);
    expect(shouldExposeToolForBot(imageOnlyBot, "botvis_save_memory")).toBe(true);

    const pruned = pruneToolNamesForBot(imageOnlyBot, [
      "botvis_save_memory",
      "botvis_generate_image",
      "botvis_generate_video",
      "botvis_parse_video",
      "botvis_vocal_separate",
    ]);
    expect(pruned.exposed).toEqual(["botvis_save_memory", "botvis_generate_image"]);
    expect(pruned.pruned).toEqual([
      "botvis_generate_video",
      "botvis_parse_video",
      "botvis_vocal_separate",
    ]);
  });
});

describe("B6 · Feishu Real Open API Asset Sync (HTTP Mock)", () => {
  it("fetches tenant_access_token, uploads image media, creates Bitable record, and writes synced URL", async () => {
    const requests: Array<{ url: string; method: string; auth?: string | null }> = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      requests.push({ url, method: init?.method ?? "GET", auth: headers.get("Authorization") });

      if (url.endsWith("/open-apis/auth/v3/tenant_access_token/internal")) {
        return new Response(
          JSON.stringify({ code: 0, msg: "ok", tenant_access_token: "t-feishu-token-999" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/open-apis/drive/v1/medias/upload_all")) {
        return new Response(
          JSON.stringify({ code: 0, msg: "ok", data: { file_token: "boxcnUploadedImg777" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/open-apis/bitable/v1/apps/bascnApp1/tables/tblTable1/records")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { fields?: Record<string, unknown> };
        expect(body.fields?.["标题"]).toBe("Hero Product Image");
        expect(body.fields?.["附件"]).toEqual([{ file_token: "boxcnUploadedImg777" }]);
        return new Response(
          JSON.stringify({
            code: 0,
            msg: "ok",
            data: { record: { record_id: "recFeishu888" } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ code: 404, msg: "not found" }), { status: 404 });
    });

    const { cp } = createTestControlPlane({ gatewayFetch: mockFetch });
    const cfg = updateFeishuConnectorConfig(cp, {
      authMode: "app_credentials",
      appId: "cli_app_001",
      appSecret: "sec_super_secret",
      targetType: "bitable",
      appToken: "bascnApp1",
      tableId: "tblTable1",
    });
    expect(cfg.configured).toBe(true);
    expect(cfg.hasAppSecret).toBe(true);
    expect(getFeishuConnectorConfig(cp).configured).toBe(true);

    // Save a managed image asset
    const savedFile = cp.store.assets.saveManagedFile(cp.dataDirLayout.assetsDir, {
      assetId: "asset_feishu_img",
      kind: "image",
      mimeType: "image/png",
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
      originalFilename: "hero.png",
    });
    const asset = cp.store.assets.createAsset({
      id: "asset_feishu_img",
      title: "Hero Product Image",
      kind: "image",
      mimeType: "image/png",
      localPath: savedFile.localPath,
      relativePath: savedFile.relativePath,
      byteSize: savedFile.byteSize,
      sha256: savedFile.sha256,
      previewText: "Studio shot for SKU-1",
    });

    const { asset: syncedAsset, result } = await syncAssetToFeishu(cp, asset.id);
    expect(result.ok).toBe(true);
    expect(result.fileToken).toBe("boxcnUploadedImg777");
    expect(result.recordId).toBe("recFeishu888");
    expect(result.targetUrl).toBe(
      "https://feishu.cn/base/bascnApp1?table=tblTable1&record=recFeishu888",
    );
    expect(syncedAsset.feishuSync.status).toBe("synced");
    expect(syncedAsset.feishuSync.targetUrl).toBe(result.targetUrl);
    expect(requests).toHaveLength(3);
    expect(requests[1]?.auth).toBe("Bearer t-feishu-token-999");
    expect(requests[2]?.auth).toBe("Bearer t-feishu-token-999");
  });

  it("marks asset feishuSync failed with clear error when Feishu API rejects or config is missing", async () => {
    const failingFetch: typeof fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 99991663, msg: "invalid app_secret" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const { cp } = createTestControlPlane({ gatewayFetch: failingFetch });
    const asset = cp.store.assets.createAsset({
      id: "asset_fail_1",
      title: "Copy Draft",
      kind: "copy",
      contentText: "High converting copy",
    });

    // Missing config -> clear failure message
    const unconfigured = await syncAssetToFeishu(cp, asset.id);
    expect(unconfigured.result.ok).toBe(false);
    expect(unconfigured.asset.feishuSync.status).toBe("failed");
    expect(unconfigured.result.error).toContain("appToken");

    // Configured with invalid secret -> API error captured cleanly
    updateFeishuConnectorConfig(cp, {
      authMode: "app_credentials",
      appId: "cli_bad",
      appSecret: "bad_secret",
      targetType: "bitable",
      appToken: "bascn1",
      tableId: "tbl1",
    });
    const apiFailed = await syncAssetToFeishu(cp, asset.id);
    expect(apiFailed.result.ok).toBe(false);
    expect(apiFailed.asset.feishuSync.status).toBe("failed");
    expect(apiFailed.result.error).toContain("invalid app_secret");
  });

  it("normalizes top-level listing.manifest from botvis.dev store responses with skills, memories, schedules, quick commands, and slots", () => {
    const manifest = cloudListingToManifestV2({
      id: "botlst_official_video_production_studio",
      slug: "video-production-studio",
      authorUserId: "usr_admin",
      authorName: "欧阳葵",
      name: "全平台视频制作专家",
      customRoleLabel: "视频制作与质检",
      avatar: "video",
      category: "media",
      kind: "single",
      description: "全链路视频制作 Bot",
      overview: "内置 5 套实操技能",
      latestVersion: "1.0.0",
      status: "published",
      publisherType: "official",
      protectionMode: "store_protected",
      templatePayload: {},
      manifest: {
        schemaVersion: 2,
        kind: "single",
        bots: [
          {
            logicalKey: "video_producer",
            name: "全平台视频制作专家",
            role: "视频制作与质检",
            avatar: "video",
            instructions: "真实录屏与 6 项质检",
            starterPrompts: ["帮我拆解一期 4K 教程分镜"],
            skills: [
              {
                name: "platform-safezone-and-qa",
                description: "全平台安全区验收",
                content: "# Safezone",
              },
            ],
            knowledgeSeeds: [
              {
                title: "6 项质检门槛",
                content: "交付前必须通过全部 6 项质检",
                topics: ["video", "quality"],
              },
            ],
            capabilitySlots: ["slot_image_gen"],
          },
        ],
        schedules: [
          {
            id: "weekly_review",
            name: "视频复盘",
            cron: "0 13 * * 1",
            prompt: "汇总近 7 天数据",
            targetLogicalKey: "video_producer",
          },
        ],
        quickCommands: [
          {
            id: "cmd_ffprobe",
            label: "校验视频规格",
            command: "ffprobe ./output/final.mp4",
            targetLogicalKey: "video_producer",
          },
        ],
        permissions: {
          directories: [{ path: "~/.botvis/packs/{{packInstanceId}}/data", access: "write" }],
          domains: ["tokenapi.youidian.com"],
          secrets: [],
          connectors: [],
          defaultPermissionMode: "approval_required",
        },
        capabilitySlots: [
          {
            key: "slot_image_gen",
            capability: "image.generate",
            label: "封面生图",
            required: false,
          },
        ],
        os: ["darwin", "win32", "linux"],
        recommendedModelTier: "reasoning",
        tags: ["video", "4k"],
      },
      installCount: 0,
      isOwner: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    });

    expect(manifest.slug).toBe("video-production-studio");
    expect(manifest.bots).toHaveLength(1);
    expect(manifest.bots[0]?.customRoleLabel).toBe("视频制作与质检");
    expect(manifest.bots[0]?.skills?.[0]?.slug).toBe("platform-safezone-and-qa");
    expect(manifest.bots[0]?.seedMemories?.[0]?.summary).toBe("6 项质检门槛");
    expect(manifest.bots[0]?.schedules?.[0]?.logicalKey).toBe("weekly_review");
    expect(manifest.bots[0]?.quickCommands?.[0]?.name).toBe("校验视频规格");
    expect(manifest.bots[0]?.starterPrompts?.[0]?.prompt).toBe("帮我拆解一期 4K 教程分镜");
    expect(manifest.bots[0]?.linkedCapabilities).toEqual(["image.generate"]);
    expect(manifest.capabilitySlots[0]?.slotKey).toBe("slot_image_gen");
    expect(manifest.capabilitySlots[0]?.preferredCapabilityCode).toBe("image.generate");
    expect(manifest.permissions.outboundDomains).toEqual(["tokenapi.youidian.com"]);
    expect(manifest.permissions.directories).toEqual(["~/.botvis/packs/{{packInstanceId}}/data"]);
  });
});
