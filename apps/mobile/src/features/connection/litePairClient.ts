import { requireOptionalNativeModule } from "expo";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import type { ClientCapabilities } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";
import * as Schema from "effect/Schema";
import { LiteEndpoint, LiteHeaders, LiteSocket, type LiteRequest } from "./litePair";

interface LiteConnectionModule {
  requestConnection(request: string): Promise<string>;
}

async function request(request: LiteRequest) {
  const mod = requireOptionalNativeModule<LiteConnectionModule>("T3LiteConnection");
  if (!mod) throw new Error("plus_missing");
  return mod.requestConnection(JSON.stringify(request));
}

const decodeEndpoint = Schema.decodeUnknownSync(Schema.fromJsonString(LiteEndpoint));
const decodeSocket = Schema.decodeUnknownSync(Schema.fromJsonString(LiteSocket));
const decodeHeaders = Schema.decodeUnknownSync(Schema.fromJsonString(LiteHeaders));

export async function describePlusConnection(environmentId: string) {
  const endpoint = decodeEndpoint(await request({ environmentId, operation: "describe" }));
  if (endpoint.environmentId !== environmentId) throw new Error("not_connected");
  return endpoint;
}

const unavailable = () =>
  new ConnectionTransientError({
    reason: "remote-unavailable",
    detail: m(msg("Could not connect through T3Code+.")),
  });

export const primaryEnvironmentAuth: ClientCapabilities.PrimaryEnvironmentAuth["Service"] = {
  bearerToken: Effect.succeedNone,
  prepareConnection: (target) =>
    Effect.tryPromise({
      try: async () => {
        const environmentId = target.environmentId;
        const socket = decodeSocket(await request({ environmentId, operation: "socket" }));
        if (socket.environmentId !== environmentId) throw new Error("not_connected");
        return {
          environmentId,
          label: socket.label,
          httpBaseUrl: socket.httpBaseUrl,
          socketUrl: socket.socketUrl,
          target,
          httpAuthorization: {
            _tag: "Delegated" as const,
            headers: (method, url) =>
              Effect.tryPromise({
                try: async () =>
                  decodeHeaders(
                    await request({ environmentId, operation: "headers", method, url }),
                  ),
                catch: unavailable,
              }),
          },
        };
      },
      catch: unavailable,
    }),
};
