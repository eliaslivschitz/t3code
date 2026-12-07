import { createFileRoute } from "@tanstack/react-router";

import { MagicComposerSettings } from "../components/settings/MagicComposerSettings";

export const Route = createFileRoute("/_chat/settings/magic-composer")({
  component: MagicComposerSettings,
});
