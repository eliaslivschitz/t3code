/**
 * What the Usage page keeps in its URL: an open "Who used it" and what was picked in it, so a thread
 * or a project opened from there comes back to it.
 */
export interface UsageSearch {
  /** The provider driver whose breakdown is open. */
  readonly breakdown?: string;
  /** The instance whose account it opens on, set by links from elsewhere. */
  readonly environment?: string;
  readonly instance?: string;
  /** The account picked by hand, by its place in the list so no email lands in a URL. */
  readonly account?: number;
  readonly limit?: string;
  readonly range?: "24h" | "6h" | "1h";
  /** Stays on Limits after the breakdown closes. */
  readonly tab?: "limits";
}

export function parseUsageSearch(raw: Record<string, unknown>): UsageSearch {
  const { breakdown, environment, instance, account, limit, range, tab } = raw;
  return {
    ...(typeof breakdown === "string" ? { breakdown } : {}),
    ...(typeof environment === "string" ? { environment } : {}),
    ...(typeof instance === "string" ? { instance } : {}),
    ...(typeof account === "number" ? { account } : {}),
    ...(typeof limit === "string" ? { limit } : {}),
    ...(range === "24h" || range === "6h" || range === "1h" ? { range } : {}),
    ...(tab === "limits" ? { tab } : {}),
  };
}
