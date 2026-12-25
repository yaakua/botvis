import { PROVIDER_DISPLAY_NAMES, type ProviderInstanceId } from "@t3tools/contracts";
import type { CSSProperties } from "react";
import { msg, type useGT } from "gt-react";

import { resolveModelPickerSelectedModel } from "../components/chat/ModelPickerContent";
import { getTriggerDisplayModelName, type ModelEsque } from "../components/chat/providerIconUtils";
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../providerInstances";
import { productSurface } from "../product/productFlags";
import {
  COMPOSER_BODY_PADDING_CLASS,
  COMPOSER_BOTTOM_SPACE_CLASS,
  COMPOSER_BOTTOM_SPACE_WITH_ROW_CLASS,
  COMPOSER_CARD_CLASS,
  COMPOSER_EDITOR_CLASS,
  COMPOSER_PLACEHOLDER_CLASS,
  COMPOSER_SHELL_CLASS,
  V1_COMPOSER_EXTRA_WIDTH,
} from "./composerLookStyles";

/*
 * The `composerFooter` surface's decisions, read by the hooks in upstream's
 * `components/chat/ChatComposer.tsx`. With `upstream` each one returns
 * exactly what upstream's composer did.
 */

// Shown through `useMessages()`; without options msg() keeps the English text.
export const NEW_THREAD_COMPOSER_PLACEHOLDER = msg(
  "Ask anything, @tag files/folders, $use skills, or / for commands",
);
export const FOLLOW_UP_COMPOSER_PLACEHOLDER = msg("Ask for follow-up changes or attach images");

/** Whether the composer renders the UpComputer footer row. */
export function showsUpComputerComposerFooter(): boolean {
  return productSurface("composerFooter") === "upcomputer";
}

/**
 * Whether the phone composer shrinks to upstream's one-line "Ask anything..."
 * row while its editor is unfocused. V1's composer stays whole on a phone
 * too, so with its surface the first tap already lands in the editor.
 */
export function isComposerCollapsedOnMobile(input: {
  isMobileViewport: boolean;
  forceExpandedOnMobile: boolean;
  isComposerFocused: boolean;
  hasMultilinePrompt: boolean;
}): boolean {
  return (
    input.isMobileViewport &&
    productSurface("composerFooter") !== "upcomputer" &&
    !input.forceExpandedOnMobile &&
    !input.isComposerFocused &&
    !input.hasMultilinePrompt
  );
}

const COMPOSER_LOOK_CLASSES = {
  shell: COMPOSER_SHELL_CLASS,
  card: COMPOSER_CARD_CLASS,
  body: COMPOSER_BODY_PADDING_CLASS,
  editor: COMPOSER_EDITOR_CLASS,
  placeholder: COMPOSER_PLACEHOLDER_CLASS,
} as const;

/** V1's classes for one part of upstream's composer; nothing with `upstream`. */
export function composerLookClass(part: keyof typeof COMPOSER_LOOK_CLASSES): string | undefined {
  return productSurface("composerFooter") === "upcomputer"
    ? COMPOSER_LOOK_CLASSES[part]
    : undefined;
}

/**
 * The composer's width, V1's amount wider than the messages. Upstream sizes
 * the timeline and every composer piece from `--chat-content-max-width` (the
 * chat width setting). The overlay derives `--chat-composer-max-width` from
 * it, and the lane inside sets `--chat-content-max-width` to that, so
 * upstream's composer, the row under it and the fade all follow. Two
 * elements, because a custom property cannot refer to itself.
 */
export function composerWidthStyle(element: "overlay" | "lane"): CSSProperties | undefined {
  if (productSurface("composerFooter") !== "upcomputer") return undefined;
  const properties: Record<string, string> =
    element === "overlay"
      ? {
          "--chat-composer-max-width": `calc(var(--chat-content-max-width) + ${V1_COMPOSER_EXTRA_WIDTH})`,
        }
      : { "--chat-content-max-width": "var(--chat-composer-max-width)" };
  return properties as CSSProperties;
}

/** V1's space under the composer stack; null keeps upstream's. */
export function composerBottomSpaceClass(hasContextRow: boolean): string | null {
  if (productSurface("composerFooter") !== "upcomputer") return null;
  return hasContextRow ? COMPOSER_BOTTOM_SPACE_WITH_ROW_CLASS : COMPOSER_BOTTOM_SPACE_CLASS;
}

/** The prompt's idle placeholder; V1 asked for follow-ups in an existing thread. */
export function composerIdlePlaceholder(isExistingThread: boolean): string {
  return isExistingThread && productSurface("composerFooter") === "upcomputer"
    ? FOLLOW_UP_COMPOSER_PLACEHOLDER
    : NEW_THREAD_COMPOSER_PLACEHOLDER;
}

export interface ComposerModelPickerParts {
  readonly providerLabel: string;
  readonly accountLabel: string | null;
  readonly modelLabel: string | null;
  readonly fullText: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitComposerProviderAccount(
  entry: ProviderInstanceEntry,
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>,
): { providerLabel: string; accountLabel: string | null } {
  const rawName = entry.displayName.trim();
  const driverLabel =
    entry.driverKind !== "acpRegistry" && entry.driverKind !== "openaiCompatible"
      ? PROVIDER_DISPLAY_NAMES[entry.driverKind]
      : undefined;

  if (driverLabel) {
    const escapedDriver = escapeRegExp(driverLabel);
    const sepMatch = new RegExp(`^${escapedDriver}\\s*[-·:\\u2013\\u2014]\\s*(.+)$`, "i").exec(
      rawName,
    );
    if (sepMatch?.[1]?.trim()) {
      return { providerLabel: driverLabel, accountLabel: sepMatch[1].trim() };
    }

    const parenMatch = new RegExp(`^${escapedDriver}\\s*\\(([^)]+)\\)$`, "i").exec(rawName);
    if (parenMatch?.[1]?.trim()) {
      return {
        providerLabel: driverLabel,
        accountLabel: entry.snapshot.auth.email?.trim() || parenMatch[1].trim(),
      };
    }

    const qualifiedParenMatch = new RegExp(
      `^${escapedDriver}\\s+(.+?)\\s*\\(([^)]+)\\)$`,
      "i",
    ).exec(rawName);
    if (qualifiedParenMatch?.[1]?.trim() && qualifiedParenMatch[2]?.trim()) {
      return {
        providerLabel: driverLabel,
        accountLabel: `${qualifiedParenMatch[1].trim()} (${qualifiedParenMatch[2].trim()})`,
      };
    }

    const numberedMatch = new RegExp(`^${escapedDriver}\\s*(\\d+)$`, "i").exec(rawName);
    if (numberedMatch?.[1]) {
      return {
        providerLabel: driverLabel,
        accountLabel: entry.snapshot.auth.email?.trim() || `${driverLabel}${numberedMatch[1]}`,
      };
    }

    if (shouldShowInstanceBadge(entry, instanceEntries)) {
      const email = entry.snapshot.auth.email?.trim();
      if (rawName.toLowerCase() === driverLabel.toLowerCase()) {
        if (email) {
          return { providerLabel: driverLabel, accountLabel: email };
        }
      } else if (entry.relayProvider === undefined && entry.isCustomEndpoint !== true) {
        const stripped = rawName.replace(new RegExp(`^${escapedDriver}\\s+`, "i"), "").trim();
        return {
          providerLabel: driverLabel,
          accountLabel: stripped || rawName,
        };
      }
    }
  }

  return { providerLabel: rawName, accountLabel: null };
}

export function composerModelPickerParts(
  input: {
    activeInstanceId: ProviderInstanceId;
    model: string;
    instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
    modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  },
  gt: ReturnType<typeof useGT>,
): ComposerModelPickerParts | null {
  const entry = input.instanceEntries.find(
    (candidate) => candidate.instanceId === input.activeInstanceId,
  );
  if (!entry) return null;
  const { providerLabel, accountLabel } = splitComposerProviderAccount(
    entry,
    input.instanceEntries,
  );
  const options = input.modelOptionsByInstance.get(input.activeInstanceId) ?? [];
  // The same fallback upstream's trigger uses for its model name.
  const selected =
    resolveModelPickerSelectedModel({
      driverKind: entry.driverKind,
      model: input.model,
      options,
    }) ??
    (entry.driverKind === "opencode" || entry.driverKind === "antigravity"
      ? undefined
      : options[0]);
  // Before its first check a provider lists no models, so a saved model it
  // does not list yet is not known to be unavailable; its raw id is no label.
  if (entry.snapshot.statusPending === true && (!selected || selected.isUnavailable)) {
    return {
      providerLabel,
      accountLabel,
      modelLabel: null,
      fullText: entry.displayName,
    };
  }
  const selectedName = selected ? getTriggerDisplayModelName(selected, entry.driverKind) : null;
  const modelName =
    selectedName === null
      ? input.model || gt("Choose model")
      : selected?.isUnavailable
        ? gt("{model} (Unavailable)", { model: selectedName })
        : selectedName;
  return {
    providerLabel,
    accountLabel,
    modelLabel: modelName,
    fullText: `${entry.displayName} · ${modelName}`,
  };
}

/**
 * "Claude · Claude Opus 5.5": the provider and model in one label, as V1's
 * picker showed them. Null when the picker should keep upstream's trigger.
 */
export function composerModelPickerLabel(
  input: {
    activeInstanceId: ProviderInstanceId;
    model: string;
    instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
    modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  },
  gt: ReturnType<typeof useGT>,
): string | null {
  return composerModelPickerParts(input, gt)?.fullText ?? null;
}
