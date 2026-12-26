import { useGT } from "gt-react-native";
import type { ConsumptionSpeedTier } from "@t3tools/client-runtime/model-vendor";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import type { ModelOption } from "../../lib/modelOptions";

const RATE_BADGE_CONTAINER_BY_TIER: Readonly<Record<ConsumptionSpeedTier, string>> = {
  free: "border-emerald-500/35 bg-adaptive-emerald-500-a12-a16",
  low: "border-emerald-500/30 bg-adaptive-emerald-500-a12-a16",
  normal: "border-border-subtle bg-subtle",
  high: "border-warning-border bg-warning",
  very_high: "border-danger-border bg-danger",
  custom: "border-border-subtle bg-subtle/80",
};

const RATE_BADGE_TEXT_BY_TIER: Readonly<Record<ConsumptionSpeedTier, string>> = {
  free: "text-adaptive-emerald-600-400",
  low: "text-adaptive-emerald-600-400",
  normal: "text-foreground-muted",
  high: "text-warning-foreground",
  very_high: "text-danger-foreground",
  custom: "text-foreground-muted",
};

export type ModelRowProps = {
  readonly option: ModelOption;
  readonly displayLabel?: string;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly isFavorite: boolean;
  readonly favoritesLoaded: boolean;
  readonly onToggleFavorite: () => void;
  readonly onToggleHidden?: () => void;
  readonly hiddenUpdatePending?: boolean;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly leadingIcon?: ReactNode;
  readonly rateBadge?: { readonly label: string; readonly tier: ConsumptionSpeedTier } | null;
  readonly metaLine?: ReactNode;
  readonly compact?: boolean;
};

export type ChoiceRowProps = {
  readonly label: string;
  readonly description?: string;
  readonly accessibilityLabel?: string;
  readonly labelLeading?: ReactNode;
  readonly labelTrailing?: ReactNode;
  readonly footer?: ReactNode;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly isLast: boolean;
  readonly compact?: boolean;
};

type RowSelectionProps = {
  readonly leadingSelection?: ReactNode;
  readonly trailingSelection?: ReactNode;
  readonly minimumHeight?: number;
};

export function ModelRowContent(
  props: ModelRowProps &
    RowSelectionProps & {
      readonly labelNumberOfLines: number;
      readonly selectedClassName?: string;
    },
) {
  const gt = useGT();
  const compact = props.compact === true;
  const labelText = props.displayLabel ?? props.option.label;
  return (
    <View
      style={
        compact
          ? { minHeight: 44 }
          : props.minimumHeight === undefined
            ? undefined
            : { minHeight: props.minimumHeight }
      }
      className={cn(
        compact
          ? "mx-1.5 my-0.5 flex-row items-center gap-1 rounded-xl pl-2.5 pr-1"
          : "mx-4 min-h-11 flex-row items-center gap-2 bg-grouped-card px-4",
        compact ? (props.selected ? "bg-subtle" : undefined) : props.selectedClassName,
        !compact && props.isFirst && "rounded-t-2xl",
        !compact && (props.isLast ? "rounded-b-2xl" : "border-b border-border-subtle"),
      )}
    >
      <Pressable
        accessibilityLabel={[labelText, props.option.subtitle].filter(Boolean).join(", ")}
        accessibilityRole="radio"
        accessibilityState={{
          checked: props.selected,
          disabled: props.option.isUnavailable === true || props.option.isHidden === true,
        }}
        className={cn(
          "min-h-11 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70",
          compact && "py-1.5",
        )}
        disabled={props.option.isUnavailable || props.option.isHidden}
        onPress={props.onPress}
      >
        {props.leadingSelection}
        {props.leadingIcon}
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-1.5">
            <Text
              className={cn(
                "min-w-0 shrink font-t3-medium text-foreground",
                compact ? "text-sm" : "text-base",
              )}
              numberOfLines={props.labelNumberOfLines}
            >
              {labelText}
            </Text>
            {props.option.badge === "new" ? (
              <View className="rounded border border-primary/35 bg-primary/15 px-1 py-px">
                <Text className="text-3xs font-t3-bold uppercase text-primary">
                  {gt("New", { $context: "badge on a newly added model" })}
                </Text>
              </View>
            ) : null}
            {props.option.isDefault ? (
              <View className="rounded-md bg-subtle-strong px-1.5 py-0.5">
                <Text className="text-3xs font-t3-bold text-foreground-muted">
                  {gt("Default", { $context: "badge on the default model" })}
                </Text>
              </View>
            ) : null}
            {props.option.isLegacy ? (
              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                <Text className="text-3xs font-t3-bold text-foreground-muted">
                  {gt("Legacy", { $context: "badge on an older model" })}
                </Text>
              </View>
            ) : null}
            {props.option.isHidden ? (
              <Text className="text-xs text-foreground-muted">
                {gt("Hidden", { $context: "model is hidden from the picker" })}
              </Text>
            ) : null}
            {props.option.isUnavailable ? (
              <Text className="text-xs text-foreground">
                {gt("Unavailable", { $context: "model cannot be used" })}
              </Text>
            ) : null}
          </View>
          {props.metaLine ? (
            <View className="mt-0.5">{props.metaLine}</View>
          ) : props.option.subtitle ? (
            <Text
              className={cn("text-foreground-muted", compact ? "text-2xs" : "text-xs")}
              numberOfLines={1}
            >
              {props.option.subtitle}
            </Text>
          ) : null}
        </View>
        {props.rateBadge ? (
          <View
            className={cn(
              "shrink-0 rounded border px-1.5 py-0.5",
              RATE_BADGE_CONTAINER_BY_TIER[props.rateBadge.tier],
            )}
          >
            <Text
              className={cn(
                "font-t3-medium tabular-nums",
                RATE_BADGE_TEXT_BY_TIER[props.rateBadge.tier],
              )}
              style={{ fontSize: 10, lineHeight: 12 }}
            >
              {props.rateBadge.label}
            </Text>
          </View>
        ) : null}
        {props.trailingSelection}
      </Pressable>
      {props.onToggleHidden ? (
        <Pressable
          accessibilityLabel={
            props.option.isHidden
              ? gt("Show model: {provider}, {model}", {
                  provider: props.option.providerLabel,
                  model: props.option.label,
                })
              : gt("Hide model: {provider}, {model}", {
                  provider: props.option.providerLabel,
                  model: props.option.label,
                })
          }
          accessibilityRole="button"
          accessibilityState={{ disabled: props.hiddenUpdatePending === true }}
          className={cn("items-center justify-center", compact ? "h-10 w-9" : "min-h-11 min-w-11")}
          disabled={props.hiddenUpdatePending}
          onPress={props.onToggleHidden}
        >
          <SymbolView
            name={props.option.isHidden ? "eye.slash" : "eye"}
            size={compact ? 16 : 18}
            tintColorClassName={props.option.isHidden ? "accent-icon-subtle" : "accent-icon"}
            type="monochrome"
          />
        </Pressable>
      ) : null}
      <Pressable
        accessibilityLabel={
          props.isFavorite
            ? gt("Remove from favorites: {provider}, {model}", {
                provider: props.option.providerLabel,
                model: props.option.label,
              })
            : gt("Add to favorites: {provider}, {model}", {
                provider: props.option.providerLabel,
                model: props.option.label,
              })
        }
        accessibilityRole="button"
        accessibilityState={{ disabled: !props.favoritesLoaded, selected: props.isFavorite }}
        className={cn("items-center justify-center", compact ? "h-10 w-9" : "min-h-11 min-w-11")}
        disabled={!props.favoritesLoaded}
        onPress={props.onToggleFavorite}
      >
        <SymbolView
          name={props.isFavorite ? "star.fill" : "star"}
          size={compact ? 15 : 18}
          tintColorClassName={props.isFavorite ? "accent-icon" : "accent-icon-subtle"}
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}

export function ChoiceRowContent(props: ChoiceRowProps & RowSelectionProps) {
  const compact = props.compact === true;
  return (
    <Pressable
      accessibilityLabel={
        props.accessibilityLabel ??
        (props.description ? `${props.label}. ${props.description}` : props.label)
      }
      accessibilityRole="radio"
      accessibilityState={{ checked: props.selected, disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={
        compact
          ? { minHeight: 44 }
          : props.minimumHeight === undefined
            ? undefined
            : { minHeight: props.minimumHeight }
      }
      className={cn(
        compact
          ? "flex-row items-center gap-2.5 bg-sheet-solid px-3 py-2 active:bg-subtle"
          : "min-h-14 flex-row items-center gap-3 bg-grouped-card px-4 py-3 active:bg-subtle",
        compact && props.selected && "bg-subtle/70",
        !props.isLast && "border-b border-border-subtle",
      )}
    >
      {props.leadingSelection}
      <View className={cn("min-w-0 flex-1 gap-0.5", props.disabled && "opacity-50")}>
        {props.labelLeading || props.labelTrailing ? (
          <View className="flex-row items-center gap-1.5">
            {props.labelLeading}
            <Text
              className={cn(
                "min-w-0 shrink font-t3-medium text-foreground",
                compact ? "text-sm" : "text-base",
              )}
              numberOfLines={1}
            >
              {props.label}
            </Text>
            {props.labelTrailing}
          </View>
        ) : (
          <Text
            className={cn("font-t3-medium text-foreground", compact ? "text-sm" : "text-base")}
            numberOfLines={1}
          >
            {props.label}
          </Text>
        )}
        {props.description ? (
          <Text
            className={cn(
              "text-foreground-muted",
              compact ? "text-2xs leading-4" : "text-sm leading-5",
            )}
            numberOfLines={compact ? 2 : undefined}
          >
            {props.description}
          </Text>
        ) : null}
        {props.footer}
      </View>
      {props.trailingSelection}
    </Pressable>
  );
}
