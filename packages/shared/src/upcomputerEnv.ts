/**
 * Copies `UPCOMPUTER_*` and `BOTVIS_*` env vars to internal `T3CODE_*` names
 * at startup; `BOTVIS_*` wins over both. See `docs/branding.md`.
 */
const BOTVIS_ENV_PREFIX = "BOTVIS_";
const UPCOMPUTER_ENV_PREFIX = "UPCOMPUTER_";
const T3CODE_ENV_PREFIX = "T3CODE_";

export function applyUpcomputerEnvAliases<Env extends Record<string, string | undefined>>(
  env: Env,
): Env {
  const target = env as Record<string, string | undefined>;
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(UPCOMPUTER_ENV_PREFIX) || value === undefined) continue;
    target[`${T3CODE_ENV_PREFIX}${name.slice(UPCOMPUTER_ENV_PREFIX.length)}`] = value;
  }
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(BOTVIS_ENV_PREFIX) || value === undefined) continue;
    target[`${T3CODE_ENV_PREFIX}${name.slice(BOTVIS_ENV_PREFIX.length)}`] = value;
  }
  return env;
}
