import { createFileRoute } from "@tanstack/react-router";
import { LifecycleHooksSettings } from "../components/settings/LifecycleHooksSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

export const Route = createFileRoute("/_chat/settings/hooks")({
  component: LifecycleHooksPage,
});

function LifecycleHooksPage() {
  return (
    <SettingsPageContainer>
      <LifecycleHooksSettings />
    </SettingsPageContainer>
  );
}
