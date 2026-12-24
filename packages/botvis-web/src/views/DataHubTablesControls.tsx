import { useEffect, useEffectEvent, useId, useState, type ReactNode } from "react";
import type { DataCall, DataRow } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useBotvisText } from "../i18n.ts";

export type Page = { rows: DataRow[]; total: number };
export type Preview = ((id: string, withLabel?: boolean) => ReactNode) | undefined;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useDataRead<T>(
  call: DataCall,
  action: string,
  input: Record<string, unknown>,
  revision = 0,
  delay = 0,
) {
  const key = JSON.stringify([action, input]);
  const [result, setResult] = useState<{
    key: string;
    revision: number;
    data?: T;
    error?: string;
  }>();
  const read = useEffectEvent(() => call(action, input));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel superseded remote reads on navigation and filter changes.
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const data = (await read()) as T;
        if (active) setResult({ key, revision, data });
      } catch (error) {
        if (active) setResult({ key, revision, error: errorMessage(error) });
      }
    }, delay);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, revision, delay]);
  const current = result?.key === key ? result : undefined;
  return { data: current?.data, error: current?.error, loading: current?.revision !== revision };
}

export function Choice({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <select
      aria-label={label}
      className="h-8 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {children}
    </select>
  );
}

export function Editor({
  title,
  children,
  close,
  save,
  submit,
  danger = false,
  disabled = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  save: () => Promise<void>;
  submit: string;
  danger?: boolean;
  disabled?: boolean;
}) {
  const t = useBotvisText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const formId = useId();
  async function run() {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      await save();
      close();
    } catch (reason) {
      setError(errorMessage(reason));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void run();
            }}
          >
            <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm">
              {children}
            </fieldset>
          </form>
        </DialogPanel>
        {error && (
          <p
            role="alert"
            className="max-h-24 overflow-auto px-6 pb-3 text-sm break-words text-destructive"
          >
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            form={formId}
            type="submit"
            variant={danger ? "destructive" : "default"}
            disabled={busy || disabled}
          >
            {busy ? t("Working…", "处理中…") : submit}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function Pager({
  offset,
  total,
  limit,
  change,
}: {
  offset: number;
  total: number;
  limit: number;
  change: (offset: number) => void;
}) {
  const t = useBotvisText();
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs tabular-nums text-muted-foreground">
      <span aria-live="polite">
        {offset >= total ? 0 : offset + 1}–{Math.min(offset + limit, total)} / {total}
      </span>
      <Button
        variant="outline"
        size="compact"
        disabled={offset === 0}
        onClick={() => change(Math.max(0, offset - limit))}
      >
        {t("Previous", "上一页")}
      </Button>
      <Button
        variant="outline"
        size="compact"
        disabled={offset + limit >= total}
        onClick={() => change(offset + limit)}
      >
        {t("Next", "下一页")}
      </Button>
    </div>
  );
}
