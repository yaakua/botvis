import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

interface WorkspaceTabs {
  assets: "tables" | "staging" | "assets" | "packages" | "distribution" | "projects" | "settings";
  inbox: "decision" | "all";
  ontology: "graph" | "registry";
  registry: "global" | "project" | "ontology";
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    workspaceTabs?: Partial<WorkspaceTabs>;
  }
}

export function useWorkspaceTab<K extends keyof WorkspaceTabs>(
  key: K,
  initial: WorkspaceTabs[K],
  embedded: boolean,
) {
  const navigate = useNavigate();
  const tabs = useLocation({ select: (location) => location.state.workspaceTabs });
  const [local, setLocal] = useState(initial);
  const current = embedded ? local : (tabs?.[key] ?? initial);
  const select = (next: WorkspaceTabs[K]) => {
    if (next === current) return;
    if (embedded) {
      setLocal(next);
      return;
    }
    void navigate({
      to: ".",
      search: true,
      state: { workspaceTabs: { ...tabs, [key]: next } },
      resetScroll: false,
    });
  };
  return [current, select] as const;
}
