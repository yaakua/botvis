/* oxlint-disable shadcn/no-raw-colors -- Official third-party model vendor brand marks use fixed brand colors independent of UI tokens. */
import { memo } from "react";

import { cn } from "~/lib/utils";
import { ClaudeAI, OpenAI } from "../Icons";
import { MODEL_VENDOR_LABELS, type ModelVendorKey } from "./modelVendor.logic";

export const ModelVendorIcon = memo(function ModelVendorIcon(props: {
  readonly vendor: ModelVendorKey;
  readonly fallbackLabel?: string | undefined;
  readonly className?: string | undefined;
}) {
  const { vendor, className } = props;

  if (vendor === "openai") {
    return <OpenAI className={cn("size-4 shrink-0 text-foreground", className)} aria-hidden />;
  }

  if (vendor === "anthropic") {
    return <ClaudeAI className={cn("size-4 shrink-0", className)} aria-hidden />;
  }

  if (vendor === "google") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <path
          d="M12 2.2c.5 4.8 4.4 8.7 9.8 9.8-5.4 1.1-9.3 5-9.8 9.8-.5-4.8-4.4-8.7-9.8-9.8 5.4-1.1 9.3-5 9.8-9.8Z"
          fill="#4285F4"
        />
      </svg>
    );
  }

  if (vendor === "deepseek") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <circle cx="12" cy="12" r="9.5" fill="#4D6BFE" fillOpacity="0.14" />
        <path
          d="M6.4 13.4c1.2-3.4 4.1-5.6 7.5-5.6 1.5 0 2.8.4 3.8 1.2-.8.3-1.5.8-2 1.5.9-.1 1.7.1 2.4.5-1.1 3.3-3.9 5.5-7.2 5.5-1.7 0-3.2-.6-4.5-1.6-.2-.2-.2-.4 0-.6.3-.3.6-.5 1-.7-.4-.1-.7-.1-1-.2Z"
          fill="#4D6BFE"
        />
        <circle cx="13.5" cy="11.2" r="0.9" fill="#FFFFFF" />
      </svg>
    );
  }

  if (vendor === "minimax") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#E84B5F" fillOpacity="0.14" />
        <path
          d="M6.2 15.5V9.3c0-.9 1.1-1.3 1.7-.7l3.3 3.6c.4.4 1.2.4 1.6 0l3.3-3.6c.6-.6 1.7-.2 1.7.7v6.2"
          stroke="#E84B5F"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (vendor === "zhipu") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#3B82F6" fillOpacity="0.14" />
        <path
          d="M7.5 8.5h9l-9 7h9"
          stroke="#2563EB"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (vendor === "qwen") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <path
          d="M12 2.8 19.8 7.3v9.4L12 21.2l-7.8-4.5V7.3L12 2.8Z"
          fill="#615CED"
          fillOpacity="0.16"
          stroke="#615CED"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="12" r="2.7" fill="#615CED" />
      </svg>
    );
  }

  if (vendor === "moonshot") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <path d="M15.8 4.4a8.2 8.2 0 1 0 3.8 13.7A7.1 7.1 0 0 1 15.8 4.4Z" fill="#0EA5E9" />
        <circle cx="17.2" cy="7.6" r="1.4" fill="#38BDF8" />
      </svg>
    );
  }

  if (vendor === "tencent") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <path d="M3 12a9 9 0 0 1 18 0c-1.5-4-6.5-4-9 0s-7.5 4-9 0Z" fill="#2885FF" />
        <path d="M21 12a9 9 0 0 1-18 0c1.5 4 6.5 4 9 0s7.5-4 9 0Z" fill="#00BBBD" />
      </svg>
    );
  }

  if (vendor === "xai") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        className={cn("size-4 shrink-0 text-foreground", className)}
        aria-hidden
      >
        <path d="M5.2 4.5h3.1l4.4 6.2 4.4-6.2H20l-5.8 8 5.9 7H17l-4.6-5.9-4.5 5.9H4.8l6-7.6-5.6-7.4Z" />
      </svg>
    );
  }

  if (vendor === "meta") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <path
          d="M6.7 15.6c-1.7 0-2.7-1.4-2.7-3.4 0-2.6 1.5-4.7 3.3-4.7 1.6 0 2.9 1.6 4.7 4.7 1.8 3.1 3.1 3.4 4.7 3.4 1.8 0 3.3-1.4 3.3-3.4 0-2.5-1.5-4.7-3.3-4.7-1.6 0-2.9 1.6-4.7 4.7-1.8 3.1-3.1 3.4-5.3 3.4Z"
          stroke="#0668E1"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (vendor === "mistral") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <rect x="4" y="6" width="3.5" height="3.5" fill="#F7931A" />
        <rect x="16.5" y="6" width="3.5" height="3.5" fill="#F7931A" />
        <rect x="4" y="10.2" width="16" height="3.5" fill="#FF7000" />
        <rect x="4" y="14.5" width="3.5" height="3.5" fill="#FA500F" />
        <rect x="10.25" y="14.5" width="3.5" height="3.5" fill="#FA500F" />
        <rect x="16.5" y="14.5" width="3.5" height="3.5" fill="#FA500F" />
      </svg>
    );
  }

  if (vendor === "bytedance") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden>
        <rect x="4.5" y="7.5" width="3.2" height="9" rx="1.6" fill="#325AB4" />
        <rect x="10.4" y="5" width="3.2" height="14" rx="1.6" fill="#00C4D4" />
        <rect x="16.3" y="9" width="3.2" height="7.5" rx="1.6" fill="#325AB4" />
      </svg>
    );
  }

  const initial = (props.fallbackLabel?.trim() || MODEL_VENDOR_LABELS.unknown)
    .slice(0, 1)
    .toUpperCase();
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded border border-border/70 bg-muted text-4xs font-semibold leading-none text-muted-foreground",
        className,
      )}
      aria-hidden
    >
      {initial}
    </span>
  );
});
