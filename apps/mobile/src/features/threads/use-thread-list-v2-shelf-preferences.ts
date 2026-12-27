import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListV2ShelfPreferences() {
  // Pack shelf flags into a single primitive bitmask so unrelated preference writes never re-render the list.
  const flags = useAtomValue(mobilePreferencesAtom, (preferencesResult) => {
    if (!AsyncResult.isSuccess(preferencesResult)) return 0;
    const prefs = preferencesResult.value;
    return (
      1 |
      (prefs.threadListSnoozedShelfExpanded === true ? 2 : 0) |
      (prefs.threadListSettledShelfExpanded === true ? 4 : 0) |
      (prefs.workingShelfEnabled === true ? 8 : 0) |
      (prefs.threadListWorkingShelfExpanded === true ? 16 : 0)
    );
  });
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = (flags & 1) !== 0;
  const snoozedShelfExpanded = (flags & 2) !== 0;
  const settledShelfExpanded = (flags & 4) !== 0;
  const workingShelfEnabled = (flags & 8) !== 0;
  const workingShelfExpanded = (flags & 16) !== 0;

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };

  return {
    loaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
  } as const;
}
