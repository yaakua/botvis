import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";

export function resolveEnvironmentConnectionDotClass(
  connectionState: string | null | undefined,
): string {
  if (connectionState === "connected") {
    return "bg-emerald-500";
  }
  if (connectionState === "connecting" || connectionState === "reconnecting") {
    return "bg-amber-500";
  }
  return "bg-foreground-tertiary";
}

export function buildThreadHeaderIosSubtitle(input: {
  readonly environmentLabel?: string | null;
  readonly subtitle?: string | null;
}): string {
  const env = input.environmentLabel?.trim() ?? "";
  const sub = input.subtitle?.trim() ?? "";
  if (!env) return sub;
  if (!sub) return env;
  if (sub === env || sub.includes(env)) return sub;
  return `${env} · ${sub}`;
}

export function buildThreadHeaderMoreMenu(input: {
  readonly title: string;
  readonly hasThreadCwd: boolean;
  readonly filesVisible: boolean;
  readonly canOpenFiles: boolean;
  readonly openFilesLabel: string;
  readonly closeFilesLabel: string;
  readonly onToggleFiles: () => void;
  readonly gitMenu: AppBarMenu | null;
  readonly terminalMenu: AppBarMenu | null;
}): AppBarMenu | null {
  const items: AppBarMenuItem[] = [];

  if (input.hasThreadCwd) {
    items.push({
      id: "workspace-files",
      title: input.filesVisible ? input.closeFilesLabel : input.openFilesLabel,
      icon: "folder",
      selected: input.filesVisible,
      disabled: !input.canOpenFiles,
      onPress: input.onToggleFiles,
    });
  }

  if (input.gitMenu && input.gitMenu.items.length > 0) {
    items.push({
      id: "workspace-git",
      title: input.gitMenu.title,
      icon: typeof input.gitMenu.icon === "string" ? input.gitMenu.icon : input.gitMenu.icon.ios,
      items: input.gitMenu.items,
    });
  }

  if (input.terminalMenu && input.terminalMenu.items.length > 0) {
    items.push({
      id: "workspace-terminal",
      title: input.terminalMenu.title,
      icon:
        typeof input.terminalMenu.icon === "string"
          ? input.terminalMenu.icon
          : input.terminalMenu.icon.ios,
      items: input.terminalMenu.items,
    });
  }

  if (items.length === 0) {
    return null;
  }

  return {
    title: input.title,
    icon: "ellipsis",
    separateBackground: false,
    items,
  };
}
