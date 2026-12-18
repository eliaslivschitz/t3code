import type { PeerLinkSummary } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { type M, mFallback, msg, part, plural } from "gt-i18n";

import { peerLinkRoutes } from "./connection/routes.ts";
import { peerLinkHealth, type PeerLinkHealth } from "./state/peerLinks.ts";

export function peerLinkHealthLabel(health: PeerLinkHealth, resolve: M = mFallback): string {
  switch (health.kind) {
    case "expired":
      return resolve(msg({ context: "status of a link between two machines" })`Expired`);
    case "unreachable":
      return resolve(msg("Not answering"));
    case "failing":
      return resolve(msg({ context: "status of a link between two machines" })`Failing`);
    case "reachable":
      return health.expiresInDays === null
        ? resolve(msg("Reachable"))
        : resolve(
            msg`${plural(
              { days: health.expiresInDays },
              {
                one: part`Expires in ${{ days: health.expiresInDays }} day`,
                other: part`Expires in ${{ days: health.expiresInDays }} days`,
              },
            )}`,
          );
  }
}

const accessLabels = {
  "read-only": msg("Read only"),
  "approval-required": msg("Supervised"),
  "auto-accept-edits": msg("Auto-accept edits"),
  auto: msg("Auto"),
  "full-access": msg("Full access"),
} satisfies Record<PeerLinkSummary["access"], string>;

export function peerLinkMetadata(link: PeerLinkSummary, resolve: M = mFallback) {
  const when = (value: DateTime.Utc) =>
    DateTime.toDateUtc(value).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  return [
    {
      label: resolve(msg({ context: "access level" })`Access`),
      value: resolve(accessLabels[link.access]),
    },
    ...(link.lastReachedAt === null
      ? []
      : [{ label: resolve(msg("Last reached")), value: when(link.lastReachedAt) }]),
    {
      label: resolve(msg({ context: "label before the date a link expires" })`Expires`),
      value: when(link.expiresAt),
    },
    {
      label: resolve(msg({ context: "label before the date a link was made" })`Linked`),
      value: when(link.linkedAt),
    },
  ];
}

export function peerLinkRow(
  link: PeerLinkSummary,
  nowMs: number,
  checking: boolean,
  resolve: M = mFallback,
) {
  const health = peerLinkHealth(link, DateTime.makeUnsafe(nowMs));
  const routes = peerLinkRoutes(link, resolve);
  const status = checking ? resolve(msg("Checking…")) : peerLinkHealthLabel(health, resolve);
  const phase = checking
    ? "connecting"
    : health.kind !== "reachable"
      ? "error"
      : health.expiresInDays !== null
        ? "connecting"
        : "connected";
  return {
    phase,
    caption: [routes.label, status].filter(Boolean).join(" · "),
    detail:
      health.kind === "expired"
        ? resolve(msg("Expired. Link it again with a new pairing code."))
        : health.kind === "reachable"
          ? null
          : health.detail,
    addresses: routes.addresses.map(({ address, label, answered }) => ({
      address,
      label:
        answered && routes.addresses.length > 1 && !checking && health.kind !== "expired"
          ? `${label} · ${resolve(msg("First to respond"))}`
          : label,
    })),
  } as const;
}
