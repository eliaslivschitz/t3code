import { createFileRoute } from "@tanstack/react-router";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { DecisionEngineSettings } from "../components/settings/DecisionEngineSettings";

export const Route = createFileRoute("/_chat/settings/decision-engine")({
  component: DecisionEnginePage,
});

function DecisionEnginePage() {
  return (
    <SettingsPageContainer>
      <DecisionEngineSettings />
    </SettingsPageContainer>
  );
}
