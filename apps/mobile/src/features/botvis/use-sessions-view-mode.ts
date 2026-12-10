import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveSessionsViewMode, type SessionsViewMode } from "./projectSessions.logic";

export type { SessionsViewMode };
export { resolveSessionsViewMode };

export function useSessionsViewMode() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const viewMode: SessionsViewMode = loaded
    ? resolveSessionsViewMode(preferencesResult.value.sessionsViewMode)
    : "sessions";

  const setViewMode = (nextMode: SessionsViewMode) => {
    void savePreferences({
      transform: () => ({ sessionsViewMode: nextMode }),
    });
  };

  return { loaded, viewMode, setViewMode } as const;
}
