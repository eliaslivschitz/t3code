import { createFileRoute } from "@tanstack/react-router";
import { StallWatchdogSettings } from "../components/settings/StallWatchdogSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

export const Route = createFileRoute("/_chat/settings/stall-watchdog")({
  component: StallWatchdogPage,
});

function StallWatchdogPage() {
  return (
    <SettingsPageContainer>
      <StallWatchdogSettings />
    </SettingsPageContainer>
  );
}
