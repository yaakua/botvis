import type { ComponentProps } from "react";
import { useGT } from "gt-react";

import { ProviderInstanceIcon, providerTextColor } from "../components/chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { productSurface } from "../product/productFlags";
import { cn } from "../lib/utils";
import { composerModelPickerParts } from "./composerFooterSurface";
import {
  COMPOSER_MODEL_PICKER_ACCOUNT_BADGE_CLASS,
  COMPOSER_MODEL_PICKER_TRIGGER_CLASS,
  COMPOSER_MODEL_PICKER_WITH_ACCOUNT_TRIGGER_CLASS,
} from "./composerLookStyles";

/**
 * Upstream's model picker for the composer. With the UpComputer footer its
 * trigger shows the provider icon, provider name, model name, and optional
 * account label in a clean inline layout; a multi-model selection keeps
 * upstream's label.
 */
export function ComposerFooterModelPicker(props: ComponentProps<typeof ProviderModelPicker>) {
  const gt = useGT();
  if (productSurface("composerFooter") !== "upcomputer") return <ProviderModelPicker {...props} />;
  const parts = props.selectedModels === undefined ? composerModelPickerParts(props, gt) : null;
  const activeEntry =
    parts !== null
      ? (props.instanceEntries.find((entry) => entry.instanceId === props.activeInstanceId) ?? null)
      : null;
  const hasAccountBadge = parts !== null && parts.accountLabel !== null;
  const triggerContent =
    parts !== null ? (
      <>
        {activeEntry ? (
          <span
            data-chat-provider-model-picker-icon="true"
            className="inline-flex shrink-0 items-center"
            aria-hidden="true"
          >
            <ProviderInstanceIcon
              driverKind={activeEntry.driverKind}
              displayName={activeEntry.displayName}
              accentColor={activeEntry.accentColor}
              acpRegistryAgentId={activeEntry.acpRegistryAgentId}
              acpRegistryIconUrl={activeEntry.acpRegistryIconUrl}
              className="size-4"
              iconClassName={cn(
                "size-4",
                providerTextColor(activeEntry.driverKind),
                props.activeProviderIconClassName,
              )}
              indicatorBackground={props.instanceIndicatorBackground ?? "var(--contrast-input)"}
            />
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 font-medium text-foreground",
            parts.modelLabel !== null
              ? "max-w-28 shrink-[4] truncate sm:max-w-36"
              : "shrink-0 truncate",
          )}
        >
          {parts.providerLabel}
        </span>
        {parts.modelLabel !== null ? (
          <span className="min-w-0 shrink truncate text-(--composer-muted)">
            {parts.modelLabel}
          </span>
        ) : null}
        {parts.accountLabel !== null ? (
          <span
            data-composer-account-badge="true"
            className={COMPOSER_MODEL_PICKER_ACCOUNT_BADGE_CLASS}
          >
            {parts.accountLabel}
          </span>
        ) : null}
      </>
    ) : undefined;
  return (
    <ProviderModelPicker
      {...props}
      {...(parts === null ? {} : { triggerLabel: parts.fullText })}
      {...(triggerContent === undefined ? {} : { triggerContent })}
      triggerClassName={cn(
        hasAccountBadge
          ? COMPOSER_MODEL_PICKER_WITH_ACCOUNT_TRIGGER_CLASS
          : COMPOSER_MODEL_PICKER_TRIGGER_CLASS,
        props.triggerClassName,
        "ms-0",
      )}
    />
  );
}
