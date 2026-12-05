import { useMemo } from "react";
import { BotIcon, RotateCcwIcon } from "lucide-react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { Button } from "~/components/ui/button";
import { usePrimarySettings, useUpdatePrimarySettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders, usePrimaryEnvironment } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";

import { pickFirstValidModelWithQuota } from "../defaultAgentModel.ts";
import { useBotvisText } from "../i18n.ts";

export function BotvisDefaultAgentSettingCard() {
  const t = useBotvisText();
  const primaryEnvironment = usePrimaryEnvironment();
  const primarySettings = usePrimarySettings();
  const updatePrimarySettings = useUpdatePrimarySettings();
  const providersByEnvironment = useEnvironmentProviders();

  const serverProviders =
    (primaryEnvironment?.serverConfig
      ? providersByEnvironment.get(primaryEnvironment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;

  const entries = useMemo(
    () => providerInstanceEntriesFor(serverProviders, primarySettings, null),
    [primarySettings, serverProviders],
  );

  const savedSelection = primarySettings.defaultModelSelection;
  const fallback = useMemo(() => pickFirstValidModelWithQuota(entries), [entries]);

  const activeInstanceId = savedSelection?.instanceId ?? fallback?.entry.instanceId ?? null;
  const activeModel = savedSelection?.model ?? fallback?.model ?? "";

  const modelOptionsByInstance = useMemo(
    () =>
      activeInstanceId
        ? getCustomModelOptionsByInstance(
            primarySettings,
            serverProviders,
            activeInstanceId,
            activeModel,
          )
        : undefined,
    [activeInstanceId, activeModel, primarySettings, serverProviders],
  );

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          <BotIcon className="size-3.5 text-muted-foreground" />
          <span>{t("Default Agent & Model", "全局默认智能体与默认模型")}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Used automatically when creating new Bots or starting new conversations.",
            "新建 Bot 或发起新对话时自动继承此默认智能体（Provider）与默认模型。",
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {activeInstanceId && modelOptionsByInstance ? (
          <>
            <ProviderModelPicker
              environmentId={primaryEnvironment?.environmentId ?? null}
              activeInstanceId={activeInstanceId}
              model={activeModel}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptionsByInstance}
              onInstanceModelChange={(instanceId, model) => {
                const keepOptions =
                  savedSelection?.instanceId === instanceId && savedSelection?.model === model
                    ? savedSelection.options
                    : undefined;
                void updatePrimarySettings({
                  defaultModelSelection: {
                    instanceId,
                    model,
                    ...(keepOptions && keepOptions.length > 0 ? { options: keepOptions } : {}),
                  },
                });
              }}
            />
            {savedSelection !== null ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t("Reset to automatic default", "恢复自动默认")}
                onClick={() => {
                  void updatePrimarySettings({ defaultModelSelection: null });
                }}
              >
                <RotateCcwIcon className="size-3.5" />
              </Button>
            ) : null}
          </>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t("No providers configured yet", "暂未检测到可用智能体")}
          </span>
        )}
      </div>
    </div>
  );
}
