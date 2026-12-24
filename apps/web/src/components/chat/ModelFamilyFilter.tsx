import { Toolbar } from "@base-ui/react/toolbar";
import { useGT } from "gt-react";
import { ChevronDownIcon, ListIcon, ShapesIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { ModelVendorIcon } from "./ModelVendorIcon";
import type { ModelVendorKey } from "./modelVendor.logic";

export type ModelFamily = "all" | ModelVendorKey;

type FamilyFilterProps = {
  readonly compact: boolean;
  readonly counts: ReadonlyMap<ModelVendorKey, number>;
  readonly total: number;
  readonly value: ModelFamily;
  readonly onChange: (value: ModelFamily) => void;
  readonly onFocusProviders: () => void;
  readonly onFocusSearch: () => void;
};

export function ModelFamilyFilter(props: FamilyFilterProps) {
  const gt = useGT();
  const labels: Record<ModelFamily, string> = {
    all: gt("All"),
    openai: "GPT",
    anthropic: "Claude",
    google: "Gemini",
    deepseek: "DeepSeek",
    zhipu: gt("GLM"),
    moonshot: "Kimi",
    minimax: "MiniMax",
    qwen: "Qwen",
    tencent: gt("Hunyuan"),
    xai: "Grok",
    meta: "Llama",
    mistral: "Mistral",
    bytedance: gt("Doubao"),
    unknown: gt("Other"),
  };
  const families = (Object.keys(labels) as ModelFamily[]).filter(
    (key) => key === "all" || props.counts.has(key),
  );
  const count = (key: ModelFamily) => (key === "all" ? props.total : props.counts.get(key));
  const title = gt("Model family");

  if (props.compact) {
    return (
      <label className="relative flex shrink-0 items-center gap-1 rounded-md bg-foreground/5 px-2 py-1 text-xs font-medium focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
        {labels[props.value]}
        <span className="rounded bg-foreground/5 px-1 text-2xs text-muted-foreground tabular-nums">
          {count(props.value)}
        </span>
        <ChevronDownIcon className="size-3" aria-hidden />
        <select
          aria-label={title}
          data-model-family-select=""
          className="absolute top-1/2 left-0 size-full -translate-y-1/2 cursor-pointer opacity-0 pointer-coarse:min-h-11"
          value={props.value}
          onChange={(event) => props.onChange(event.target.value as ModelFamily)}
        >
          {families.map((key) => (
            <option key={key} value={key}>
              {labels[key]} ({count(key)})
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <Toolbar.Root
      data-model-families=""
      aria-label={title}
      orientation="vertical"
      className="flex w-36 shrink-0 flex-col gap-0.5 overflow-y-auto overscroll-contain border-l border-border/70 bg-muted/20 p-1.5"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          props.onFocusProviders();
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
        }
      }}
    >
      {families.map((key) => {
        const active = props.value === key;
        return (
          <Toolbar.Button
            key={key}
            type="button"
            aria-pressed={active}
            className={cn(
              "flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11",
              active
                ? "bg-primary/10 font-medium text-primary"
                : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
            )}
            onClick={() => {
              props.onChange(key);
              if (!window.matchMedia("(pointer: coarse)").matches) props.onFocusSearch();
            }}
          >
            {key === "all" ? (
              <ListIcon className="size-3.5 shrink-0" aria-hidden />
            ) : key === "unknown" ? (
              <ShapesIcon className="size-3.5 shrink-0" aria-hidden />
            ) : (
              <ModelVendorIcon vendor={key} className="size-3.5" />
            )}
            <span className="truncate">{labels[key]}</span>
            <span
              className={cn(
                "ml-auto min-w-4.5 rounded px-1 text-2xs tabular-nums",
                active ? "bg-primary/10" : "bg-foreground/5",
              )}
            >
              {count(key)}
            </span>
          </Toolbar.Button>
        );
      })}
    </Toolbar.Root>
  );
}
