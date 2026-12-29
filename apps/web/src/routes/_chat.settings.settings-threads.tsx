import { createFileRoute } from "@tanstack/react-router";

import { SettingsThreadsPanel } from "../components/settings/SettingsThreadsPanel";

export const Route = createFileRoute("/_chat/settings/settings-threads")({
  component: SettingsThreadsPanel,
});
