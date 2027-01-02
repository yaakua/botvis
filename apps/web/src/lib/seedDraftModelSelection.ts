import { withRememberedEffort } from "@t3tools/client-runtime/model-traits";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelectionWithAutoSwitch } from "@t3tools/shared/providerAccountSwitch";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  getDefaultProviderInstanceModel,
  isProviderInstanceIdRunnableForProject,
  resolveProjectDefaultProviderModelSelection,
} from "../providerInstances";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";

/** Gives a draft that moved project or machine the model a new thread there would start with. */
export function seedDraftModelSelection(draftId: DraftId, projectRef: ScopedProjectRef): void {
  const store = useComposerDraftStore.getState();
  if (hasExplicitComposerModelSelection(store.getComposerDraft(draftId))) return;
  const project = readProject(projectRef);
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  const providers = readEnvironmentProviders(projectRef.environmentId) ?? [];
  const allowActiveProvider = (instanceId: NonNullable<typeof store.stickyActiveProvider>) =>
    providers.length === 0 ||
    isProviderInstanceIdRunnableForProject(providers, settings, projectRef.projectId, instanceId);
  store.applyStickyState(draftId, { allowActiveProvider });
  const rawDefaultSelection = settings
    ? resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).settings
        .defaultModelSelection
    : (project?.defaultModelSelection ?? null);
  const defaultSelection =
    rawDefaultSelection && allowActiveProvider(rawDefaultSelection.instanceId)
      ? rawDefaultSelection
      : null;
  const draftStoreState = useComposerDraftStore.getState();
  const stickyActiveProvider = draftStoreState.stickyActiveProvider ?? null;
  const hasRunnableStickyProvider =
    stickyActiveProvider !== null && allowActiveProvider(stickyActiveProvider);
  const stickyModelSelection =
    hasRunnableStickyProvider && stickyActiveProvider !== null
      ? (draftStoreState.stickyModelSelectionByProvider?.[stickyActiveProvider] ??
        (() => {
          const model = getDefaultProviderInstanceModel(providers, stickyActiveProvider);
          return model ? { instanceId: stickyActiveProvider, model } : null;
        })())
      : null;
  const resolution = resolveNewThreadModelSelectionWithAutoSwitch({
    defaultSelection:
      defaultSelection ??
      stickyModelSelection ??
      (!settings
        ? null
        : resolveProjectDefaultProviderModelSelection(providers, settings, projectRef.projectId)),
    fallbackSelection: settings?.fallbackModelSelection ?? null,
    providers,
    ...(settings ? { settings } : {}),
    projectId: projectRef.projectId,
    now: Date.now(),
  });
  const selection = resolution.fallback ? resolution.selection : defaultSelection;
  if (selection)
    store.setModelSelection(
      draftId,
      withRememberedEffort(selection, draftStoreState.stickyOptionsByModelByProvider),
      { replaceOptions: true },
    );
}
