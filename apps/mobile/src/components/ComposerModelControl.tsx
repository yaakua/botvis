import type { ModelSelection, ProviderDriverKind } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import {
  buildTraitsTriggerDisplay,
  getPromptControlledTraits,
} from "@t3tools/client-runtime/model-traits";
import type { MobileComposerAccountDisplay } from "../features/threads/thread-settings-sheet-state";
import type { ModelOption } from "../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../lib/providerOptions";
import { SymbolView } from "./ui/AppSymbol";
import { AppText as Text } from "./ui/AppText";
import { ComposerInlineControl } from "./ComposerToolbar";
import { ProviderIcon, ProviderInstanceIcon, providerInstanceNameLabel } from "./ProviderIcon";

export function ComposerModelControl(props: {
  readonly modelOption: ModelOption | null;
  readonly selection: ModelSelection | null;
  readonly provider: ProviderDriverKind | undefined;
  readonly reportedSelection?: ModelSelection | null | undefined;
  readonly accountDisplay?: MobileComposerAccountDisplay | null | undefined;
  readonly prompt: string;
  readonly surfaceColor: string;
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly iconOnly?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const descriptors = resolveProviderOptionDescriptors({
    capabilities: props.modelOption?.capabilities,
    selections: props.selection?.options,
  });
  const promptTraits = getPromptControlledTraits(descriptors, props.prompt);
  const summary = props.provider
    ? buildTraitsTriggerDisplay(
        {
          descriptors,
          primarySelectDescriptorId: promptTraits.primarySelectDescriptor?.id ?? null,
          ultrathinkPromptControlled: promptTraits.ultrathinkPromptControlled,
          modelSelection: props.selection,
          reportedModelSelection: props.reportedSelection,
        },
        m,
      ).label
    : "";
  const badge = props.modelOption?.providerBadge;
  const label = props.modelOption?.label ?? props.selection?.model ?? gt("Choose model");
  const providerNameLabel = badge
    ? providerInstanceNameLabel({
        provider: props.modelOption?.providerDriver,
        iconUrl: props.modelOption?.providerIconUrl,
        displayName: badge.displayName,
        showBadge: badge.showBadge,
      })
    : null;
  const shortLabel = props.modelOption?.shortName ?? label;
  const accountDisplay = props.accountDisplay ?? null;
  const autoLabel = gt("Auto", { $context: "short label for automatic account switching" });
  const accountAccessibilityLabel = accountDisplay
    ? accountDisplay.mode === "auto"
      ? `${autoLabel} · ${accountDisplay.accountLabel}`
      : accountDisplay.accountLabel
    : null;
  const accountBadge = accountDisplay ? (
    <View className="max-w-[136px] shrink flex-row items-center gap-1 rounded bg-subtle px-1.5 py-0.5">
      {accountDisplay.mode === "auto" ? (
        <>
          <SymbolView
            name="arrow.clockwise"
            size={10}
            tintColorClassName="accent-foreground"
            type="monochrome"
          />
          <Text className="shrink-0 text-2xs font-t3-medium text-foreground" numberOfLines={1}>
            {autoLabel}
          </Text>
          <Text className="shrink-0 text-2xs text-foreground-muted" numberOfLines={1}>
            ·
          </Text>
        </>
      ) : null}
      <Text
        className="min-w-0 shrink text-2xs text-foreground-muted"
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {accountDisplay.accountLabel}
      </Text>
    </View>
  ) : null;
  const detailText = providerNameLabel
    ? `${shortLabel}${summary ? ` · ${summary}` : ""}`
    : summary || null;
  const suffixNode =
    accountBadge || detailText ? (
      <View className="min-w-0 shrink flex-row items-center gap-1.5">
        {accountBadge}
        {detailText ? (
          <Text
            className={
              props.size === "large"
                ? "shrink-0 text-sm text-foreground-muted"
                : "shrink-0 text-xs text-foreground-muted"
            }
            numberOfLines={1}
          >
            {detailText}
          </Text>
        ) : null}
      </View>
    ) : undefined;
  return (
    <ComposerInlineControl
      accessibilityLabel={[
        gt("Model and reasoning settings"),
        label,
        accountAccessibilityLabel ?? (badge?.showBadge ? badge.displayName : null),
        summary,
      ]
        .filter(Boolean)
        .join(", ")}
      size={props.size}
      disabled={props.disabled}
      emphasized
      renderIcon={(size) =>
        badge?.showBadge && !accountDisplay && !props.modelOption?.relayProvider ? (
          <ProviderInstanceIcon
            iconUrl={props.modelOption?.providerIconUrl}
            provider={props.modelOption?.providerDriver}
            relayProvider={props.modelOption?.relayProvider}
            displayName={badge.displayName}
            accentColor={badge.accentColor}
            showBadge
            surfaceColor={props.surfaceColor}
            size={size}
          />
        ) : (
          <ProviderIcon
            iconUrl={props.modelOption?.providerIconUrl}
            provider={props.modelOption?.providerDriver}
            relayProvider={props.modelOption?.relayProvider}
            size={size}
          />
        )
      }
      label={providerNameLabel ?? shortLabel}
      labelEllipsizeMode={providerNameLabel ? "middle" : undefined}
      iconOnly={props.iconOnly}
      suffixWidth={providerNameLabel && !accountBadge ? 96 : undefined}
      suffix={suffixNode}
      maxWidth="100%"
      onPress={props.onPress}
    />
  );
}
