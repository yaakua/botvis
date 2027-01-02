export interface ReadLaterChange {
  readonly kind: "bookmark" | "view";
  readonly threadId: string;
  readonly at: number;
  readonly value: Readonly<Record<string, unknown>> | null;
}
export type ReadLaterSyncInput = {
  readonly since: number;
  readonly changes: readonly ReadLaterChange[];
};
export interface ReadLaterSyncResult {
  readonly revision: number;
  readonly changes: readonly ReadLaterChange[];
}
