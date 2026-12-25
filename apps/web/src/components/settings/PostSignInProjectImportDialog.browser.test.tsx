import "../../index.css";

import { ProjectId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PostSignInProjectImportDialog } from "./PostSignInProjectImportDialog";
import type { PostSignInImportCandidate } from "./postSignInProjectImport.logic";

const SAMPLE_CANDIDATES: ReadonlyArray<PostSignInImportCandidate> = [
  {
    isNewProject: true,
    importableThreadCount: 5,
    candidate: {
      path: "/Users/demo/workspace/botvis",
      title: "botvis",
      sources: ["codex", "claudeAgent"],
      threadCount: 5,
      unimportedRecentThreadCount: 5,
      lastActiveAt: "2026-12-25T10:00:00.000Z",
      alreadyImported: false,
      git: { remoteKey: "github.com/demo/botvis", repository: "demo/botvis" },
    },
  },
  {
    isNewProject: false,
    importableThreadCount: 2,
    candidate: {
      path: "/Users/demo/workspace/landing-site",
      title: "landing-site",
      projectId: ProjectId.make("proj-landing"),
      sources: ["claudeAgent"],
      threadCount: 6,
      unimportedRecentThreadCount: 2,
      lastActiveAt: "2026-12-24T18:00:00.000Z",
      alreadyImported: true,
      git: { remoteKey: "github.com/demo/landing-site", repository: "demo/landing-site" },
    },
  },
];

const LARGE_CANDIDATES: ReadonlyArray<PostSignInImportCandidate> = Array.from(
  { length: 24 },
  (_, index) => ({
    isNewProject: index % 4 !== 0,
    importableThreadCount: (index % 5) + 1,
    candidate: {
      path: `/Users/demo/workspace/project-${String(index + 1).padStart(2, "0")}`,
      title:
        index === 22 ? "special-search-target" : `project-${String(index + 1).padStart(2, "0")}`,
      ...(index % 4 === 0 ? { projectId: ProjectId.make(`proj-${index + 1}`) } : {}),
      sources:
        index % 3 === 0 ? ["codex", "claudeAgent"] : index % 2 === 0 ? ["codex"] : ["claudeAgent"],
      threadCount: (index % 5) + 1,
      unimportedRecentThreadCount: (index % 5) + 1,
      lastActiveAt: "2026-12-25T10:00:00.000Z",
      alreadyImported: index % 4 === 0,
      git: {
        remoteKey: `github.com/demo/project-${index + 1}`,
        repository: `demo/project-${index + 1}`,
      },
    },
  }),
);

function DialogHarness({
  candidates,
  initialSelected,
  onImport,
  onDismiss,
}: {
  readonly candidates: ReadonlyArray<PostSignInImportCandidate>;
  readonly initialSelected: ReadonlyArray<string>;
  readonly onImport: (paths: ReadonlyArray<string>) => void;
  readonly onDismiss: () => void;
}) {
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(
    () => new Set(initialSelected),
  );

  return (
    <PostSignInProjectImportDialog
      open
      candidates={candidates}
      selectedPaths={selectedPaths}
      isImporting={false}
      onTogglePath={(path, checked) => {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (checked) next.add(path);
          else next.delete(path);
          return next;
        });
      }}
      onSetPathsSelected={(paths, checked) => {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          for (const path of paths) {
            if (checked) next.add(path);
            else next.delete(path);
          }
          return next;
        });
      }}
      onImport={() => onImport([...selectedPaths])}
      onDismiss={onDismiss}
    />
  );
}

it("lets the user review, toggle, select all, and confirm importing discovered projects", async () => {
  await page.viewport(960, 720);
  const onImport = vi.fn();
  const onDismiss = vi.fn();

  await using _screen = await render(
    <DialogHarness
      candidates={SAMPLE_CANDIDATES}
      initialSelected={["/Users/demo/workspace/botvis"]}
      onImport={onImport}
      onDismiss={onDismiss}
    />,
    {
      router: false, // Standalone dialog without router links.
    },
  );

  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Import local projects and sessions?")).toBeVisible();
  await expect.element(dialog.getByText("botvis")).toBeVisible();
  await expect.element(dialog.getByText("landing-site")).toBeVisible();
  await expect.element(dialog.getByText("Existing project")).toBeVisible();

  await userEvent.click(dialog.getByRole("button", { name: "Select all" }));
  await expect.element(dialog.getByRole("button", { name: "Import 2 projects" })).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Import 2 projects" }));

  expect(onImport).toHaveBeenCalledWith([
    "/Users/demo/workspace/botvis",
    "/Users/demo/workspace/landing-site",
  ]);
});

it("paginates, searches across all items, and selects matching projects for large lists", async () => {
  await page.viewport(960, 720);
  const screenshotDir = import.meta.env.VITE_POST_SIGNIN_IMPORT_SCREENSHOT_DIR as
    | string
    | undefined;
  const onImport = vi.fn();
  const onDismiss = vi.fn();

  await using _screen = await render(
    <DialogHarness
      candidates={LARGE_CANDIDATES}
      initialSelected={[
        LARGE_CANDIDATES[1]!.candidate.path,
        LARGE_CANDIDATES[2]!.candidate.path,
        LARGE_CANDIDATES[3]!.candidate.path,
      ]}
      onImport={onImport}
      onDismiss={onDismiss}
    />,
    {
      router: false, // Standalone dialog without router links.
    },
  );

  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Showing 20 of 24")).toBeVisible();
  await expect.element(dialog.getByText("special-search-target")).not.toBeInTheDocument();

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/post-signin-project-import-large-dialog.png`,
    });
  }

  // Searching finds items beyond the first page immediately.
  await userEvent.fill(
    dialog.getByPlaceholder("Filter projects by name or path…"),
    "special-search",
  );
  await expect.element(dialog.getByText("special-search-target")).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Select matching" }));
  await userEvent.click(dialog.getByRole("button", { name: "Import 4 projects" }));

  expect(onImport).toHaveBeenCalledWith(
    expect.arrayContaining([LARGE_CANDIDATES[22]!.candidate.path]),
  );
});
