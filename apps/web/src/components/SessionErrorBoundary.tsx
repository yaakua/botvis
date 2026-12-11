import { useLocation } from "@tanstack/react-router";
import { msg, T, useGT } from "gt-react";
import { AlertTriangleIcon, CheckIcon, CopyIcon } from "lucide-react";
import { Component, Fragment, useEffect, type ReactNode } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { appErrorReporter } from "../errorTelemetry";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { isChunkLoadError } from "../lib/chunkReloadGuard";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    const header = error.message ? `${error.name}: ${error.message}` : error.name;
    if (!error.stack) {
      return header;
    }
    // WebKit/WKWebView stacks contain only frames and omit error.name/error.message.
    return error.message && !error.stack.includes(error.message)
      ? `${header}\n${error.stack}`
      : error.stack;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- error report pasted into bug reports
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
export function formatErrorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}

export function CopyErrorButton({ report }: { readonly report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-report",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-report."),
      failureMessage: msg("Failed to copy error-report to the clipboard."),
    },
  });
  const gt = useGT();

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      {isCopied ? gt("Copied") : gt("Copy error")}
    </Button>
  );
}

interface SessionErrorFallbackProps {
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly compact?: boolean | undefined;
  readonly reportToTelemetry?: boolean | undefined;
}

export function SessionErrorFallback({
  error,
  onRetry,
  compact = false,
  reportToTelemetry = false,
}: SessionErrorFallbackProps) {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = formatErrorReport(error, pathname);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports route-level boundary errors to the telemetry reporter
  useEffect(() => {
    if (!reportToTelemetry) return;
    appErrorReporter.report(error, "boundary");
  }, [error, reportToTelemetry]);

  return (
    <div
      role="alert"
      data-testid="session-error-fallback"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-background text-foreground",
        compact ? "p-3" : "px-4 py-10 sm:px-6",
      )}
    >
      <section
        className={cn(
          "dialog-glass w-full rounded-2xl border",
          compact ? "max-w-md p-4" : "max-w-lg p-6",
        )}
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-destructive/10 text-destructive ring-1 ring-inset ring-destructive/20">
            <AlertTriangleIcon className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className={cn("font-semibold leading-tight", compact ? "text-sm" : "text-base")}>
              {gt("This session stopped working")}
            </h2>
            <p className={cn("mt-1.5 text-muted-foreground", compact ? "text-xs" : "text-sm")}>
              {gt(
                "Botvis hit an internal problem in this session. You can retry, or switch to another session from the sidebar. If it keeps happening, copy the error report and send it to us.",
              )}
            </p>
          </div>
        </div>

        <div className={cn("flex flex-wrap gap-2", compact ? "mt-3.5" : "mt-5")}>
          <Button
            size="sm"
            onClick={() => (isChunkLoadError(error) ? window.location.reload() : onRetry())}
          >
            <T>Try again</T>
          </Button>
          {compact ? null : (
            <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
              <T>Reload app</T>
            </Button>
          )}
          <CopyErrorButton report={report} />
        </div>

        <details
          className={cn(
            "overflow-hidden rounded-lg border border-border/70 bg-background/55",
            compact ? "mt-3.5" : "mt-5",
          )}
        >
          <summary className="cursor-pointer px-3 py-1.5 text-xs font-medium text-muted-foreground">
            <T>Error report</T>
          </summary>
          <pre className="max-h-56 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
            {report}
          </pre>
        </details>
      </section>
    </div>
  );
}

interface SessionErrorBoundaryProps {
  readonly children: ReactNode;
  readonly resetKeys?: ReadonlyArray<unknown> | undefined;
  readonly compact?: boolean | undefined;
  readonly onReset?: (() => void) | undefined;
}

interface SessionErrorBoundaryState {
  readonly hasError: boolean;
  readonly error: unknown;
  readonly retryCount: number;
  readonly resetKeys?: ReadonlyArray<unknown> | undefined;
}

export class SessionErrorBoundary extends Component<
  SessionErrorBoundaryProps,
  SessionErrorBoundaryState
> {
  override state: SessionErrorBoundaryState = {
    hasError: false,
    error: null,
    retryCount: 0,
    resetKeys: this.props.resetKeys,
  };

  static getDerivedStateFromProps(
    { resetKeys }: SessionErrorBoundaryProps,
    state: SessionErrorBoundaryState,
  ): Partial<SessionErrorBoundaryState> | null {
    if (
      resetKeys?.length !== state.resetKeys?.length ||
      resetKeys?.some((key, index) => !Object.is(key, state.resetKeys?.[index]))
    ) {
      return {
        hasError: false,
        error: null,
        resetKeys,
      };
    }
    return null;
  }

  static getDerivedStateFromError(error: unknown): Partial<SessionErrorBoundaryState> {
    return { hasError: true, error };
  }

  override componentDidCatch(error: unknown) {
    appErrorReporter.report(error, "boundary");
  }

  private readonly handleRetry = () => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      retryCount: prev.retryCount + 1,
    }));
    this.props.onReset?.();
  };

  override render() {
    if (this.state.hasError) {
      return (
        <SessionErrorFallback
          error={this.state.error}
          onRetry={this.handleRetry}
          compact={this.props.compact}
        />
      );
    }
    return this.state.retryCount === 0 ? (
      this.props.children
    ) : (
      <Fragment key={this.state.retryCount}>{this.props.children}</Fragment>
    );
  }
}
