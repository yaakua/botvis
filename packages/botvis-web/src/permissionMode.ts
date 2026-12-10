import type { PermissionMode } from "@botvis/contracts";
import { DEFAULT_RUNTIME_MODE, type RuntimeMode } from "@t3tools/contracts";
import { msg } from "gt-react";
import {
  EyeIcon,
  LockIcon,
  PenLineIcon,
  ShieldOffIcon,
  SlidersHorizontalIcon,
  type LucideIcon,
} from "lucide-react";

export const BOT_PERMISSION_SYSTEM_DEFAULT_VALUE = "__system_default__" as const;

export type BotPermissionSelectValue = PermissionMode | typeof BOT_PERMISSION_SYSTEM_DEFAULT_VALUE;

export interface BotPermissionModeMeta {
  readonly value: PermissionMode;
  readonly icon: LucideIcon;
  readonly label: string;
  readonly description: string;
}

export const BOT_PERMISSION_MODES: ReadonlyArray<BotPermissionModeMeta> = [
  {
    value: "full",
    icon: ShieldOffIcon,
    label: msg("Full access"),
    description: msg("Allow commands, file edits, and local commits without confirmation."),
  },
  {
    value: "workspace_write",
    icon: PenLineIcon,
    label: msg("Workspace write"),
    description: msg(
      "Auto-approve workspace file edits and local commits; ask before high-risk actions.",
    ),
  },
  {
    value: "approval_required",
    icon: LockIcon,
    label: msg("Approval required"),
    description: msg("Ask for confirmation before running commands or modifying files."),
  },
  {
    value: "read_only",
    icon: EyeIcon,
    label: msg("Read-only"),
    description: msg("Allow reading and analysis only; block file edits and write actions."),
  },
];

export const BOT_PERMISSION_SYSTEM_DEFAULT_META = {
  icon: SlidersHorizontalIcon,
  label: msg("Follow system default"),
} as const;

export function getBotPermissionModeMeta(
  mode: PermissionMode | null | undefined,
): BotPermissionModeMeta | null {
  if (!mode) return null;
  return BOT_PERMISSION_MODES.find((item) => item.value === mode) ?? null;
}

export function resolveBotRuntimeMode(
  permissionMode: PermissionMode | null | undefined,
  systemDefaultRuntimeMode: RuntimeMode = DEFAULT_RUNTIME_MODE,
): RuntimeMode {
  switch (permissionMode) {
    case "full":
      return "full-access";
    case "workspace_write":
      return "auto-accept-edits";
    case "approval_required":
    case "read_only":
      return "approval-required";
    default:
      return systemDefaultRuntimeMode;
  }
}
