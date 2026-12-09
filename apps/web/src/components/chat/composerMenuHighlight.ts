export function resolveComposerMenuActiveItemId(input: {
  items: ReadonlyArray<{ id: string; disabled?: boolean | undefined }>;
  highlightedItemId: string | null;
  currentSearchKey: string | null;
  highlightedSearchKey: string | null;
}): string | null {
  const selectableItems = input.items.filter((item) => !item.disabled);
  if (selectableItems.length === 0) {
    return null;
  }

  if (
    input.currentSearchKey === input.highlightedSearchKey &&
    input.highlightedItemId &&
    selectableItems.some((item) => item.id === input.highlightedItemId)
  ) {
    return input.highlightedItemId;
  }

  return selectableItems[0]?.id ?? null;
}
