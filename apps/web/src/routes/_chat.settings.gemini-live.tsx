import { createFileRoute } from "@tanstack/react-router";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { GeminiLiveSettings } from "../components/settings/GeminiLiveSettings";

export const Route = createFileRoute("/_chat/settings/gemini-live")({ component: GeminiLivePage });

function GeminiLivePage() {
  return (
    <SettingsPageContainer>
      <GeminiLiveSettings />
    </SettingsPageContainer>
  );
}
