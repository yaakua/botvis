import { lazy, Suspense } from "react";
import type { EnvironmentId } from "@t3tools/contracts";

const Editor = lazy(async () => ({
  default: (await import("~/components/settings/ScheduledTasksSettings")).ScheduledTaskEditorDialog,
}));

export function NewBotScheduleDialog({
  environmentId,
  botId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId?: string;
  readonly onClose: () => void;
}) {
  return (
    <Suspense fallback={null}>
      <Editor
        initialEnvironmentId={environmentId}
        initialBotId={botId}
        initialTargetKind="bot"
        onClose={onClose}
      />
    </Suspense>
  );
}
