import type { ComponentProps } from "react";
import { useGT } from "gt-react";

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
 * trigger reads "Provider · Model" in V1's text style, as V1's did; a
 * multi-model selection keeps upstream's label. Upstream's composer pulls the
 * picker to its row's edge (`-ms-2.5`); in our row a separator comes first,
 * so the margin goes and the separator keeps its gap.
 */
export function ComposerFooterModelPicker(props: ComponentProps<typeof ProviderModelPicker>) {
  const gt = useGT();
  if (productSurface("composerFooter") !== "upcomputer") return <ProviderModelPicker {...props} />;
  const parts = props.selectedModels === undefined ? composerModelPickerParts(props, gt) : null;
  const hasAccountBadge = parts !== null && parts.accountLabel !== null;
  const triggerContent = hasAccountBadge ? (
    <>
      <span className="shrink-0">{parts.providerLabel}</span>
      <span
        data-composer-account-badge="true"
        className={COMPOSER_MODEL_PICKER_ACCOUNT_BADGE_CLASS}
      >
        {parts.accountLabel}
      </span>
      {parts.modelLabel !== null ? (
        <span className="min-w-12 shrink truncate">· {parts.modelLabel}</span>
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
