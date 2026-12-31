import * as Schema from "effect/Schema";

/** Tools the owner can ask for in a pristine thread, which otherwise starts with none of T3's. */
export const PristineThreadTool = Schema.Literals(["browser", "device", "mcp"]);
export type PristineThreadTool = typeof PristineThreadTool.Type;

/**
 * incognito: the owner's setup, but nothing is recalled from or written to memory.
 * pristine: no owner instructions, memory, skills or project either.
 */
export const ThreadPrivacy = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("incognito") }),
  Schema.Struct({
    mode: Schema.Literal("pristine"),
    tools: Schema.Array(PristineThreadTool),
  }),
]);
export type ThreadPrivacy = typeof ThreadPrivacy.Type;

/** Servers that store or recall what the owner said, so no private thread gets them. */
export const OWNER_MEMORY_MCP_SERVERS: ReadonlySet<string> = new Set(["honcho", "lobu"]);

/** Providers whose own memory, and for pristine their user setup too, T3 can switch off. */
const PRIVACY_DRIVERS: Record<ThreadPrivacy["mode"], ReadonlySet<string>> = {
  incognito: new Set(["claudeAgent", "codex"]),
  pristine: new Set(["claudeAgent"]),
};

export const privacySupportsDriver = (privacy: ThreadPrivacy, driver: string): boolean =>
  PRIVACY_DRIVERS[privacy.mode].has(driver);

export const privacyUnsupportedMessage = (mode: ThreadPrivacy["mode"]): string =>
  mode === "pristine"
    ? "Pristine threads work with Claude only. Choose a Claude model."
    : "Incognito threads work with Claude and Codex only. Choose a model of one of them.";

export const isPristine = (privacy: ThreadPrivacy | undefined) => privacy?.mode === "pristine";

interface PrivacyReader {
  readonly lineage: { readonly rootThreadId: string };
}

/** A private thread is visible to agents of its own family only, not to the one that opened it. */
export const hiddenFromAgent = (
  thread: PrivacyReader & { readonly privacy?: ThreadPrivacy | undefined },
  caller: PrivacyReader | undefined,
): boolean =>
  thread.privacy !== undefined &&
  (caller === undefined || thread.lineage.rootThreadId !== caller.lineage.rootThreadId);

/** Whether settings may give this thread a tool; a pristine thread needs the owner's choice too. */
export const threadPrivacyAllows = (
  privacy: ThreadPrivacy | undefined,
  tool: PristineThreadTool,
): boolean => privacy?.mode !== "pristine" || privacy.tools.includes(tool);
