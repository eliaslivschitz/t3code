import { createFileRoute } from "@tanstack/react-router";

// The root layout owns the studio's frame, so a recording goes on while other pages are open.
export const Route = createFileRoute("/_chat/sound-studio")({ component: () => null });
