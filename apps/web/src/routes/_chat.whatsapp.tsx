import { createFileRoute } from "@tanstack/react-router";

// The workspace owns the inbox DOM so navigating away preserves its browsing context.
export const Route = createFileRoute("/_chat/whatsapp")({ component: () => null });
