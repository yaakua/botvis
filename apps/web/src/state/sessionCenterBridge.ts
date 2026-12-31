export type SessionCenterQuickFilter = "unread" | "running" | "attention";

type OpenSessionCenterFilterHandler = (filter: SessionCenterQuickFilter) => void;

let openFilterHandler: OpenSessionCenterFilterHandler | null = null;

export function registerSessionCenterFilterOpener(
  handler: OpenSessionCenterFilterHandler,
): () => void {
  openFilterHandler = handler;
  return () => {
    if (openFilterHandler === handler) {
      openFilterHandler = null;
    }
  };
}

export function requestOpenSessionCenterFilter(filter: SessionCenterQuickFilter): boolean {
  if (!openFilterHandler) return false;
  openFilterHandler(filter);
  return true;
}
