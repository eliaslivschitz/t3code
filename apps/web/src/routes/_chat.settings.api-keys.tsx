import { createFileRoute } from "@tanstack/react-router";

import { ApiKeysSettings } from "../components/settings/ApiKeysSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

export const Route = createFileRoute("/_chat/settings/api-keys")({
  component: ApiKeysPage,
});

function ApiKeysPage() {
  return (
    <SettingsPageContainer>
      <ApiKeysSettings />
    </SettingsPageContainer>
  );
}
