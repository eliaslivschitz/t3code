import { createFileRoute } from "@tanstack/react-router";

import { MemorySettingsPanel } from "../components/settings/MemoryServiceSettings";

export const Route = createFileRoute("/_chat/settings/memory")({
  component: MemorySettingsPanel,
});
