import { recordModelOptions, withRememberedEffort } from "@t3tools/client-runtime/model-traits";
import type { ModelSelection, ProviderOptionSelection } from "@t3tools/contracts";
import { appAtomRegistry } from "./atom-registry";
import { modelOptionMemoryAtom, schedulePersistComposerState } from "./use-composer-drafts";

export function rememberModelOptions(
  instanceId: string,
  model: string,
  options: ReadonlyArray<ProviderOptionSelection>,
): void {
  if (options.length === 0) {
    return;
  }
  const current = appAtomRegistry.get(modelOptionMemoryAtom);
  const next = recordModelOptions(current, instanceId, model, options);
  if (next !== current) {
    appAtomRegistry.set(modelOptionMemoryAtom, next);
    schedulePersistComposerState();
  }
}

export function withRememberedModelOptions(selection: ModelSelection): ModelSelection {
  const memory = appAtomRegistry.get(modelOptionMemoryAtom);
  const options = memory[selection.instanceId]?.[selection.model];
  return withRememberedEffort(options ? { ...selection, options } : selection, memory);
}
