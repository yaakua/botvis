import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveSessionsViewMode, type SessionsViewMode } from "./projectSessions.logic";

export type { SessionsViewMode };
export { resolveSessionsViewMode };

export function useSessionsViewMode() {
  const rawState = useAtomValue(mobilePreferencesAtom, (preferencesResult) =>
    AsyncResult.isSuccess(preferencesResult)
      ? resolveSessionsViewMode(preferencesResult.value.sessionsViewMode)
      : "loading",
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = rawState !== "loading";
  const viewMode: SessionsViewMode = rawState === "loading" ? "sessions" : rawState;

  const setViewMode = (nextMode: SessionsViewMode) => {
    void savePreferences({
      transform: () => ({ sessionsViewMode: nextMode }),
    });
  };

  return { loaded, viewMode, setViewMode } as const;
}
