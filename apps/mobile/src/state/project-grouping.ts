import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom } from "./preferences";
import {
  DEFAULT_MOBILE_PROJECT_GROUPING_SETTINGS,
  resolveMobileProjectGroupingSettings,
} from "./project-grouping.logic";

export * from "./project-grouping.logic";

export function useMobileProjectGroupingSettings() {
  const projectGroupingMode = useAtomValue(mobilePreferencesAtom, (preferencesResult) =>
    AsyncResult.isSuccess(preferencesResult)
      ? preferencesResult.value.projectGroupingMode
      : undefined,
  );
  return projectGroupingMode !== undefined
    ? resolveMobileProjectGroupingSettings({ projectGroupingMode })
    : DEFAULT_MOBILE_PROJECT_GROUPING_SETTINGS;
}
