const LEGACY_BOT_PROMPT_PREFIXES = [
  "[Role: ",
  "[Active Memory & Ontology Context]",
  "[Workspace Context Note]",
  "[Project Action Guidance]",
] as const;

const LEGACY_PROMPT_SEPARATOR = "\n\n---\n\n";

/**
 * Strips legacy Botvis prompt wrappers from historical persisted bot conversation
 * messages so the user timeline bubble displays only the user's own prompt text.
 */
export function stripLegacyBotPromptWrapper(text: string): string {
  const trimmedLeading = text.trimStart();
  if (!LEGACY_BOT_PROMPT_PREFIXES.some((prefix) => trimmedLeading.startsWith(prefix))) {
    return text;
  }
  const separatorIndex = text.lastIndexOf(LEGACY_PROMPT_SEPARATOR);
  if (separatorIndex === -1) {
    return text;
  }
  const stripped = text.slice(separatorIndex + LEGACY_PROMPT_SEPARATOR.length).trim();
  return stripped.length > 0 ? stripped : text;
}
