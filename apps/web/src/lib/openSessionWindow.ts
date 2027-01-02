import type { ScopedThreadRef } from "@t3tools/contracts";
import { msg } from "gt-react";
import { flushComposerDrafts } from "../composerDraftStore";
import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";

type SessionWindowTarget =
  | (ScopedThreadRef & { readonly draftId?: string | null })
  | {
      readonly environmentId: ScopedThreadRef["environmentId"];
      readonly botId: string;
      readonly conversationId: string | null;
      readonly surface?: "workspace_app" | "chat" | undefined;
    };

function sessionWindowRoute(target: SessionWindowTarget) {
  if ("botId" in target) {
    const params = new URLSearchParams({
      environmentId: target.environmentId,
      botId: target.botId,
      conversationId: target.conversationId ?? "",
    });
    if (target.surface) {
      params.set("surface", target.surface);
    }
    return "/botvis?" + params.toString();
  }
  if (target.draftId) return "/draft/" + encodeURIComponent(target.draftId);
  return "/" + encodeURIComponent(target.environmentId) + "/" + encodeURIComponent(target.threadId);
}

export async function openSessionWindow(target: SessionWindowTarget) {
  const route = sessionWindowRoute(target);
  try {
    flushComposerDrafts();
    if (window.desktopBridge?.openNewWindow) {
      await window.desktopBridge.openNewWindow(route);
      return;
    }
    const popup = window.open(
      new URL(route, window.location.href).href,
      "_blank",
      "popup,width=1120,height=820",
    );
    if (popup) {
      popup.opener = null;
      return;
    }
  } catch {
    // Both the native bridge and browser window policy can reject a new window.
  }
  toastManager.add({ type: "error", title: m(msg("Could not open a new window")) });
}
