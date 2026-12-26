import { useCallback, useEffect, useState } from "react";
import { Button, TextInput, View } from "react-native";
import { CommonActions, useNavigation } from "@react-navigation/native";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import * as Linking from "expo-linking";
import { useGT } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";
import { LoadingScreen } from "../../components/LoadingScreen";
import { connectionAtomRuntime } from "../../connection/runtime";
import { isEmbeddedTailscaleAvailable } from "../../lib/native/tailnet";
import { appAtomRegistry } from "../../state/atom-registry";
import { liteThreadId } from "./lite";
import {
  liteConnectionErrorKey,
  parseLitePairingInput,
  type LiteConnectionErrorKey,
} from "./litePair";
import { ensureLiteSession, registerLitePairingLink } from "./litePairClient";

function plusMessage(gt: ReturnType<typeof useGT>, key: LiteConnectionErrorKey): string {
  switch (key) {
    case "plus_missing":
      return gt`Install T3Code+ on this phone and connect it, then try again.`;
    case "not_connected":
      return gt`Open T3Code+ and connect it, then try again.`;
    case "denied":
      return gt`T3Code+ refused the connection.`;
    case "timeout":
      return gt`T3Code+ did not answer. Open it and try again.`;
    case "failed":
      return gt`Could not connect through T3Code+.`;
  }
}

const sessionAtom = connectionAtomRuntime.atom(ensureLiteSession()).pipe(Atom.keepAlive);

export function LiteThreadEntry() {
  const gt = useGT();
  const navigation = useNavigation();
  const session = useAtomValue(sessionAtom);
  const retry = useAtomRefresh(sessionAtom);
  const [pairedEnvironmentId, setPairedEnvironmentId] = useState<string | null>(null);
  const [pairingInput, setPairingInput] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [showPairingInput, setShowPairingInput] = useState(false);
  const environmentId = pairedEnvironmentId ?? (session._tag === "Success" ? session.value : null);

  const pairWithLink = useCallback(
    async (raw: string) => {
      if (!parseLitePairingInput(raw)) {
        setPairingError(gt`Paste a valid pairing link.`);
        return;
      }
      setPairingBusy(true);
      setPairingError(null);
      try {
        const context = await Effect.runPromise(
          AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime),
        );
        const id = await Effect.runPromise(
          registerLitePairingLink(raw).pipe(Effect.provide(context)),
        );
        setPairedEnvironmentId(id);
      } catch {
        setPairingError(gt`Could not connect with that pairing link.`);
      } finally {
        setPairingBusy(false);
      }
    },
    [gt],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- open the native thread after the saved or newly registered session is available
  useEffect(() => {
    if (!environmentId) return;
    navigation.dispatch(
      CommonActions.reset({
        index: 0,
        routes: [{ name: "Thread", params: { environmentId, threadId: liteThreadId } }],
      }),
    );
  }, [environmentId, navigation]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- accept standalone t3code-lite://pair deep links
  useEffect(() => {
    const handle = (url: string | null) => {
      if (!url || !parseLitePairingInput(url)) return;
      void pairWithLink(url);
    };
    void Linking.getInitialURL()
      .then(handle)
      .catch(() => {});
    const subscription = Linking.addEventListener("url", ({ url }) => handle(url));
    return () => subscription.remove();
  }, [pairWithLink]);

  if (pairingBusy || (!pairedEnvironmentId && (session._tag !== "Failure" || session.waiting))) {
    return <LoadingScreen message={gt`Connecting…`} />;
  }
  const failure =
    session._tag === "Failure" ? liteConnectionErrorKey(Cause.squash(session.cause)) : "failed";
  return (
    <View className="flex-1 justify-center gap-4 bg-screen px-6">
      <AppText className="text-foreground">{plusMessage(gt, failure)}</AppText>
      <Button title={gt`Try again`} onPress={retry} />
      {showPairingInput ? (
        <View className="gap-2">
          <TextInput
            value={pairingInput}
            onChangeText={(text) => {
              setPairingInput(text);
              setPairingError(null);
            }}
            placeholder={gt`Paste pairing link`}
            autoCapitalize="none"
            autoCorrect={false}
            className="rounded-lg border border-border bg-card px-3 py-2 text-foreground"
          />
          {pairingError ? <AppText className="text-destructive">{pairingError}</AppText> : null}
          <Button
            title={gt`Connect with pairing link`}
            disabled={!pairingInput.trim()}
            onPress={() => void pairWithLink(pairingInput)}
          />
        </View>
      ) : (
        <Button title={gt`Use pairing link`} onPress={() => setShowPairingInput(true)} />
      )}
      {isEmbeddedTailscaleAvailable() ? (
        <Button title="Tailscale" onPress={() => navigation.navigate("Connections")} />
      ) : null}
    </View>
  );
}
