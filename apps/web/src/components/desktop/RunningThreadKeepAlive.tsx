import { RegistryContext, useAtomMount, useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { updateThreadMemoryBudget } from "@t3tools/client-runtime/state/threads";
import { useContext, useEffect } from "react";

import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { serverEnvironment } from "../../state/server";
import { runningThreadKeepAliveAtom } from "../../state/threads";

export function RunningThreadKeepAlive() {
  useAtomMount(runningThreadKeepAliveAtom);
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const registry = useContext(RegistryContext);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll local memory only while the desktop is mounted and cancel the timer and RPC when the host changes.
  useEffect(() => {
    if (!environmentId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sample = async () => {
      try {
        const result = await executeAtomQuery(
          registry,
          serverEnvironment.hostResources({ environmentId, input: {} }),
          { refresh: true, reportFailure: false, signal: controller.signal },
        );
        if (!controller.signal.aborted && result._tag === "Success")
          document.documentElement.dataset.memoryPressure = updateThreadMemoryBudget(result.value);
      } catch {
        // Keep the last known budget during disconnects or a server restart.
      }
      if (!controller.signal.aborted) timer = setTimeout(sample, 30_000);
    };
    void sample();
    return () => {
      controller.abort();
      clearTimeout(timer);
      delete document.documentElement.dataset.memoryPressure;
      updateThreadMemoryBudget(null);
    };
  }, [environmentId, registry]);
  return null;
}
