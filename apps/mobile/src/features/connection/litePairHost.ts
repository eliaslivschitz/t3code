import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  type AuthGrantScope,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { DeviceEventEmitter, NativeModules, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { authEnvironment } from "../../state/auth";
import { environmentSession } from "../../state/session";
import {
  fulfillLitePairRequest,
  parseLitePairRequest,
  watchPreparedBaseUrl,
  type LitePairResult,
} from "./litePair";

const LITE_SCOPES: ReadonlyArray<AuthGrantScope> = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
];
const CONNECT_WAIT_MS = 15_000;
const seen = new Set<number>();

interface LitePairNative {
  consumeLitePairRequest(): Promise<string | null>;
  completeLitePair(generation: number, pairingUrl: string): Promise<null>;
  failLitePair(generation: number, reason: string): Promise<null>;
}

function nativePair(): LitePairNative | null {
  if (Platform.OS !== "android") return null;
  const mod = NativeModules.T3PlusAndroidControl as LitePairNative | undefined;
  return typeof mod?.completeLitePair === "function" ? mod : null;
}

function preparedBaseUrl(environmentId: string): string | null {
  let id: EnvironmentId;
  try {
    id = EnvironmentId.make(environmentId);
  } catch {
    return null;
  }
  const url = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(id)),
  )?.httpBaseUrl.trim();
  return url ? url : null;
}

function waitForBaseUrl(environmentId: string): Promise<string | null> {
  let id: EnvironmentId;
  try {
    id = EnvironmentId.make(environmentId);
  } catch {
    return Promise.resolve(null);
  }
  const atom = environmentSession.preparedConnectionValueAtom(id);
  return watchPreparedBaseUrl(
    {
      get: () => preparedBaseUrl(environmentId),
      subscribe: (listener) =>
        appAtomRegistry.subscribe(atom, (value) => {
          const url = Option.getOrNull(value)?.httpBaseUrl.trim();
          listener(url ? url : null);
        }),
    },
    CONNECT_WAIT_MS,
  );
}

async function mintCredential(environmentId: string): Promise<string> {
  const result = await runAtomCommand(
    appAtomRegistry,
    authEnvironment.createPairingCredential,
    {
      environmentId: EnvironmentId.make(environmentId),
      input: {
        // Session name stored on the environment, shown in its access list.
        label: "T3 Lite",
        scopes: [...LITE_SCOPES],
      },
    },
    { reportFailure: false },
  );
  if (!AsyncResult.isSuccess(result)) throw new Error("mint_failed");
  return result.value.credential;
}

async function finish(
  mod: LitePairNative,
  generation: number,
  result: LitePairResult,
): Promise<void> {
  if (result.ok) await mod.completeLitePair(generation, result.url);
  else await mod.failLitePair(generation, result.reason);
}

function answer(raw: unknown): void {
  const request = parseLitePairRequest(raw);
  const mod = nativePair();
  if (!request || !mod || seen.has(request.generation)) return;
  seen.add(request.generation);
  void fulfillLitePairRequest(request, {
    baseUrl: waitForBaseUrl,
    mint: mintCredential,
    finish: (generation, result) => finish(mod, generation, result),
  });
}

export function installLitePairHost(): () => void {
  const mod = nativePair();
  if (!mod) return () => {};
  const subscription = DeviceEventEmitter.addListener("t3LitePairRequest", answer);
  void mod.consumeLitePairRequest().then(answer).catch(() => {});
  return () => subscription.remove();
}
