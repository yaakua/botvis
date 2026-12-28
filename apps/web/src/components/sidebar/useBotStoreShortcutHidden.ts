import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";

export function useBotStoreShortcutHidden() {
  return useLocalStorage("botvis.sidebar.botStoreHidden", false, Schema.Boolean);
}
