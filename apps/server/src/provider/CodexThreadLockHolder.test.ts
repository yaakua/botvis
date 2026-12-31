import { describe, expect, it } from "@effect/vitest";

import {
  formatCodexThreadInUseMessage,
  identifyCodexLockHolderApp,
  parseLsofPids,
} from "./CodexThreadLockHolder.ts";

describe("CodexThreadLockHolder", () => {
  it("identifies known external apps from process command lines", () => {
    expect(
      identifyCodexLockHolderApp(
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex app-server",
      ),
    ).toBe("ChatGPT");
    expect(
      identifyCodexLockHolderApp("/Applications/Cursor.app/Contents/MacOS/Cursor --type=renderer"),
    ).toBe("Cursor");
    expect(
      identifyCodexLockHolderApp("/Applications/Visual Studio Code.app/Contents/MacOS/Electron"),
    ).toBe("VS Code");
    expect(identifyCodexLockHolderApp("/opt/homebrew/bin/codex app-server")).toBeUndefined();
  });

  it("parses pid lines from lsof -F p output", () => {
    expect(parseLsofPids("p8360\nf40\np12345\n")).toEqual([8360, 12345]);
    expect(parseLsofPids("")).toEqual([]);
  });

  it("formats friendly messages with or without a detected app name", () => {
    expect(formatCodexThreadInUseMessage("ChatGPT")).toContain(
      "This conversation is currently open in ChatGPT.",
    );
    expect(formatCodexThreadInUseMessage("ChatGPT")).toContain(
      "take over and continue here in Botvis",
    );
    expect(formatCodexThreadInUseMessage(undefined)).toContain(
      "This conversation is currently open in another app",
    );
  });
});
