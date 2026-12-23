import { useEffect } from "react";
import { Button, View } from "react-native";
import { CommonActions, useNavigation } from "@react-navigation/native";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";
import { LoadingScreen } from "../../components/LoadingScreen";
import { connectionAtomRuntime } from "../../connection/runtime";
import { isEmbeddedTailscaleAvailable } from "../../lib/native/tailnet";
import { liteThreadId } from "./lite";
import { liteConnectionErrorKey, type LiteConnectionErrorKey } from "./litePair";
import { ensureLiteSession } from "./litePairClient";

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
  const environmentId = session._tag === "Success" ? session.value : null;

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

  if (session._tag !== "Failure" || session.waiting)
    return <LoadingScreen message={gt`Connecting…`} />;
  const failure = liteConnectionErrorKey(Cause.squash(session.cause));
  return (
    <View className="flex-1 justify-center gap-4 bg-screen px-6">
      <AppText className="text-foreground">{plusMessage(gt, failure)}</AppText>
      <Button title={gt`Try again`} onPress={retry} />
      {isEmbeddedTailscaleAvailable() ? (
        <Button title="Tailscale" onPress={() => navigation.navigate("Connections")} />
      ) : null}
    </View>
  );
}
