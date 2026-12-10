import { describe, expect, it, vi } from "@effect/vitest";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "./workspaceFileDrop";

describe("splitTransferredFiles", () => {
  it("separates copied folders from files before attachment validation", () => {
    const folder = new File([], "photos.png");
    const emptyFile = new File([], "empty.txt");
    const image = new File(["image"], "photo.png", { type: "image/png" });

    expect(
      splitTransferredFiles({
        files: [folder, emptyFile, image],
        items: [
          {
            kind: "string",
            getAsFile: () => null,
            webkitGetAsEntry: () => null,
          },
          {
            kind: "file",
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
          {
            kind: "file",
            getAsFile: () => emptyFile,
            webkitGetAsEntry: () => ({ isDirectory: false }),
          },
          {
            kind: "file",
            getAsFile: () => image,
            webkitGetAsEntry: () => null,
          },
        ],
      }),
    ).toEqual({ files: [emptyFile, image], folders: [folder] });
  });

  it("ignores clipboard file items that cannot provide a file", () => {
    expect(
      splitTransferredFiles({
        files: [],
        items: [
          {
            kind: "file",
            getAsFile: () => null,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
        ],
      }),
    ).toEqual({ files: [], folders: [] });
  });
});

describe("makeWorkspaceFileDropHandlers", () => {
  it("marks drop targets for Wails file drop and dispatches files and folders", () => {
    const setDragActive = vi.fn();
    const addFiles = vi.fn();
    const addFolders = vi.fn();
    const handlers = makeWorkspaceFileDropHandlers({ setDragActive, addFiles, addFolders });

    expect(handlers["data-file-drop-target"]).toBe("true");

    const file = new File(["hello"], "note.txt", { type: "text/plain" });
    const folder = new File([], "docs");
    const preventDefault = vi.fn();
    handlers.onDrop({
      dataTransfer: {
        types: ["Files"],
        files: [file, folder],
        items: [
          {
            kind: "file",
            getAsFile: () => file,
            webkitGetAsEntry: () => ({ isDirectory: false }),
          },
          {
            kind: "file",
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
        ],
        dropEffect: "none",
      },
      relatedTarget: null,
      currentTarget: { contains: () => false },
      preventDefault,
    });

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(setDragActive).toHaveBeenCalledWith(false);
    expect(addFiles).toHaveBeenCalledWith([file]);
    expect(addFolders).toHaveBeenCalledWith([folder]);
  });
});
