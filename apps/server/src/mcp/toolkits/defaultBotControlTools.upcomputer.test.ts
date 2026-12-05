import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceEnvironmentVariableName,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationProjectShell,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../project/ProjectCloneTracker.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ProviderSignIn from "../../provider/ProviderSignIn.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SourceControlRepositoryService from "../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../McpToolAccess.testkit.ts";
import * as McpToolExposure from "../McpToolExposure.ts";
import { EnvironmentToolkit } from "./environment/tools.ts";
import { ProjectToolkit } from "./project/tools.ts";
import { ProviderToolkit } from "./provider/tools.ts";

const environmentId = EnvironmentId.make("env:default-bot-control");
const threadId = ThreadId.make("thread:botvis-control");

const threadScope = (
  overrides?: Partial<McpInvocationContext.McpThreadInvocationScope>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "session:botvis-control",
  thread: {
    threadId,
    providerSessionId: "session:botvis-control",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
  ...overrides,
});

const clientScope = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `client:${access}`,
  thread: undefined,
  client: { sessionId: `client:${access}`, label: "Test Client", access },
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "default-bot-control-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "default-bot-control-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const first = result.content[0];
  return result.isError === true && first?.type === "text" ? JSON.parse(first.text) : undefined;
};

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = threadScope(),
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) =>
      server
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
        ),
    ),
  );

const makeProvider = (
  overrides: Partial<ServerProvider> & {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
  },
): ServerProvider => ({
  displayName: overrides.displayName ?? "Claude Code",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-04T00:00:00.000Z",
  models: [
    {
      slug: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
      isCustom: false,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
  ...overrides,
});

describe("default bot software-control MCP tools", () => {
  it.effect("scans local directories and discovers external projects with alreadyAdded flags", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "botvis-mcp-projects-" });
      const fakeHome = path.join(tempRoot, "home");
      const workspaceDir = path.join(fakeHome, "workspace");
      const existingRepo = path.join(workspaceDir, "repo-alpha");
      const newPkg = path.join(workspaceDir, "pkg-beta");
      // External discovery ignores OS temp directories, so use non-temp paths in .claude.json.
      const externalExisting = "/opt/botvis-external-test/existing-project";
      const externalFresh = "/opt/botvis-external-test/external-app";

      yield* fs.makeDirectory(path.join(existingRepo, ".git"), { recursive: true });
      yield* fs.makeDirectory(newPkg, { recursive: true });
      yield* fs.writeFileString(
        path.join(newPkg, "package.json"),
        JSON.stringify({ name: "pkg-beta" }),
      );
      yield* fs.writeFileString(
        path.join(fakeHome, ".claude.json"),
        JSON.stringify({
          projects: {
            [externalExisting]: {},
            [externalFresh]: {},
          },
        }),
      );

      const existingProjectId = ProjectId.make("project:existing-alpha");
      const externalExistingProjectId = ProjectId.make("project:existing-external");
      const existingShells: ReadonlyArray<OrchestrationProjectShell> = [
        {
          id: existingProjectId,
          title: "Alpha",
          workspaceRoot: existingRepo,
          repositoryIdentity: null,
          faviconPath: null,
          defaultModelSelection: null,
          defaultThreadEnvMode: null,
          autoPull: false,
          projectIcon: null,
          scripts: [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
        {
          id: externalExistingProjectId,
          title: "Existing External",
          workspaceRoot: externalExisting,
          repositoryIdentity: null,
          faviconPath: null,
          defaultModelSelection: null,
          defaultThreadEnvMode: null,
          autoPull: false,
          projectIcon: null,
          scripts: [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
      ];

      const layer = McpHttpServer.layerProjectRegistration.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(NodeServices.layer),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
        Layer.provide(
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: workspaceDir,
          }),
        ),
        Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
        Layer.provide(Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({})),
        Layer.provide(
          Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
        ),
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        ),
        Layer.provide(
          Layer.mock(ProjectService.ProjectService)({
            listShells: () => Effect.succeed(existingShells),
          }),
        ),
        Layer.provide(ServerSettings.layerTest({ addProjectBaseDirectory: workspaceDir })),
        Layer.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-project-discovery-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        // Default rootPath uses configured addProjectBaseDirectory.
        const scanned = yield* callTool("t3_project_scan_directory", {});
        expect(scanned.isError).not.toBe(true);
        const scanContent = scanned.structuredContent as {
          readonly candidates: ReadonlyArray<{
            readonly suggestedTitle: string;
            readonly alreadyAdded: boolean;
            readonly existingProjectId?: string;
          }>;
        };
        const alpha = scanContent.candidates.find((c) => c.suggestedTitle === "repo-alpha");
        const beta = scanContent.candidates.find((c) => c.suggestedTitle === "pkg-beta");
        expect(alpha).toMatchObject({ alreadyAdded: true, existingProjectId });
        expect(beta).toMatchObject({ alreadyAdded: false });

        const missing = yield* callTool("t3_project_scan_directory", {
          rootPath: path.join(tempRoot, "does-not-exist"),
        });
        expect(declaredFailure(missing)).toMatchObject({ code: "invalid_request" });

        const external = yield* callTool("t3_project_discover_external", {
          sources: ["claudeCode"],
        });
        expect(external.isError).not.toBe(true);
        const externalContent = external.structuredContent as {
          readonly detectedSources: ReadonlyArray<string>;
          readonly projects: ReadonlyArray<{
            readonly suggestedTitle: string;
            readonly alreadyAdded: boolean;
            readonly existingProjectId?: string;
            readonly sources: ReadonlyArray<string>;
          }>;
        };
        expect(externalContent.detectedSources).toEqual(["claudeCode"]);
        expect(
          externalContent.projects.find((p) => p.suggestedTitle === "existing-project"),
        ).toMatchObject({
          alreadyAdded: true,
          existingProjectId: externalExistingProjectId,
          sources: ["claudeCode"],
        });
        expect(
          externalContent.projects.find((p) => p.suggestedTitle === "external-app"),
        ).toMatchObject({ alreadyAdded: false, sources: ["claudeCode"] });
      }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.HomeDirectory, fakeHome));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "lists providers without leaking secrets, discovers local CLI accounts, and enforces permissions on configure",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "botvis-mcp-providers-" });
        const fakeHome = path.join(tempRoot, "home");

        const codexWorkDir = path.join(fakeHome, ".codex-work");
        yield* fs.makeDirectory(codexWorkDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(codexWorkDir, "auth.json"),
          JSON.stringify({ OPENAI_API_KEY: "sk-live-super-secret-codex-key-9876543210" }),
        );

        const claudeId = ProviderInstanceId.make("claudeAgent");
        const antigravityId = ProviderInstanceId.make("antigravity");
        const grokId = ProviderInstanceId.make("grok");
        const providerSnapshots: ReadonlyArray<ServerProvider> = [
          makeProvider({
            instanceId: claudeId,
            driver: ProviderDriverKind.make("claudeAgent"),
            displayName: "Claude Code",
            status: "ready",
            auth: { status: "authenticated" },
          }),
          makeProvider({
            instanceId: antigravityId,
            driver: ProviderDriverKind.make("antigravity"),
            displayName: "Antigravity",
            enabled: false,
            installed: true,
            status: "disabled",
            auth: { status: "unauthenticated" },
            message: "Sign in to use Antigravity.",
            models: [],
          }),
        ];

        const baseSettingsLayer = ServerSettings.layerTest({
          defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
          providerInstances: {
            [antigravityId]: {
              driver: ProviderDriverKind.make("antigravity"),
              displayName: "Antigravity",
              enabled: false,
              config: {
                enabled: false,
                apiKey: "antigravity-raw-secret-token-xyz",
              },
            },
            [grokId]: {
              driver: ProviderDriverKind.make("grok"),
              displayName: "Grok",
              enabled: true,
              environment: [
                {
                  name: ProviderInstanceEnvironmentVariableName.make("XAI_API_KEY"),
                  value: "xai-raw-secret-token-abc",
                  sensitive: true,
                },
              ],
            },
          },
          providerModelPreferences: {
            [claudeId]: { hiddenModels: ["claude-legacy"], modelOrder: ["claude-sonnet-4-6"] },
          },
        });

        let callerMode: "full-access" | "approval-required" = "full-access";
        const providerLayer = McpHttpServer.layerProviderToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(baseSettingsLayer),
          Layer.provide(NodeServices.layer),
          Layer.provide(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.succeed(
                  McpToolAccessTestkit.liveThreadShell(id, { runtimeMode: callerMode }),
                ),
            }),
          ),
          Layer.provide(Layer.mock(ProviderSignIn.ProviderSignIn)({})),
          Layer.provide(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed(providerSnapshots),
              refreshInstance: () => Effect.succeed(providerSnapshots),
            }),
          ),
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-provider-tools-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          // 1. t3_provider_list returns summaries and leaks zero secrets.
          const listed = yield* callTool("t3_provider_list", {});
          expect(listed.isError).not.toBe(true);
          const listedJson = JSON.stringify(listed.structuredContent);
          expect(listedJson).not.toContain("antigravity-raw-secret-token-xyz");
          expect(listedJson).not.toContain("xai-raw-secret-token-abc");
          expect(listed.structuredContent).toMatchObject({
            defaultModelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-4-6" },
            providers: expect.arrayContaining([
              expect.objectContaining({
                instanceId: "claudeAgent",
                driver: "claudeAgent",
                status: "ready",
                authStatus: "authenticated",
                disabledModels: ["claude-legacy"],
                models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }],
              }),
              expect.objectContaining({
                instanceId: "antigravity",
                enabled: false,
                status: "disabled",
                statusMessage: "Sign in to use Antigravity.",
              }),
              expect.objectContaining({
                instanceId: "grok",
                driver: "grok",
                enabled: true,
              }),
            ]),
          });

          // 2. t3_provider_discover_local_accounts finds ~/.codex-work with masked credential only.
          const discovered = yield* callTool("t3_provider_discover_local_accounts", {
            driver: "codex",
          });
          expect(discovered.isError).not.toBe(true);
          const discoveredJson = JSON.stringify(discovered.structuredContent);
          expect(discoveredJson).not.toContain("sk-live-super-secret-codex-key-9876543210");
          const accounts = (
            discovered.structuredContent as {
              readonly accounts: ReadonlyArray<{
                readonly driver: string;
                readonly displayPath: string;
                readonly alreadyConfigured: boolean;
                readonly maskedCredential?: string;
                readonly suggestedInstanceId: string;
              }>;
            }
          ).accounts;
          expect(accounts).toEqual([
            expect.objectContaining({
              driver: "codex",
              displayPath: "~/.codex-work",
              alreadyConfigured: false,
              maskedCredential: "sk-liv••••3210",
            }),
          ]);

          // 3. Permission guards on t3_provider_configure.
          callerMode = "approval-required";
          const restrictedThread = yield* callTool("t3_provider_configure", {
            instanceId: "antigravity",
            enabled: true,
          });
          expect(declaredFailure(restrictedThread)).toMatchObject({
            code: "capability_denied",
          });
          const readOnlyClient = yield* callTool(
            "t3_provider_configure",
            { instanceId: "antigravity", enabled: true },
            clientScope("read-only"),
          );
          expect(declaredFailure(readOnlyClient)).toMatchObject({ code: "capability_denied" });
          callerMode = "full-access";

          // 4. Validation errors.
          const missingDriver = yield* callTool("t3_provider_configure", {
            instanceId: "brand_new_provider",
            enabled: true,
          });
          expect(declaredFailure(missingDriver)).toMatchObject({ code: "invalid_request" });

          const driverMismatch = yield* callTool("t3_provider_configure", {
            instanceId: "antigravity",
            driver: "codex",
          });
          expect(declaredFailure(driverMismatch)).toMatchObject({ code: "invalid_request" });

          const disabledDefault = yield* callTool("t3_provider_configure", {
            instanceId: "claudeAgent",
            enabled: false,
            setDefaultModel: "claude-sonnet-4-6",
          });
          expect(declaredFailure(disabledDefault)).toMatchObject({ code: "invalid_request" });

          // 5. Re-enable existing instance while preserving its stored secret in config.
          const enabledAgy = yield* callTool("t3_provider_configure", {
            instanceId: "antigravity",
            enabled: true,
            displayName: "Antigravity Team",
            customModels: ["gemini-2.5-pro"],
            disabledModels: ["gemini-old"],
          });
          expect(enabledAgy.isError).not.toBe(true);
          expect(JSON.stringify(enabledAgy.structuredContent)).not.toContain(
            "antigravity-raw-secret-token-xyz",
          );
          expect(enabledAgy.structuredContent).toMatchObject({
            provider: {
              instanceId: "antigravity",
              driver: "antigravity",
              displayName: "Antigravity Team",
              enabled: true,
              customModels: ["gemini-2.5-pro"],
              disabledModels: ["gemini-old"],
            },
          });

          // 6. Create a new Codex instance from the discovered account & set it as global default.
          const created = yield* callTool("t3_provider_configure", {
            instanceId: accounts[0]!.suggestedInstanceId,
            driver: "codex",
            displayName: "Work Codex",
            homePath: "~/.codex-work",
            binaryPath: "/usr/local/bin/codex",
            setDefaultModel: "gpt-5.3-codex",
          });
          expect(created.isError).not.toBe(true);
          expect(created.structuredContent).toMatchObject({
            provider: {
              instanceId: accounts[0]!.suggestedInstanceId,
              driver: "codex",
              displayName: "Work Codex",
              enabled: true,
            },
            defaultModelSelection: {
              instanceId: accounts[0]!.suggestedInstanceId,
              model: "gpt-5.3-codex",
            },
          });

          // Verify stored settings preserved antigravity's apiKey and wrote new codex config.
          const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
          expect(settings.providerInstances[antigravityId]?.config).toMatchObject({
            apiKey: "antigravity-raw-secret-token-xyz",
            customModels: ["gemini-2.5-pro"],
          });
          const workId = ProviderInstanceId.make(accounts[0]!.suggestedInstanceId);
          expect(settings.providerInstances[workId]).toMatchObject({
            driver: "codex",
            displayName: "Work Codex",
            enabled: true,
            config: {
              setupMode: "existing",
              homePath: "~/.codex-work",
              binaryPath: "/usr/local/bin/codex",
            },
          });
        }).pipe(
          Effect.provide(providerLayer),
          Effect.provideService(HostProcess.HomeDirectory, fakeHome),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "reads and updates expanded software preferences including defaultModelSelection without exposing secrets",
    () =>
      Effect.gen(function* () {
        const claudeId = ProviderInstanceId.make("claudeAgent");
        const codexId = ProviderInstanceId.make("codex");
        const envLayer = McpHttpServer.layerEnvironmentToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getDescriptor: Effect.succeed({
                environmentId,
                label: "Local Mac",
                platform: { os: "darwin", arch: "arm64" },
                serverVersion: "1.0.0",
                capabilities: { repositoryIdentity: true },
              }),
            }),
          ),
          Layer.provide(
            ServerSettings.layerTest({
              ...DEFAULT_SERVER_SETTINGS,
              cloudSpeechCredentials: {
                openai: "sk-openai-speech-secret",
                xai: "",
                openrouter: "",
              },
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const initial = yield* callTool("t3_environment_read", {});
          expect(initial.isError).not.toBe(true);
          expect(JSON.stringify(initial.structuredContent)).not.toContain(
            "sk-openai-speech-secret",
          );
          expect(initial.structuredContent).toMatchObject({
            environmentId,
            label: "Local Mac",
            preferences: {
              defaultModelSelection: null,
              defaultRuntimeMode: DEFAULT_SERVER_SETTINGS.defaultRuntimeMode,
              responseStreamingMode: DEFAULT_SERVER_SETTINGS.responseStreamingMode,
              idleCompaction: "onReturn",
            },
          });

          const updated = yield* callTool("t3_environment_preferences_update", {
            defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
            fallbackModelSelection: { instanceId: codexId, model: "gpt-5.3-codex" },
            textGenerationModelSelection: { instanceId: claudeId, model: "claude-haiku-4-5" },
            defaultRuntimeMode: "auto",
            addProjectBaseDirectory: "~/code",
            ghqCloneLayout: true,
            responseStreamingMode: "turn",
            idleCompaction: "beforeCacheExpires",
            branchNamingMode: "semantic",
            pullRequestMergeMethod: "squash",
            sidebarAutoSettleAfterDays: 14,
            wakeChatOnTaskCompletion: false,
          });
          expect(updated.isError).not.toBe(true);
          expect(JSON.stringify(updated.structuredContent)).not.toContain(
            "sk-openai-speech-secret",
          );
          expect(updated.structuredContent).toMatchObject({
            defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
            fallbackModelSelection: { instanceId: codexId, model: "gpt-5.3-codex" },
            textGenerationModelSelection: { instanceId: claudeId, model: "claude-haiku-4-5" },
            defaultRuntimeMode: "auto",
            addProjectBaseDirectory: "~/code",
            ghqCloneLayout: true,
            responseStreamingMode: "turn",
            idleCompaction: "beforeCacheExpires",
            branchNamingMode: "semantic",
            pullRequestMergeMethod: "squash",
            sidebarAutoSettleAfterDays: 14,
            wakeChatOnTaskCompletion: false,
          });

          const reread = yield* callTool("t3_environment_read", {});
          expect(reread.structuredContent).toMatchObject({
            preferences: {
              defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
              textGenerationModelSelection: { instanceId: claudeId, model: "claude-haiku-4-5" },
              addProjectBaseDirectory: "~/code",
              idleCompaction: "beforeCacheExpires",
            },
          });
        }).pipe(Effect.provide(envLayer));
      }),
  );

  it.effect("exposes the new control tools through tool_search in core and deferred modes", () =>
    Effect.gen(function* () {
      const allTools = [
        ...Object.values(ProjectToolkit.tools),
        ...Object.values(ProviderToolkit.tools),
        ...Object.values(EnvironmentToolkit.tools),
      ].map((tool) => ({ name: tool.name, description: tool.description ?? "" }));
      const exposure = McpToolExposure.make(
        () => allTools,
        () => Effect.void,
      );
      const session = "botvis-exposure-test";

      // New tools stay behind tool_search in core mode so the 128-tool OpenCode budget holds.
      for (const name of [
        "t3_project_scan_directory",
        "t3_project_discover_external",
        "t3_provider_list",
        "t3_provider_discover_local_accounts",
        "t3_provider_configure",
      ]) {
        expect(exposure.isListed(session, name, "core")).toBe(false);
        const found = yield* exposure.search(session, name);
        expect(found.map((tool) => tool.name)).toContain(name);
        expect(exposure.isListed(session, name, "core")).toBe(true);
        expect(exposure.isListed(session, name, "deferred")).toBe(true);
      }
    }),
  );
});
