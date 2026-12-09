import { createFileRoute } from "@tanstack/react-router";
import { BeadsSettings } from "../components/settings/BeadsSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

export const Route = createFileRoute("/_chat/settings/beads")({
  component: BeadsPage,
});

function BeadsPage() {
  return (
    <SettingsPageContainer>
      <BeadsSettings />
    </SettingsPageContainer>
  );
}
