export type ResizeCursorKind =
  | "col-resize"
  | "row-resize"
  | "ew-resize"
  | "ns-resize"
  | "nwse-resize"
  | "nesw-resize"
  | "se-resize"
  | "grabbing";

interface CursorLockEntry {
  readonly token: symbol;
  readonly cursor: ResizeCursorKind;
}

const activeLocks: CursorLockEntry[] = [];

function syncResizeCursor(): void {
  if (typeof document === "undefined") return;
  const top = activeLocks.at(-1);
  if (top) {
    document.documentElement.dataset.resizeCursor = top.cursor;
    document.body.style.cursor = top.cursor;
    document.body.style.userSelect = "none";
    return;
  }
  delete document.documentElement.dataset.resizeCursor;
  document.body.style.removeProperty("cursor");
  document.body.style.removeProperty("user-select");
}

/**
 * Locks the viewport cursor and disables text selection for the duration of a
 * divider or panel drag, overriding child cursor utilities (buttons, inputs,
 * links) across Chromium and macOS WKWebView.
 *
 * Returns an idempotent release function.
 */
export function lockResizeCursor(cursor: ResizeCursorKind): () => void {
  const token = Symbol(cursor);
  activeLocks.push({ token, cursor });
  syncResizeCursor();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const index = activeLocks.findIndex((entry) => entry.token === token);
    if (index !== -1) {
      activeLocks.splice(index, 1);
    }
    syncResizeCursor();
  };
}
