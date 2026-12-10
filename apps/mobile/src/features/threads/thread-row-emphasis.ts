import type { ThreadListV2Status } from "./threadListV2";

export function shouldRecedeThreadRow(_input: {
  readonly status: ThreadListV2Status;
  readonly selected: boolean;
}): boolean {
  // Running and waiting sessions must remain full-contrast so they match
  // the Projects view and never look disabled or archived.
  return false;
}
