import { type OpenWaGatewayStatus, WhatsAppError } from "@t3tools/contracts/whatsapp";
import * as Schema from "effect/Schema";

/** One state for the OpenWA settings screens, from the gateway's answer and its session status. */
export type OpenWaConnection =
  | "unconfigured"
  | "invalid"
  | "unreachable"
  | "forbidden"
  | "missingSession"
  | "connected"
  | "wrongAccount"
  | "needsLink"
  | "starting"
  | "stopped"
  | "actionRequired"
  | "failed";

export function openWaConnection(status: OpenWaGatewayStatus): OpenWaConnection {
  if (status.gateway !== "ok") return status.gateway;
  const session = status.session;
  if (session === null) return "invalid";
  switch (session.status) {
    case "ready":
      return session.phone?.replace(/^\+/, "") === status.binding?.phone.slice(1)
        ? "connected"
        : "wrongAccount";
    case "qr_ready":
      return "needsLink";
    // A created session runs no engine until it is started.
    case "created":
      return "stopped";
    case "initializing":
    case "authenticating":
      return "starting";
    case "disconnected":
      return "stopped";
    case "action_required":
      return "actionRequired";
    default:
      return "failed";
  }
}

/** Starting a stopped or failed session brings back its QR when WhatsApp unlinked it. */
export const openWaCanStart = (connection: OpenWaConnection) =>
  connection === "stopped" || connection === "failed";

/** The account the screen shows, which gateway actions must name so they cannot hit another. */
export const openWaAccount = (status: OpenWaGatewayStatus) =>
  status.binding === null
    ? null
    : { sessionId: status.binding.sessionId, phone: status.binding.phone };

const isWhatsAppError = Schema.is(WhatsAppError);

/** The gateway's refusal reason, when a failed command came from it. */
export const openWaFailureReason = (error: unknown): WhatsAppError["reason"] | null =>
  isWhatsAppError(error) ? error.reason : null;
