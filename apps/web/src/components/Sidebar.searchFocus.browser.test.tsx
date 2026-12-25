import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import {
  getPendingSidebarProjectLocate,
  getSidebarViewMode,
  requestSidebarProjectLocate,
  resetSidebarViewModeForTest,
} from "../sidebarViewMode/sidebarViewMode";
import { useProjects, useQuietThreadShells, useSettledEnvironmentIds } from "../state/entities";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import { useUiStateStore } from "../uiStateStore";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function makeProject(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function makeThread(projectId: ProjectId, title: string, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title,
  });
}

describe("sidebar fixed-header search focus", () => {
  it("keeps the search input mounted and focused across typing and clearing in projects view", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    stack.defer(() => resetSidebarViewModeForTest());
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    resetSidebarViewModeForTest("projects");

    const projectA = makeProject("botvis");
    const projectB = makeProject("bulk-excel2pdf");
    const threads = [
      makeThread(projectA.id, "Botvis task", 1),
      makeThread(projectB.id, "Bulk export", 2),
    ];

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([projectA, projectB]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useSettledEnvironmentIds).mockReturnValue(new Set([projectB.environmentId]));
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projectA.environmentId,
        projectId: projectA.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const searchInput = screen.getByRole("combobox", { name: "Search threads" });
    await expect.element(searchInput).toBeVisible();
    const initialInputNode = searchInput.element();

    await userEvent.click(searchInput);
    expect(document.activeElement).toBe(initialInputNode);

    await userEvent.keyboard("b");
    expect(document.activeElement).toBe(initialInputNode);
    expect(searchInput.element()).toBe(initialInputNode);
    await expect.element(searchInput).toHaveValue("b");

    await userEvent.keyboard("ot");
    expect(document.activeElement).toBe(initialInputNode);
    await expect.element(searchInput).toHaveValue("bot");

    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}");
    expect(document.activeElement).toBe(initialInputNode);
    expect(searchInput.element()).toBe(initialInputNode);
    await expect.element(searchInput).toHaveValue("");
  });

  it("switches from bots view to projects view and locates the requested project folder", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    stack.defer(() => resetSidebarViewModeForTest());
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    resetSidebarViewModeForTest("bots");

    const projectA = makeProject("botvis");
    const projectB = makeProject("project-asset-hub");
    const threads = [
      makeThread(projectA.id, "Botvis task", 1),
      makeThread(projectB.id, "Asset hub redesign", 2),
    ];
    useUiStateStore
      .getState()
      .setProjectExpanded(
        [`${projectB.environmentId}:${projectB.id}`, projectB.workspaceRoot],
        false,
      );

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([projectA, projectB]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useSettledEnvironmentIds).mockReturnValue(new Set([projectB.environmentId]));
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projectA.environmentId,
        projectId: projectA.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    expect(getSidebarViewMode()).toBe("bots");
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-botvis-bots-only-sidebar]"))
      .toBeVisible();

    await act(async () => {
      requestSidebarProjectLocate({
        environmentId: projectB.environmentId,
        projectId: projectB.id,
      });
    });

    expect(getSidebarViewMode()).toBe("projects");
    const folderButton = screen.getByRole("button", { name: "project-asset-hub", exact: true });
    await expect.element(folderButton).toBeVisible();
    await expect.element(folderButton).toHaveAttribute("aria-expanded", "true");
    await vi.waitFor(() => {
      expect(getPendingSidebarProjectLocate()).toBeNull();
    });
  });

  it("starts a new thread instead of opening an existing thread when selecting a project search result", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    stack.defer(() => resetSidebarViewModeForTest());
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    resetSidebarViewModeForTest("projects");

    const projectA = makeProject("botvis");
    const projectB = makeProject("ai-pose-changer");
    const threads = [
      makeThread(projectA.id, "Botvis task", 1),
      makeThread(projectB.id, "Existing pose session", 2),
    ];
    const handleNewThread = vi.fn().mockResolvedValue(null);

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([projectA, projectB]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useSettledEnvironmentIds).mockReturnValue(new Set([projectB.environmentId]));
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projectA.environmentId,
        projectId: projectA.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread,
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-1" },
    );

    const searchInput = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.click(searchInput);
    await userEvent.keyboard("ai-pose");

    const projectOption = screen.getByRole("option", { name: /ai-pose-changer/ });
    await expect.element(projectOption).toBeVisible();
    await userEvent.click(projectOption);

    expect(handleNewThread).toHaveBeenCalledTimes(1);
    expect(handleNewThread).toHaveBeenCalledWith({
      environmentId: projectB.environmentId,
      projectId: projectB.id,
    });
    await expect.element(searchInput).toHaveValue("");
    expect(screen.router?.state.location.pathname).toBe("/local/thread-1");

    await userEvent.click(searchInput);
    await userEvent.keyboard("ai-pose{Enter}");

    expect(handleNewThread).toHaveBeenCalledTimes(2);
    expect(handleNewThread).toHaveBeenLastCalledWith({
      environmentId: projectB.environmentId,
      projectId: projectB.id,
    });
    await expect.element(searchInput).toHaveValue("");
    expect(screen.router?.state.location.pathname).toBe("/local/thread-1");
  });
});
