import type { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";
import { msg, useGT } from "gt-react";
import { AppWindowIcon, CheckIcon, CopyIcon, ExternalLinkIcon, GlobeIcon } from "lucide-react";
import { Children, memo, useRef, useState, type ReactElement, type ReactNode } from "react";

import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { sourceControlIcon } from "../../sourceControlPresentation";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

// Inline-level and selectable: triple-click selection stops at block-level and select-none boxes.
const MARKDOWN_LINK_FAVICON_CLASS_NAME = "inline-block size-[14px] [vertical-align:-0.125em]";

const failedFaviconHosts = new Set<string>();

function sourceControlHostIcon(host: string): ReactNode {
  const definition = sourceControlClients.findByPublicDomain(host);
  if (definition === undefined) return null;
  const Icon = sourceControlIcon(definition);
  return <Icon className={MARKDOWN_LINK_FAVICON_CLASS_NAME} />;
}

const MarkdownLinkFavicon = memo(function MarkdownLinkFavicon({ host }: { host: string }) {
  const [failedHost, setFailedHost] = useState<string | null>(null);
  const brandIcon = sourceControlHostIcon(host);
  const faviconUrl = brandIcon ? null : faviconUrlForOrigin(`https://${host}`);
  return (
    <span className="ms-[0.25em] me-[0.2em]" aria-hidden>
      {brandIcon ? (
        brandIcon
      ) : faviconUrl === null || failedHost === host || failedFaviconHosts.has(host) ? (
        <GlobeIcon className={MARKDOWN_LINK_FAVICON_CLASS_NAME} />
      ) : (
        <img
          src={faviconUrl}
          alt=""
          loading="lazy"
          draggable={false}
          className={cn(MARKDOWN_LINK_FAVICON_CLASS_NAME, "rounded-sm")}
          onError={() => {
            failedFaviconHosts.add(host);
            setFailedHost(host);
          }}
        />
      )}
    </span>
  );
});

function leadingExternalLinkTextLength(text: string): number {
  const protocol = /^(?:https?:\/\/)/i.exec(text)?.[0];
  if (protocol) return protocol.length;
  // A whole code point, so a surrogate pair is not split across elements.
  return Array.from(text.slice(0, 2))[0]?.length ?? 0;
}

// Keep short labels such as PR numbers intact in narrow table columns.
function breakableExternalLinkText(text: string): ReactNode[] {
  return Array.from(text.matchAll(/\s+|\S+/g), ({ 0: word, index: start }) =>
    word.length <= 16 ? (
      word
    ) : (
      <span key={start} className="[overflow-wrap:anywhere]">
        {word}
      </span>
    ),
  );
}

export function MarkdownExternalLinkContent({
  host,
  plainText,
  children,
}: {
  host: string;
  plainText: string | null;
  children: ReactNode;
}) {
  if (plainText) {
    const leadingLength = leadingExternalLinkTextLength(plainText);
    return (
      <>
        <span className="whitespace-nowrap">
          <MarkdownLinkFavicon host={host} />
          {plainText.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(plainText.slice(leadingLength))}
      </>
    );
  }

  const childNodes = Children.toArray(children);
  const firstChild = childNodes[0];

  if (typeof firstChild === "string" && firstChild.length > 0) {
    const leadingLength = leadingExternalLinkTextLength(firstChild);
    return (
      <>
        <span className="whitespace-nowrap">
          <MarkdownLinkFavicon host={host} />
          {firstChild.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(firstChild.slice(leadingLength))}
        {childNodes.slice(1)}
      </>
    );
  }

  return (
    <>
      <span className="[overflow-wrap:anywhere]">
        <MarkdownLinkFavicon host={host} />
        {firstChild}
      </span>
      {childNodes.slice(1)}
    </>
  );
}

const EXTERNAL_LINK_CLIPBOARD_TARGET = {
  target: "link",
  unavailableMessage: msg("Clipboard API is unavailable while copying link."),
  failureMessage: msg("Failed to copy link to the clipboard."),
} as const;

export function MarkdownExternalLinkPreviewCard({
  link,
  href,
  canOpenInPreview,
  onOpenInPreview,
  onOpenExternal,
}: {
  link: ReactElement;
  href: string;
  canOpenInPreview: boolean;
  onOpenInPreview: (href: string) => void;
  onOpenExternal: (href: string) => void;
}) {
  const gt = useGT();
  const previewActionsRef = useRef<PreviewCardPrimitive.Root.Actions | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: EXTERNAL_LINK_CLIPBOARD_TARGET,
  });

  const copyLabel = isCopied ? gt("Copied") : gt("Copy Link");
  const openInBrowserLabel = gt("Open in integrated browser");
  const openExternalLabel = gt("Open in system browser");

  return (
    <PreviewCard actionsRef={previewActionsRef}>
      <PreviewCardTrigger render={link} delay={250} closeDelay={150} />
      <PreviewCardPopup
        align="center"
        side="top"
        sideOffset={4}
        className="max-w-[min(24rem,calc(100vw-2rem))]"
      >
        <div data-thread-find-ignore="true" className="flex items-center gap-1.5 px-2 py-1 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground select-all">
            {href}
          </span>
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    aria-label={copyLabel}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      copyToClipboard(href);
                    }}
                  />
                }
              >
                {isCopied ? (
                  <CheckIcon className="size-3.5 text-success-foreground" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
              </TooltipTrigger>
              <TooltipPopup side="top">{copyLabel}</TooltipPopup>
            </Tooltip>
            {canOpenInPreview ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                      aria-label={openInBrowserLabel}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        previewActionsRef.current?.close();
                        onOpenInPreview(href);
                      }}
                    />
                  }
                >
                  <AppWindowIcon className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="top">{openInBrowserLabel}</TooltipPopup>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    aria-label={openExternalLabel}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      previewActionsRef.current?.close();
                      onOpenExternal(href);
                    }}
                  />
                }
              >
                <ExternalLinkIcon className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="top">{openExternalLabel}</TooltipPopup>
            </Tooltip>
          </div>
        </div>
      </PreviewCardPopup>
    </PreviewCard>
  );
}
