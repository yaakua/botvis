export const BOTVIS_BRAND = {
  name: "Botvis",
  domain: "botvis.dev",
  siteUrl: "https://botvis.dev",
  appUrl: "https://app.botvis.dev",
  homeDirName: ".botvis",
  artifactsSubdir: "artifacts",
  extensionOwnerId: "botvis.core",
  rpcNamespace: "botvis",
  backupFormat: "botvis-backup-v1",
} as const;

export type BotvisBrand = typeof BOTVIS_BRAND;
