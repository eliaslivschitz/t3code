import type { ClientCapabilities } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";

export const primaryEnvironmentAuth: ClientCapabilities.PrimaryEnvironmentAuth["Service"] = {
  bearerToken: Effect.succeedNone,
};
