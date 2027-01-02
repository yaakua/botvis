import { useEffect } from "react";
import { Dialog, DialogPopup } from "~/components/ui/dialog";

import {
  closeBotvisCreditTopupModal,
  syncBotvisAccountSummary,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { CreditTopupPanel } from "./CreditTopupPanel.tsx";

export function CreditTopupModal() {
  const environmentId = useBotvisEnvironmentId();
  const api = useBotvisApi(environmentId);
  const t = useBotvisText();
  const {
    creditTopupModalOpen,
    creditTopupModalOpenCount,
    creditTopupModalOptions,
    accountSummary,
  } = useBotvisStore();

  // Refresh live Botvis account & wallet balance every time the modal opens,
  // so opening it directly from a chat insufficient-balance card works even if
  // the user hasn't visited Account Settings in this session.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches live account summary from gateway when the top-up dialog opens
  useEffect(() => {
    if (!creditTopupModalOpen) return;
    let cancelled = false;
    void api
      .getAccountState()
      .then((acct) => {
        if (!cancelled) {
          syncBotvisAccountSummary(acct, environmentId);
        }
      })
      .catch(() => {
        // Keep whatever cached account state is already displayed.
      });
    return () => {
      cancelled = true;
    };
  }, [api, creditTopupModalOpen, environmentId]);

  const handleRetryAfterTopup = creditTopupModalOptions?.onRetryAfterTopup
    ? () => {
        const retry = creditTopupModalOptions.onRetryAfterTopup;
        closeBotvisCreditTopupModal();
        retry?.();
      }
    : undefined;

  return (
    <Dialog
      open={creditTopupModalOpen}
      onOpenChange={(open) => {
        if (!open) closeBotvisCreditTopupModal();
      }}
    >
      <DialogPopup
        className="max-w-4xl overflow-y-auto p-6"
        data-testid="botvis-credit-topup-modal"
      >
        <div className="mb-3 pr-8">
          <h2 className="text-base font-semibold text-foreground">
            {t("Top Up Botvis Credits", "充值 Botvis 官方积分")}
          </h2>
          {creditTopupModalOptions?.reason === "insufficient_balance" ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Credits arrive within seconds after payment so you can resume your conversation right away.",
                "支付完成后积分将秒级到账，您可以直接回到当前界面继续刚才中断的对话。",
              )}
            </p>
          ) : null}
        </div>

        <CreditTopupPanel
          account={accountSummary}
          onAccountUpdated={(next) => syncBotvisAccountSummary(next, environmentId)}
          onRetryAfterTopup={handleRetryAfterTopup}
          refreshTrigger={creditTopupModalOpenCount}
          compact
        />
      </DialogPopup>
    </Dialog>
  );
}
