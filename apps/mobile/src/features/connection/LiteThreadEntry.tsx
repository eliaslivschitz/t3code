import { useEffect, useRef, useState } from "react";
import { Button, View } from "react-native";
import { CommonActions, useNavigation } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";
import { LoadingScreen } from "../../components/LoadingScreen";
import { useConnectionsReady, useWorkspaceEnvironments } from "../../state/workspace";
import { pairEnvironment } from "../../state/use-remote-environment-registry";
import { liteEnvironmentId, liteThreadId } from "./lite";
import { litePairErrorKey, type LitePairErrorKey } from "./litePair";
import { requestPlusPairing } from "./litePairClient";

type Failure =
  | { readonly kind: "plus"; readonly key: LitePairErrorKey }
  | { readonly kind: "pair"; readonly message: string };

function plusMessage(gt: ReturnType<typeof useGT>, key: LitePairErrorKey): string {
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

export function LiteThreadEntry() {
  const gt = useGT();
  const navigation = useNavigation();
  const ready = useConnectionsReady();
  const environments = useWorkspaceEnvironments();
  const saved = environments.some((environment) => environment.environmentId === liteEnvironmentId);
  const started = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  async function connect() {
    setFailure(null);
    if (!liteEnvironmentId || !liteThreadId) {
      setFailure({ kind: "plus", key: "failed" });
      return;
    }
    try {
      const url = await requestPlusPairing(liteEnvironmentId);
      const result = await pairEnvironment(url, EnvironmentId.make(liteEnvironmentId));
      if (!result.ok) {
        setFailure(
          result.error
            ? { kind: "pair", message: result.error }
            : { kind: "plus", key: "failed" },
        );
      }
    } catch (error) {
      setFailure({ kind: "plus", key: litePairErrorKey(error) });
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ask the installed T3Code+ once after the connection catalog loads
  useEffect(() => {
    if (!ready) return;
    if (!liteEnvironmentId || !liteThreadId) {
      setFailure({ kind: "plus", key: "failed" });
      return;
    }
    if (saved) {
      navigation.dispatch(
        CommonActions.reset({
          index: 0,
          routes: [
            {
              name: "Thread",
              params: { environmentId: liteEnvironmentId, threadId: liteThreadId },
            },
          ],
        }),
      );
    } else if (!started.current) {
      started.current = true;
      void connect();
    }
  }, [ready, saved, navigation]);

  if (!failure) return <LoadingScreen message={gt`Connecting…`} />;
  const message =
    failure.kind === "pair" && failure.message
      ? failure.message
      : plusMessage(gt, failure.kind === "plus" ? failure.key : "failed");
  return (
    <View className="flex-1 justify-center gap-4 bg-screen px-6">
      <AppText className="text-foreground">{message}</AppText>
      <Button title={gt`Try again`} onPress={() => void connect()} />
    </View>
  );
}
