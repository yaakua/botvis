import type { EnvironmentId } from "@t3tools/contracts";
import { isDefaultBot } from "@t3tools/tasks-contracts/v1";

export const BOTS_ORDER_STORAGE_KEY = "upcomputer:bots-order";

type OrderedBot = {
  readonly agent: { readonly id: string };
  readonly isDefault?: boolean | undefined;
};

/** A bot's place in the sidebar order: bots are per computer, so the key names both. */
export const botOrderKey = (environmentId: EnvironmentId, bot: OrderedBot) =>
  `${environmentId}:${bot.agent.id}`;

interface PlacedBot {
  readonly environmentId: EnvironmentId;
  readonly bot: OrderedBot;
}

/**
 * The bots in the saved order; the built-in default entry bot is always pinned first,
 * and bots the order does not name yet follow in list order.
 */
export function orderBots<T extends PlacedBot>(
  bots: ReadonlyArray<T>,
  order: ReadonlyArray<string>,
): ReadonlyArray<T> {
  const ranks = new Map(order.map((key, index) => [key, index]));
  const rank = (item: T) =>
    ranks.get(botOrderKey(item.environmentId, item.bot)) ?? Number.POSITIVE_INFINITY;
  return bots
    .map((item, index) => ({
      item,
      index,
      pinned: isDefaultBot(item.bot) ? 0 : 1,
      rank: rank(item),
    }))
    .toSorted((a, b) => a.pinned - b.pinned || a.rank - b.rank || a.index - b.index)
    .map(({ item }) => item);
}

/**
 * The saved order after dropping `activeKey` on `overKey`'s place. It holds every bot of the
 * loaded lists and forgets their deleted ones; keys of computers not loaded now (offline,
 * filtered out, or whose list failed) keep their places for when they show again.
 * Default entry bots stay pinned at the top and cannot be moved or displaced.
 */
export function moveBotInOrder(input: {
  readonly order: ReadonlyArray<string>;
  readonly lists: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly bots: ReadonlyArray<OrderedBot>;
    readonly loaded: boolean;
  }>;
  readonly activeKey: string;
  readonly overKey: string;
}): ReadonlyArray<string> {
  const { order, activeKey, overKey } = input;
  const lists = input.lists.filter((list) => list.loaded);
  const defaultKeys = new Set(
    lists.flatMap(({ environmentId, bots }) =>
      bots.filter(isDefaultBot).map((bot) => botOrderKey(environmentId, bot)),
    ),
  );
  if (defaultKeys.has(activeKey) || defaultKeys.has(overKey)) return order;
  const known = new Set(
    lists.flatMap(({ environmentId, bots }) => bots.map((bot) => botOrderKey(environmentId, bot))),
  );
  const keys = order.filter(
    (key) =>
      known.has(key) || !lists.some(({ environmentId }) => key.startsWith(`${environmentId}:`)),
  );
  const kept = new Set(keys);
  for (const key of known) if (!kept.has(key)) keys.push(key);
  const pinned = keys.filter((key) => defaultKeys.has(key));
  const movable = keys.filter((key) => !defaultKeys.has(key));
  const from = movable.indexOf(activeKey);
  const to = movable.indexOf(overKey);
  if (from < 0 || to < 0 || from === to) return order;
  movable.splice(from, 1);
  movable.splice(to, 0, activeKey);
  return [...pinned, ...movable];
}
