import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  DEFAULT_SESSION_TIME_RANGE,
  resolveSessionTimeRange,
  type SessionTimeRange,
} from "./projectSessions.logic";

export type { SessionTimeRange };
export { DEFAULT_SESSION_TIME_RANGE, resolveSessionTimeRange };

export function useSessionsTimeRange() {
  const rawState = useAtomValue(mobilePreferencesAtom, (preferencesResult) =>
    AsyncResult.isSuccess(preferencesResult)
      ? resolveSessionTimeRange(preferencesResult.value.sessionsTimeRange)
      : "loading",
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = rawState !== "loading";
  const timeRange: SessionTimeRange =
    rawState === "loading" ? DEFAULT_SESSION_TIME_RANGE : rawState;

  const setTimeRange = (nextRange: SessionTimeRange) => {
    void savePreferences({
      transform: () => ({ sessionsTimeRange: nextRange }),
    });
  };

  return { loaded, timeRange, setTimeRange } as const;
}
