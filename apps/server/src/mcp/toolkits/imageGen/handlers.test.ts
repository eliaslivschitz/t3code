import { describe, expect, it } from "@effect/vitest";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AndroidUpdateMailboxRepository from "../../../persistence/AndroidUpdateMailboxRepository.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import { selectImageGenPhone } from "./handlers.ts";

const brokerLayer = PhoneBridgeBroker.layer.pipe(
  Layer.provideMerge(AndroidUpdateMailboxRepository.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
);

describe("imageGen handlers", () => {
  it.effect("selectImageGenPhone refuses when no capable T3Code+ phone is connected", () =>
    Effect.gen(function* () {
      const failure = yield* selectImageGenPhone(undefined).pipe(Effect.flip);
      expect(failure).toBeInstanceOf(OrchestratorMcpFailure);
      expect(failure).toMatchObject({ code: "invalid_request" });
    }).pipe(Effect.provide(brokerLayer)),
  );
});
