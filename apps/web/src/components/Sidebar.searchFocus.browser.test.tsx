import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { resetSidebarViewModeForTest } from "../sidebarViewMode/sidebarViewMode";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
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
});
