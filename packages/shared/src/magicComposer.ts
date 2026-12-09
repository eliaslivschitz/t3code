const CONTROL_ONLY_RE =
  /^(?:ok(?:ay)?|yes|no|yep|nope|sure|continue|go|go ahead|proceed|done|thanks|thank you|thx|lgtm|approved?|confirm(?:ed)?|cancel|stop|כן|לא|סבבה|אוקיי|אוקי|המשך|תמשיך|מאשר|מאושר|תודה|ביטול|עצור)[.!?]*$/i;

/**
 * 0ms fast-path guard shared by clients and server so short messages, slash/bang commands,
 * and simple control replies never call the Decision Engine.
 */
export function shouldSkipMagicAssess(text: string, targetKind: "existing" | "new"): boolean {
  const trimmed = text.trim();
  const minLength = targetKind === "existing" ? 32 : 16;
  if (trimmed.length < minLength) return true;
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return true;
  if (CONTROL_ONLY_RE.test(trimmed)) return true;
  return false;
}
