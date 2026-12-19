import type { ProviderAdapterTurnInput } from "./ProviderAdapter.ts";

export type ProviderAdapterAppContextEntry = NonNullable<
  ProviderAdapterTurnInput["appContext"]
>[number];

const sanitizeTagName = (key: string): string => {
  const cleaned = key.replace(/[^A-Za-z0-9_.-]/g, "_");
  return cleaned.length > 0 ? cleaned : "context";
};

const formatEntryBlock = (entry: ProviderAdapterAppContextEntry): string => {
  const tag = `external_${sanitizeTagName(entry.key)}`;
  return `<${tag} updated_at="${entry.updatedAt}">\n${entry.text}\n</${tag}>`;
};

/**
 * Prepends quoted appContext blocks for prompt-only providers (Cursor, OpenCode, Pi, Muse).
 * Preserves leading slash commands and skill invocations untouched.
 */
export const prependAppContext = (
  text: string,
  appContext: ReadonlyArray<ProviderAdapterAppContextEntry> | undefined,
): string => {
  if (appContext === undefined || appContext.length === 0) return text;
  const trimmed = text.trimStart();
  if (trimmed.startsWith("/") || trimmed.startsWith("$")) return text;
  const blocks = appContext.map(formatEntryBlock).join("\n\n");
  return text.length > 0 ? `${blocks}\n\n${text}` : blocks;
};
