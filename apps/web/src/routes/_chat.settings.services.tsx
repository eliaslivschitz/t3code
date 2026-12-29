import { createFileRoute } from "@tanstack/react-router";
import { ServiceHealthSettings } from "../components/settings/ServiceHealthSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

export const Route = createFileRoute("/_chat/settings/services")({
  component: ServicesPage,
});

function ServicesPage() {
  return (
    <SettingsPageContainer>
      <ServiceHealthSettings />
    </SettingsPageContainer>
  );
}
