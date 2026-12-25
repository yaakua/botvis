// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { McpSchema, McpServer } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  BotvisControlPlane,
  BotvisControlPlaneService,
} from "../../../../packages/botvis-server/src/runtime.ts";
import { resolveBotvisTurnContext } from "../../../../packages/botvis-server/src/turnContext.ts";
import { BrowserAutomationService } from "../../../../packages/computer-use-server/src/browser/BrowserAutomationService.ts";
import { ComputerUseService } from "../../../../packages/computer-use-server/src/computerUse/ComputerUseService.ts";
import { BotService } from "../../../../packages/tasks-server/src/bots/BotService.ts";
import { TaskRepository } from "../../../../packages/tasks-server/src/persistence/TaskRepository.ts";
import { TaskAgentService } from "../../../../packages/tasks-server/src/agents/TaskAgentService.ts";
import { TaskAutomationService } from "../../../../packages/tasks-server/src/automations/TaskAutomationService.ts";
import { InstructionUpdatesService } from "../../../../packages/tasks-server/src/instructionUpdates/InstructionUpdatesService.ts";
import { AllChatsInstructions } from "../../../../packages/tasks-server/src/persistence/AllChatsInstructions.ts";
import { TaskScheduleService } from "../../../../packages/tasks-server/src/schedule/TaskScheduleService.ts";
import { TaskToolService } from "../../../../packages/tasks-server/src/tools/TaskToolService.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import {
  computeDynamicAdapterBudget,
  generateSyntheticExternalCatalog,
  measureAdvertisedTools,
} from "../mcp/McpToolBudget.testkit.ts";
import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { DocumentText } from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderSignIn from "../provider/ProviderSignIn.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import { PUBLIC_SERVER_PRODUCT } from "./publicProduct.ts";
import { ServerProduct, productMcpToolsLayer } from "./ServerProduct.ts";

function buildMockDeps(tmpDir: string) {
  const cp = new BotvisControlPlane({ dataDir: tmpDir });
  return {
    cp,
    dispose: () => {
      cp.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function makeScope(
  threadId: string | undefined,
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = [
    "preview",
    "orchestration",
    "worktree",
    "device",
    "pull-requests",
    "issues",
  ],
): McpInvocationContext.McpInvocationScope {
  return {
    environmentId: EnvironmentId.make("env-test"),
    requestNamespace: threadId ?? "outside-client",
    capabilities: new Set(capabilities),
    issuedAt: 1,
    thread:
      threadId === undefined
        ? undefined
        : {
            threadId: ThreadId.make(threadId),
            providerSessionId: `sess-${threadId}`,
            providerInstanceId: ProviderInstanceId.make("opencode"),
          },
    client:
      threadId === undefined
        ? {
            sessionId: "outside-1",
            label: "External Client",
            access: "read-only",
          }
        : undefined,
  };
}

function makeAssemblyLayer(cp: BotvisControlPlane, tmpDir: string) {
  const mockServices = Layer.mergeAll(
    Layer.succeed(BotvisControlPlaneService, cp),
    ServerConfig.layerTest(tmpDir, tmpDir),
    ServerSettings.layerTest(),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(null),
      streamDomainEvents: Stream.empty,
    }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
    Layer.mock(ThreadSearch.ThreadSearch)({}),
    Layer.mock(ProjectStore.ProjectStoreV2)({}),
    Layer.mock(AssetSigner.AssetSigner)({}),
    Layer.mock(ServerEnvironment.ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("env-test")),
    }),
    Layer.mock(EnvironmentTheme.EnvironmentThemeService)({}),
    Layer.mock(GitWorkflowService.GitWorkflowService)({}),
    Layer.mock(GitVcsDriver.GitVcsDriver)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "" }),
    Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
    Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
    Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
    PreviewAutomationBroker.layer,
    Layer.mock(PreviewBrowser.PreviewBrowser)({}),
    Layer.mock(PreviewManager.PreviewManager)({}),
    Layer.mock(McpProviderSessions.McpProviderSessions)({}),
    Layer.mock(DeviceService.DeviceService)({}),
    Layer.mock(ProjectService.ProjectService)({}),
    Layer.mock(GitManager.GitManager)({}),
    Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
    Layer.mock(PullRequestService.PullRequestService)({}),
    Layer.mock(IssueService.IssueService)({}),
    Layer.mock(ThreadIssueService.ThreadIssueService)({}),
    Layer.mock(Orchestrator.OrchestratorV2)({}),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadShell: () => Effect.succeed(null),
    }),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(ProviderSignIn.ProviderSignIn)({}),
    Layer.mock(PeerForwarding)({}),
    Layer.mock(PeerLinks.PeerLinks)({}),
    Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
    Layer.mock(RemoteDelegation.RemoteDelegation)({}),
    Layer.mock(DocumentText)({}),
    Layer.mock(ServerSecretStore)({}),
    Layer.succeed(BrowserAutomationService, {} as never),
    Layer.succeed(ComputerUseService, {} as never),
    Layer.mock(TaskRepository)({}),
    Layer.mock(BotService)({
      memoryModeChanges: Stream.empty,
      forThread: () => Effect.succeed(null),
    }),
    Layer.mock(TaskToolService)({}),
    Layer.mock(TaskAgentService)({}),
    Layer.mock(TaskAutomationService)({}),
    Layer.mock(TaskScheduleService)({}),
    Layer.mock(InstructionUpdatesService)({}),
    Layer.mock(AllChatsInstructions)({}),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  return Layer.mergeAll(
    productMcpToolsLayer.pipe(Layer.provideMerge(McpHttpServer.layerTools)),
    McpHttpServer.layerToolSearch,
  ).pipe(Layer.provideMerge(McpHttpServer.layerInProcessMcpServer), Layer.provide(mockServices));
}

describe("Botvis real product MCP budget & exposure (T01)", () => {
  it.effect(
    "assembles PUBLIC_SERVER_PRODUCT tools and measures counts, UTF-8 bytes, and mode visibility",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-budget-"));
          const harness = buildMockDeps(tmpDir);
          yield* Effect.addFinalizer(() => Effect.sync(harness.dispose));

          const projectDir = NodePath.join(tmpDir, "sample-project");
          NodeFS.mkdirSync(projectDir, { recursive: true });
          harness.cp.syncWorkspaceProjects([{ name: "sample-project", path: projectDir }]);
          const project = harness.cp.store.listProjects()[0]!;
          const bot = harness.cp.createBot({
            name: "Ops Assistant",
            instructions: "Help with daily operations.",
            autoOnboard: false,
          });
          const conv = harness.cp.store.inbox.createConversation({
            botId: bot.id,
            title: "Daily",
          });

          const assembled = yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const exposureOpt = yield* Effect.serviceOption(McpToolExposure.McpToolExposure);
            const exposure = Option.isSome(exposureOpt)
              ? exposureOpt.value
              : McpToolExposure.make(
                  () =>
                    server.tools.map(({ tool, annotations }) => ({
                      name: tool.name,
                      description: tool.description ?? "",
                      enabledWhen: Context.getOrUndefined(annotations, McpSchema.EnabledWhen),
                    })),
                  () => Effect.void,
                );
            return { server, exposure };
          }).pipe(
            Effect.provide(makeAssemblyLayer(harness.cp, tmpDir)),
            Effect.provideService(ServerProduct, PUBLIC_SERVER_PRODUCT),
            Effect.provideService(
              McpInvocationContext.McpInvocationContext,
              makeScope(`botvis:conv:${conv.id}`),
            ),
          );

          const registeredTools = assembled.server.tools.map(({ tool }) => tool);
          const allMeasured = measureAdvertisedTools(registeredTools);
          expect(allMeasured.count).toBeGreaterThan(150);
          expect(allMeasured.utf8Bytes).toBeGreaterThan(0);

          const coreTools = registeredTools.filter((tool) =>
            assembled.exposure.isListed(`botvis:conv:${conv.id}`, tool.name, "core"),
          );
          const deferredTools = registeredTools.filter((tool) =>
            assembled.exposure.isListed(`botvis:conv:${conv.id}`, tool.name, "deferred"),
          );
          const coreMeasured = measureAdvertisedTools(coreTools);
          const deferredMeasured = measureAdvertisedTools(deferredTools);

          expect(deferredMeasured.count).toBeGreaterThanOrEqual(4);
          expect(coreMeasured.count).toBeGreaterThan(deferredMeasured.count);
          expect(coreMeasured.utf8Bytes).toBeLessThan(allMeasured.utf8Bytes);

          // Confirm EnabledWhen filters properly inspect the request fiber scope.
          const outsideScope = makeScope(undefined);
          const visibleToOutside = yield* Effect.sync(() =>
            assembled.server.tools.filter(({ annotations }) => {
              const enabledWhen = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
              return (
                enabledWhen === undefined ||
                enabledWhen({
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "external", version: "1.0.0" },
                })
              );
            }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, outsideScope));
          expect(visibleToOutside.length).toBeLessThan(registeredTools.length);

          // Measure TurnContext size for Blank Project and Bot conversations.
          const projectTurn = yield* resolveBotvisTurnContext(harness.cp, {
            threadId: ThreadId.make("proj-thread-1"),
            projectId: ProjectId.make(project.id),
            messageId: MessageId.make("m1"),
            text: "What is this product positioning?",
            createdBy: "user",
          });
          const botTurn = yield* resolveBotvisTurnContext(harness.cp, {
            threadId: ThreadId.make(`botvis:conv:${conv.id}`),
            projectId: ProjectId.make(project.id),
            messageId: MessageId.make("m2"),
            text: "Hello",
            createdBy: "user",
          });
          expect(Buffer.byteLength(projectTurn.text, "utf8")).toBeGreaterThan(0);
          expect(Buffer.byteLength(botTurn.text, "utf8")).toBeGreaterThan(0);

          // Verify synthetic external catalog scales deterministically for P0-P4 comparisons.
          for (const connectorCount of [0, 10, 100, 1_000] as const) {
            expect(generateSyntheticExternalCatalog(connectorCount, 10)).toHaveLength(
              connectorCount * 10,
            );
          }

          // T01: Assert every registered built-in tool is explicitly classified.
          const unclassified = registeredTools
            .map((t) => t.name)
            .filter(
              (name) =>
                !McpToolExposure.GATEWAY_TOOL_NAMES.has(name) &&
                !McpToolExposure.isExplicitlyClassifiedBuiltInTool(name),
            );
          expect(unclassified).toEqual([]);

          // T02: Verify OpenCode 128-tool dynamic budget in initial core, saturated core, and deferred modes.
          const initialCoreBudget = computeDynamicAdapterBudget({
            adapterLimit: 128,
            hostAllowance: 24,
            knownExternalDirectCount: 0,
            fixedVisibleCount: coreMeasured.count,
            modeIncrementalCap: 19,
            directEntrypointCount: deferredMeasured.count,
          });
          expect(initialCoreBudget.compatible).toBe(true);
          expect(initialCoreBudget.fixedTotal).toBeLessThanOrEqual(128);

          // T02 & T05: Repeated searches emit list_changed only on actual change; exact gateway names load cleanly.
          let listChangedCount = 0;
          const localExposure = McpToolExposure.make(
            () =>
              registeredTools.map((tool) => ({
                name: tool.name,
                description: tool.description ?? "",
              })),
            () =>
              Effect.sync(() => {
                listChangedCount += 1;
              }),
          );
          const session = `botvis:conv:${conv.id}`;
          // Register a working-set restorer simulating restart recovery.
          yield* localExposure.registerExternalGateway({
            searchExternal: () => Effect.succeed({ items: [], hasMore: false }),
            describeTool: () => Effect.fail({ code: "TOOL_UNAVAILABLE", message: "none" }),
            callTool: () =>
              Effect.succeed(new McpSchema.CallToolResult({ isError: true, content: [] })),
            restoreThreadLoadedTools: ({ threadId }) =>
              threadId === session ? ["botvis_ssh_exec", "tool_call"] : [],
          });
          // Hydration restores previously used authorized tools in core/deferred mode.
          expect(localExposure.isListed(session, "botvis_ssh_exec", "core")).toBe(true);
          expect(localExposure.isListed(session, "tool_call", "deferred")).toBe(true);
          expect(localExposure.isListed(session, "tool_search", "deferred")).toBe(true);

          // First search loads preview_open and notifies; repeat search does not notify again.
          const firstSearch = yield* localExposure.searchUnified({
            threadId: "t-change-test",
            query: "preview_open",
          });
          expect(firstSearch.tools.some((t) => t.name === "preview_open")).toBe(true);
          const afterFirstNotify = listChangedCount;
          expect(afterFirstNotify).toBeGreaterThanOrEqual(1);
          yield* localExposure.searchUnified({
            threadId: "t-change-test",
            query: "preview_open",
          });
          expect(listChangedCount).toBe(afterFirstNotify);

          // T03: Chinese alias hits expected tool.
          const cjkSearch = yield* localExposure.searchUnified({
            threadId: "t-cjk-test",
            query: "浏览器",
          });
          expect(cjkSearch.tools.some((t) => t.name.startsWith("preview_"))).toBe(true);

          // Search every tool to verify LRU cap stays <= 128 in core and deferred modes.
          for (const tool of registeredTools) {
            if (McpToolExposure.GATEWAY_TOOL_NAMES.has(tool.name)) continue;
            yield* localExposure.search("t-saturate", tool.name);
          }
          const saturatedCoreCount = registeredTools.filter((tool) =>
            localExposure.isListed("t-saturate", tool.name, "core"),
          ).length;
          const saturatedDeferredCount = registeredTools.filter((tool) =>
            localExposure.isListed("t-saturate", tool.name, "deferred"),
          ).length;
          expect(saturatedCoreCount + 24).toBeLessThanOrEqual(128);
          expect(saturatedDeferredCount + 24).toBeLessThanOrEqual(128);
          expect(localExposure.isListed("t-saturate", "tool_search", "deferred")).toBe(true);
          expect(localExposure.isListed("t-saturate", "delegate_task", "core")).toBe(true);
        }),
      ),
  );
});
