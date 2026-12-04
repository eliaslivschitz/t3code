import { useEffect, useState } from "react";
import { Button, View } from "react-native";
import { CommonActions, useNavigation } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts";
import {
  EnvironmentRegistry,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AtomRegistry } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { AppText } from "../../components/ui/AppText";
import { LoadingScreen } from "../../components/LoadingScreen";
import { appAtomRegistry } from "../../state/atom-registry";
import { connectionAtomRuntime } from "../../connection/runtime";
import { liteEnvironmentId, liteThreadId } from "./lite";
import {
  LiteConnectionError,
  liteConnectionErrorKey,
  type LiteConnectionErrorKey,
} from "./litePair";
import { describePlusConnection } from "./litePairClient";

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

async function connect(signal: AbortSignal) {
  const endpoint = await describePlusConnection(liteEnvironmentId);
  const environmentId = EnvironmentId.make(endpoint.environmentId);
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: endpoint.label,
    httpBaseUrl: endpoint.httpBaseUrl,
    wsBaseUrl: endpoint.httpBaseUrl.replace(/^http/, "ws"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        Effect.gen(function* () {
          const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
          yield* registry.reconcilePlatform([new PrimaryConnectionRegistration({ target })]);
          // An older Lite install can still have an independently paired entry if replacement failed.
          if (
            (yield* SubscriptionRef.get(registry.entries)).get(environmentId)?.target._tag !==
            "PrimaryConnectionTarget"
          ) {
            return yield* new LiteConnectionError({ code: "not_connected" });
          }
          const current = yield* registry.state(environmentId);
          if (current.phase === "backoff" || current.phase === "blocked")
            yield* registry.retryNow(environmentId);
          const settled = yield* registry.stateChanges(environmentId).pipe(
            Stream.filter((state) =>
              ["connected", "offline", "blocked", "backoff"].includes(state.phase),
            ),
            Stream.runHead,
          );
          if (!Option.isSome(settled) || settled.value.phase !== "connected")
            return yield* new LiteConnectionError({ code: "not_connected" });
        }).pipe(Effect.provide(context)),
      ),
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () => Effect.fail(new LiteConnectionError({ code: "timeout" })),
      }),
    ),
    { signal },
  );
}

export function LiteThreadEntry() {
  const gt = useGT();
  const navigation = useNavigation();
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<LiteConnectionErrorKey | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the signed Plus app owns the live connection used on each launch and retry
  useEffect(() => {
    const controller = new AbortController();
    void connect(controller.signal).then(
      () => {
        if (!controller.signal.aborted)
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
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setFailure(liteConnectionErrorKey(error));
      },
    );
    return () => controller.abort();
  }, [attempt, navigation]);

  if (!failure) return <LoadingScreen message={gt`Connecting…`} />;
  return (
    <View className="flex-1 justify-center gap-4 bg-screen px-6">
      <AppText className="text-foreground">{plusMessage(gt, failure)}</AppText>
      <Button
        title={gt`Try again`}
        onPress={() => {
          setFailure(null);
          setAttempt((n) => n + 1);
        }}
      />
    </View>
  );
}
