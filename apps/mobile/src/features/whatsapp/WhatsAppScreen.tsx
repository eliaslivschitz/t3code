import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AuthWhatsAppReadScope } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { PluginPendingUpdateBanner } from "../updates/PluginPendingUpdateBanner";
import {
  resolveWhatsAppEnvironment,
  sameWhatsAppResolution,
  type WhatsAppCandidate,
  type WhatsAppResolution,
} from "./resolveWhatsAppEnvironment";

import { useCheckpointBinding } from "./useCheckpointBinding";
import { applyWhatsAppDocument, useAppliedWhatsAppDocumentId } from "./whatsapp-document-update";
import { WhatsAppInbox } from "./WhatsAppInbox";

const whatsappResolutionAtom = Atom.make((get): WhatsAppResolution => {
  if (!get(environmentCatalog.catalogValueAtom).isReady) return { status: "loading" };
  const presentations = get(environmentPresentations.presentationsAtom);
  const ordered = [...presentations.entries()].sort(
    ([, a], [, b]) =>
      Number(b.connection.phase === "connected") - Number(a.connection.phase === "connected"),
  );
  const candidates: WhatsAppCandidate[] = ordered.map(([environmentId, presentation]) => {
    const isConnected = presentation.connection.phase === "connected";
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const canQuery = isConnected && sessionHasScope(session, AuthWhatsAppReadScope);
    return {
      environmentId,
      connectionPhase: presentation.connection.phase,
      session,
      account: canQuery
        ? get(serverEnvironment.whatsappAccount({ environmentId, input: {} }))
        : null,
    };
  });
  return resolveWhatsAppEnvironment(candidates);
}).pipe(Atom.withEquality(sameWhatsAppResolution), Atom.withLabel("mobile-whatsapp:resolution"));

function refreshWhatsAppAccounts() {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const sessionAtom = environmentSession.sessionStateAtom(environmentId);
    const session = appAtomRegistry.get(sessionAtom);
    if (session._tag === "Failure") {
      appAtomRegistry.refresh(sessionAtom);
      continue;
    }
    if (!sessionHasScope(session, AuthWhatsAppReadScope)) continue;
    appAtomRegistry.refresh(serverEnvironment.whatsappAccount({ environmentId, input: {} }));
  }
}

export function WhatsAppScreen() {
  const [attempt, setAttempt] = useState(0);
  const resolution = useAtomValue(whatsappResolutionAtom);
  useCheckpointBinding(
    resolution.status === "ready" ? resolution.environmentId : null,
    resolution.status === "ready" && resolution.account.supportsChatSync
      ? resolution.account
      : null,
  );
  const gt = useGT();
  const navigation = useNavigation();
  const workspace = useWorkspaceTabControls();
  const insets = useSafeAreaInsets();
  const appliedDocumentId = useAppliedWhatsAppDocumentId();
  if (resolution.status === "inactive") return null;
  const updateBanner = (
    <PluginPendingUpdateBanner
      plugin="whatsapp"
      pluginLabel="WhatsApp"
      applyDocument={applyWhatsAppDocument}
      appliedUpdateId={appliedDocumentId}
      topInset={Platform.OS === "android" ? insets.top : 0}
    />
  );
  if (resolution.status !== "ready") {
    return (
      <View className="flex-1">
        {updateBanner}
        <View className="flex-1 items-center justify-center gap-3 p-4">
          <AppText className="text-xl font-t3-semibold">WhatsApp</AppText>
          {resolution.status === "empty" ? (
            <AppText>
              <T>No environments connected yet.</T>
            </AppText>
          ) : resolution.status === "forbidden" ? (
            <AppText>
              <T>WhatsApp access is required.</T>
            </AppText>
          ) : resolution.status === "unavailable" ? (
            <>
              <AppText>
                <T>WhatsApp is unavailable.</T>
              </AppText>
              <Button label={gt`Retry`} onPress={refreshWhatsAppAccounts} />
              <Button
                tone="text"
                label={gt`Check connection`}
                onPress={() => openSettings(navigation, "SettingsOpenWa")}
              />
            </>
          ) : (
            <AppActivityIndicator />
          )}
        </View>
      </View>
    );
  }
  return (
    <View
      className="flex-1"
      style={{
        paddingBottom:
          Platform.OS === "android" ? 0 : (workspace?.bottomClearance ?? insets.bottom),
      }}
    >
      {updateBanner}
      <WhatsAppInbox
        key={JSON.stringify([
          resolution.environmentId,
          resolution.account.sessionId,
          resolution.account.phone,
          attempt,
        ])}
        onRetry={() => setAttempt((value) => value + 1)}
        onCheckConnection={() => openSettings(navigation, "SettingsOpenWa")}
        environmentId={resolution.environmentId}
        account={resolution.account}
      />
    </View>
  );
}
