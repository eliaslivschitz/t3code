import { createFileRoute } from "@tanstack/react-router";

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** `at` is a place inside the feature, such as the id of one rule. */
export const Route = createFileRoute("/_chat/studio/{-$feature}")({
  validateSearch: (raw: Record<string, unknown>): { env?: string; at?: string } => {
    const env = text(raw.env),
      at = text(raw.at);
    return { ...(env ? { env } : {}), ...(at ? { at } : {}) };
  },
  // The root layout owns the studio's frame, so a recording goes on while other pages are open.
  component: () => null,
});
