import { msg, T, useGT, useMessages } from "gt-react";

import { APP_VERSION } from "../../branding";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useHasRemoteHosts, useIsRemoteHostActive } from "../../state/activeHost";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import {
  normalizeVersionString,
  resolveLocalClientLabel,
} from "../sidebar/sidebarVersionBadge.logic";
import { InlineButton } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function AboutVersionTitle() {
  const gt = useGT();
  const resolveMessage = useMessages();
  const updateState = useDesktopUpdateState();
  const isRemoteHostActive = useIsRemoteHostActive();
  const hasRemoteHosts = useHasRemoteHosts();
  const showClientScope = isRemoteHostActive || hasRemoteHosts;
  const localClientLabel = showClientScope
    ? resolveLocalClientLabel(
        {
          hasDesktopBridge: typeof window !== "undefined" && Boolean(window.desktopBridge),
          platform: typeof navigator === "undefined" ? undefined : navigator.platform,
          userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
        },
        resolveMessage,
      )
    : null;
  const displayVersion = updateState?.webOtaVersion?.trim()
    ? normalizeVersionString(updateState.webOtaVersion)
    : APP_VERSION;
  const { copyToClipboard } = useCopyToClipboard<void>({
    target: {
      target: "version",
      unavailableMessage: msg("Clipboard API is unavailable while copying version."),
      failureMessage: msg("Failed to copy version to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not copy version"),
          description: error.message,
        }),
      );
    },
  });

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span>
        <T>Version</T>
      </span>
      {localClientLabel ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs leading-none font-medium text-muted-foreground">
          {localClientLabel}
        </span>
      ) : null}
      <code className="text-2xs font-medium">
        <Tooltip>
          <TooltipTrigger
            render={
              <InlineButton
                tone="muted"
                aria-label={gt("Copy version {version}", { version: displayVersion })}
                onClick={() => copyToClipboard(displayVersion, undefined)}
              >
                {displayVersion}
              </InlineButton>
            }
          />
          <TooltipPopup>
            <T>Copy version</T>
          </TooltipPopup>
        </Tooltip>
      </code>
    </span>
  );
}
