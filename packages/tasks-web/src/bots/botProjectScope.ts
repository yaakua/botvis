import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { DEFAULT_BOT_ID, type Bot } from "@t3tools/tasks-contracts/v1";

/**
 * The bots the sidebar's Projects filter leaves in one environment's Bots section. `scope` is
 * null for All projects; otherwise its projects, with Scratch for "No project". A bot shows when
 * a selected project on its own environment is the one it lives in; the built-in default entry
 * bot always stays visible so the unified entry point remains one click away.
 */
export function botsInProjectScope<
  B extends Pick<Bot, "projectId"> & {
    readonly isDefault?: boolean | undefined;
    readonly agent?: { readonly id: string } | undefined;
  },
>(
  environmentId: EnvironmentId,
  bots: ReadonlyArray<B>,
  scope: ReadonlyArray<ScopedProjectRef> | null,
): ReadonlyArray<B> {
  if (scope === null) return bots;
  const selected = new Set(
    scope.flatMap((ref) => (ref.environmentId === environmentId ? [ref.projectId] : [])),
  );
  return bots.filter(
    (bot) =>
      bot.isDefault === true || bot.agent?.id === DEFAULT_BOT_ID || selected.has(bot.projectId),
  );
}
