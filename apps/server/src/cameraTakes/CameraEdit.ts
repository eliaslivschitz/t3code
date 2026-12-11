import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { startCameraEdit } from "./edit/watch.ts";

/** The camera journal is tailed by this server. Nothing else has to stay running. */
export const layer = Layer.effectDiscard(Effect.sync(() => startCameraEdit()));
