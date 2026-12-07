import { describe, expect, it } from "vite-plus/test";

import {
  BOT_CHAT_MAX_FILE_BYTES,
  BOT_CHAT_MAX_IMAGE_BYTES,
  classifyComposerFile,
  extractMessageAttachments,
  formatAttachmentSize,
} from "./botChatAttachments.logic.ts";

describe("botChatAttachments.logic", () => {
  it("classifies supported images (including extension fallback) and general files", () => {
    expect(classifyComposerFile({ name: "shot.png", type: "", size: 2048 })).toEqual({
      ok: true,
      kind: "image",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 2048,
    });
    expect(classifyComposerFile({ name: "spec.pdf", type: "application/pdf", size: 4096 })).toEqual(
      {
        ok: true,
        kind: "file",
        name: "spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4096,
      },
    );
    expect(classifyComposerFile({ name: "notes.md", type: "", size: 120 })).toEqual({
      ok: true,
      kind: "file",
      name: "notes.md",
      mimeType: "application/octet-stream",
      sizeBytes: 120,
    });
  });

  it("rejects empty files and files exceeding size limits", () => {
    expect(classifyComposerFile({ name: "empty.txt", type: "text/plain", size: 0 })).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(
      classifyComposerFile({
        name: "huge.png",
        type: "image/png",
        size: BOT_CHAT_MAX_IMAGE_BYTES + 1,
      }),
    ).toEqual({
      ok: false,
      reason: "too_large",
      maxBytes: BOT_CHAT_MAX_IMAGE_BYTES,
    });
    expect(
      classifyComposerFile({
        name: "huge.zip",
        type: "application/zip",
        size: BOT_CHAT_MAX_FILE_BYTES + 1,
      }),
    ).toEqual({
      ok: false,
      reason: "too_large",
      maxBytes: BOT_CHAT_MAX_FILE_BYTES,
    });
  });

  it("formats attachment sizes and extracts valid message attachments from metadata", () => {
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(1536)).toBe("1.5 KB");
    expect(formatAttachmentSize(2 * 1024 * 1024)).toBe("2.0 MB");

    const extracted = extractMessageAttachments({
      attachments: [
        { type: "image", id: "att-1", name: "a.png", mimeType: "image/png", sizeBytes: 100 },
        { type: "file", id: "att-2", name: "b.pdf", mimeType: "application/pdf", sizeBytes: 200 },
        { type: "invalid", id: "att-3" },
      ],
    });
    expect(extracted).toHaveLength(2);
    expect(extracted[0]?.name).toBe("a.png");
    expect(extracted[1]?.name).toBe("b.pdf");
  });
});
