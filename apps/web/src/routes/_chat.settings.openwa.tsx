import { createFileRoute } from "@tanstack/react-router";
import { OpenWaSettings } from "../components/settings/OpenWaSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

export const Route = createFileRoute("/_chat/settings/openwa")({
  component: OpenWaPage,
});

function OpenWaPage() {
  return (
    <SettingsPageContainer>
      <OpenWaSettings />
    </SettingsPageContainer>
  );
}
