import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId, PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts";
import { useEnvironments } from "../state/environments";
import { SettingsPageContainer, SettingsSection } from "../components/settings/settingsLayout";
import { GeminiLiveSettings } from "../components/settings/GeminiLiveSettings";
import { useGT } from "gt-react";

export const Route = createFileRoute("/_chat/settings/gemini-live")({ component: GeminiLivePage });

function GeminiLivePage() {
  const gt = useGT();
  const { environments } = useEnvironments();
  return (
    <SettingsPageContainer>
      <SettingsSection id="gemini-live" tabIndex={-1} title={gt`Gemini Live`}>
        <GeminiLiveSettings
          environment={
            environments[0]?.environmentId ?? EnvironmentId.make(PRIMARY_LOCAL_ENVIRONMENT_ID)
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
