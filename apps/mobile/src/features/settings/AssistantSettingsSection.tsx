import { useAtomValue } from "@effect/atom-react";
import Constants from "expo-constants";
import { useGT } from "gt-react-native";
import { Linking, Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import {
  openAssistantSettings,
  readDefaultAssistant,
  type DefaultAssistant,
} from "../../lib/native/default-assistant";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";

const defaultAssistantAtom = makePermissionStatusAtom<DefaultAssistant>({
  label: "mobile:default-assistant",
  initial: "unsupported",
  read: async () => readDefaultAssistant(),
});

const samsung =
  Platform.OS === "android" && Platform.constants.Manufacturer?.toLowerCase() === "samsung";
const plus = Constants.expoConfig?.extra?.appVariant === "plus";

/** T3 as Android's digital assistant. iOS lets no app take that place, so it shows nothing there. */
export function AssistantSettingsSection() {
  const gt = useGT();
  const state = useAtomValue(defaultAssistantAtom);
  if (state === "unsupported") return null;
  const chosen = state === "chosen";
  const app = Constants.expoConfig?.name ?? "T3";
  return (
    <SettingsSection
      title={gt`Phone assistant`}
      footer={
        plus
          ? gt`Android by itself gives its assistant access to messages and the call log, even if you refused it before. ${{ app }} needs neither for this.`
          : undefined
      }
    >
      <ListRowLayout
        icon="waveform"
        label={gt`Default digital assistant`}
        description={
          chosen
            ? gt`${{ app }} opens over the app you are in when you use your phone's assistant button or gesture.`
            : gt`Another assistant opens now. ${{ app }} can take its place and open over the app you are in.`
        }
        detail={chosen ? gt`On` : gt`Off`}
      />
      <ListRow
        icon="slider.horizontal.3"
        label={chosen ? gt`Go back to another assistant` : gt`Choose ${{ app }}`}
        description={
          chosen
            ? gt`In Android's list, pick the assistant you had before.`
            : gt`In Android's list of digital assistant apps, pick ${{ app }}.`
        }
        onPress={() => {
          void openAssistantSettings().then((opened) => {
            if (opened) return;
            Dialog.alert(
              gt`Could not open the setting`,
              gt`Open Android's settings and look for the default digital assistant app.`,
            );
          });
        }}
      />
      {samsung ? (
        <ListRowLayout
          icon="iphone"
          label={gt`Side button`}
          description={
            chosen
              ? gt`Samsung sets it separately: Settings → Advanced features → Side button → Long press → Digital assistant. For Bixby, choose Bixby there.`
              : gt`Samsung sets it separately: Settings → Advanced features → Side button → Long press → Digital assistant.`
          }
        />
      ) : null}
      {plus ? (
        <>
          <SettingsRow
            icon="text.bubble"
            label={gt`What agents may read`}
            target="SettingsAndroidPermissions"
          />
          <ListRow
            icon="gearshape"
            label={gt`Android's permissions for ${{ app }}`}
            description={gt`Take away the access to messages and the call log here.`}
            onPress={() => void Linking.openSettings()}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}
