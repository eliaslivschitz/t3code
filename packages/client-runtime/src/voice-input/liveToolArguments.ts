/** Tools whose arguments are several fields; the call carries them as one JSON string. */
const STRUCTURED_TOOLS = new Set([
  "remove_queued_message",
  "edit_queued_message",
  "reorder_queued_message",
  "promote_queued_message",
  "resume_queue",
  "run_ui_action",
  "find_t3_actions",
  "run_t3_action",
]);

export function liveToolArgument(name: string, args: object): string {
  const fields = args as Record<string, unknown>;
  if (STRUCTURED_TOOLS.has(name)) {
    const strings = Object.fromEntries(
      Object.entries(fields).flatMap(([key, value]) =>
        typeof value === "string" ? [[key, value.trim()]] : [],
      ),
    );
    return Object.keys(strings).length > 0 ? JSON.stringify(strings) : "";
  }
  const value = fields[name === "ask_thread" ? "question" : "text"];
  return typeof value === "string" ? value.trim() : "";
}

export function parseLiveToolFields(text: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}
