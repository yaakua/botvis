import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ClientSettingsPatch, ClientSettingsSchema } from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);

describe("ClientSettings compact composer", () => {
  it("shows the full composer in bot chats by default and accepts opting into compact mode", () => {
    expect(decodeClientSettings({}).composerCompact).toBe(false);
    expect(decodeClientSettingsPatch({ composerCompact: true }).composerCompact).toBe(true);
  });

  it("defaults language to system so OS language auto-detection runs", () => {
    expect(decodeClientSettings({}).language).toBe("system");
    expect(decodeClientSettingsPatch({ language: "zh" }).language).toBe("zh");
  });
});
