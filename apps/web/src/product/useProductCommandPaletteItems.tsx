import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useLocale } from "gt-react";

import type {
  CommandPaletteActionItem,
  CommandPaletteGroup,
} from "~/components/CommandPalette.logic";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { WEB_PRODUCT } from "./productEntry";
import type {
  ExperimentalWebCommandPaletteContext,
  ExperimentalWebCommandPaletteItem,
} from "./WebFeature";

function collectFeaturePaletteItems(
  context: ExperimentalWebCommandPaletteContext,
): ExperimentalWebCommandPaletteItem[] {
  const items: ExperimentalWebCommandPaletteItem[] = [];
  for (const feature of WEB_PRODUCT.features) {
    if (feature.commandPaletteItems) {
      items.push(...feature.commandPaletteItems(context));
    }
  }
  return items;
}

function groupFeaturePaletteItems(
  items: ReadonlyArray<ExperimentalWebCommandPaletteItem>,
  navigate: ReturnType<typeof useNavigate>,
  options: { readonly rootOnly: boolean },
): CommandPaletteGroup[] {
  const groups = new Map<string, { label: string; items: CommandPaletteActionItem[] }>();
  for (const item of items) {
    if (options.rootOnly && !item.showInRoot) continue;
    let bucket = groups.get(item.groupId);
    if (!bucket) {
      bucket = { label: item.groupLabel, items: [] };
      groups.set(item.groupId, bucket);
    }
    bucket.items.push({
      kind: "action",
      value: item.id,
      title: item.title,
      ...(item.description !== undefined ? { description: item.description } : {}),
      ...(item.timestamp !== undefined ? { timestamp: item.timestamp } : {}),
      icon: item.icon ?? null,
      searchTerms: [...item.searchTerms],
      run: async () => {
        await item.run({ navigate });
      },
    });
  }
  return Array.from(groups.entries(), ([value, group]) => ({
    value,
    label: group.label,
    items: group.items,
  }));
}

export function useProductCommandPaletteItems(): {
  readonly rootGroups: ReadonlyArray<CommandPaletteGroup>;
  readonly searchGroups: ReadonlyArray<CommandPaletteGroup>;
} {
  const navigate = useNavigate();
  const locale = useLocale();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironmentId);
  const [items, setItems] = useState<ReadonlyArray<ExperimentalWebCommandPaletteItem>>(() =>
    collectFeaturePaletteItems({ locale, environmentHttpBaseUrl }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external feature stores while the command palette dialog is mounted
  useEffect(() => {
    const context: ExperimentalWebCommandPaletteContext = {
      locale,
      environmentHttpBaseUrl,
    };
    const refresh = () => setItems(collectFeaturePaletteItems(context));
    refresh();
    const unsubscribes: Array<() => void> = [];
    for (const feature of WEB_PRODUCT.features) {
      if (feature.subscribeCommandPaletteItems) {
        unsubscribes.push(feature.subscribeCommandPaletteItems(context, refresh));
      }
    }
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [environmentHttpBaseUrl, locale]);

  return {
    rootGroups: groupFeaturePaletteItems(items, navigate, { rootOnly: true }),
    searchGroups: groupFeaturePaletteItems(items, navigate, { rootOnly: false }),
  };
}
