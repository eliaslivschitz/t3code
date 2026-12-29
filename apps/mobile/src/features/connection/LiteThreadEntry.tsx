import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CommonActions, useNavigation } from "@react-navigation/native";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Linking from "expo-linking";
import { useGT } from "gt-react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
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

// Validate the saved session while the Lite splash and navigation are mounting.
export const warmLiteSession = () => appAtomRegistry.mount(sessionAtom);

export function LiteThreadEntry() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const session = useAtomValue(sessionAtom);
  const retry = useAtomRefresh(sessionAtom);
  const [pairedEnvironmentId, setPairedEnvironmentId] = useState<string | null>(null);
  const [pairingInput, setPairingInput] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const pairing = useRef(false);
  const incomingLink = useRef<string | null>(null);
  const initialLinkRead = useRef(false);
  const canPair = !pairedEnvironmentId && session._tag === "Failure" && !session.waiting;
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [showPairingInput, setShowPairingInput] = useState(false);
  const environmentId = pairedEnvironmentId ?? (session._tag === "Success" ? session.value : null);

  const pairWithLink = useCallback(
    async (raw: string) => {
      if (!canPair || pairing.current) return;
      if (!parseLitePairingInput(raw)) {
        setPairingError(gt`Paste a valid pairing link.`);
        return;
      }
      pairing.current = true;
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
        pairing.current = false;
        setShowPairingInput(true);
        setPairingError(gt`Could not connect with that pairing link.`);
      }
      setPairingBusy(false);
    },
    [canPair, gt],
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
    let active = true;
    const handle = (url: string | null) => {
      if (!active || pairing.current || !url || !parseLitePairingInput(url)) return;
      initialLinkRead.current = true;
      // Keep a warm link while Plus answers. Never replace a working session.
      incomingLink.current = canPair ? null : url;
      if (canPair) void pairWithLink(url);
    };
    const subscription = Linking.addEventListener("url", ({ url }) => handle(url));
    if (canPair) {
      void Linking.getInitialURL()
        .then((url) => handle(incomingLink.current ?? (initialLinkRead.current ? null : url)))
        .catch(() => handle(incomingLink.current));
    }
    return () => {
      active = false;
      subscription.remove();
    };
  }, [canPair, pairWithLink]);

  const padding = {
    paddingTop: insets.top + 16,
    paddingBottom: insets.bottom + 16,
    paddingLeft: insets.left + 24,
    paddingRight: insets.right + 24,
  };
  if (pairingBusy || !canPair) {
    return (
      <ScreenScrollView
        className="flex-1 bg-screen"
        contentContainerClassName="flex-grow items-center justify-center gap-3"
        contentContainerStyle={padding}
      >
        <SymbolView name="robot" size={36} tintColorClassName="accent-primary" type="monochrome" />
        <AppText className="text-center font-t3-semibold text-xl text-foreground">{gt`T3 Assistant`}</AppText>
        <View className="max-w-full flex-row items-center gap-2">
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
          <AppText
            accessibilityLiveRegion="polite"
            className="shrink text-center text-foreground-muted"
          >{gt`Connecting…`}</AppText>
        </View>
      </ScreenScrollView>
    );
  }
  const failure =
    session._tag === "Failure" ? liteConnectionErrorKey(Cause.squash(session.cause)) : "failed";
  const pairingLabel = gt`Paste pairing link`;
  return (
    <ScreenScrollView
      className="flex-1 bg-screen"
      contentContainerClassName="flex-grow items-center justify-center"
      contentContainerStyle={padding}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      <View className="w-full max-w-[448px] gap-4">
        <AppText accessibilityLiveRegion="polite" className="text-center text-foreground">
          {plusMessage(gt, failure)}
        </AppText>
        <Button fullWidth tone="primary" label={gt`Try again`} onPress={retry} />
        {showPairingInput ? (
          <View className="gap-2">
            <AppTextInput
              accessibilityLabel={pairingLabel}
              value={pairingInput}
              onChangeText={(text) => {
                setPairingInput(text);
                setPairingError(null);
              }}
              placeholder={pairingLabel}
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
            />
            {pairingError ? (
              <AppText accessibilityLiveRegion="polite" className="text-danger-foreground">
                {pairingError}
              </AppText>
            ) : null}
            <Button
              fullWidth
              label={gt`Connect with pairing link`}
              disabled={!pairingInput.trim()}
              onPress={() => void pairWithLink(pairingInput)}
            />
          </View>
        ) : (
          <Button
            fullWidth
            label={gt`Use pairing link`}
            onPress={() => setShowPairingInput(true)}
          />
        )}
        {isEmbeddedTailscaleAvailable() ? (
          <Button fullWidth label="Tailscale" onPress={() => navigation.navigate("Connections")} />
        ) : null}
      </View>
    </ScreenScrollView>
  );
}
