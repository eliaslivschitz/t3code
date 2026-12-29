import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PEER_LINK_PRESENCE_ROUTE } from "@t3tools/contracts/peerLink";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as LinkPresenceHttp from "./linkPresenceHttp.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as PeerPresence from "./PeerPresence.ts";

const phone = descriptorOf("environment-phone", "Phone");
const desktop = descriptorOf("environment-desktop", "Desktop", { linkPresence: true });

/** The environment linked to, with what its clients hear. */
const serveDesktop = Effect.gen(function* () {
  const context = yield* Layer.build(PeerPresence.layer);
  const peer = yield* servePeer(desktop, Layer.empty, LinkPresenceHttp.layer).pipe(
    Effect.provide(context),
  );
  const heard = yield* Queue.unbounded<EnvironmentId>();
  yield* Context.get(context, PeerPresence.PeerPresence).announced.pipe(
    Stream.runForEach((environmentId) => Queue.offer(heard, environmentId)),
    Effect.forkScoped({ startImmediately: true }),
  );
  return { ...peer, heard };
});

const publishReady = Effect.gen(function* () {
  const lifecycle = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  yield* lifecycle.publish({
    version: 1,
    type: "ready",
    payload: { at: "1970-01-01T00:00:00.000Z", environment: phone },
  });
});

it.effect("tells a linked environment that it is online, but not before it is ready", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveDesktop;
      const linking = yield* Layer.build(layerLinkingEnvironment(phone));
      yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), b, "read-only");
      yield* Ref.set(b.bearers, []);

      yield* Effect.gen(function* () {
        const announcing = yield* PeerPresence.announceOnline.pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        expect(yield* Ref.get(b.bearers)).toEqual([]);
        yield* publishReady;
        yield* Fiber.join(announcing);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linking),
            ServerLifecycleEvents.layer,
            FetchHttpClient.layer,
          ),
        ),
      );
      expect(yield* Queue.takeAll(b.heard)).toEqual([phone.environmentId]);
      expect(yield* Ref.get(b.bearers)).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("takes the news only from a link's own session, and only when it can read it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveDesktop;
      const links = Context.get(
        yield* Layer.build(layerLinkingEnvironment(phone)),
        PeerLinks.PeerLinks,
      );
      yield* linkTo(links, b);
      const { token } = yield* links.resolve(desktop.environmentId);
      const statusOf = (headers: Record<string, string>, body: unknown) =>
        HttpClient.execute(
          HttpClientRequest.post(`${b.url}${PEER_LINK_PRESENCE_ROUTE}`).pipe(
            HttpClientRequest.setHeaders(headers),
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        ).pipe(Effect.map((response) => response.status));
      const news = { environmentId: phone.environmentId };

      expect(yield* statusOf({}, news)).toBe(401);
      expect(yield* statusOf({ authorization: `Bearer ${token}` }, {})).toBe(400);
      expect(yield* Queue.size(b.heard)).toBe(0);
      expect(yield* statusOf({ authorization: `Bearer ${token}` }, news)).toBe(204);
      expect(yield* Queue.take(b.heard)).toBe(phone.environmentId);
    }),
  ).pipe(Effect.provide(Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer))),
);

interface Peer {
  /** Its answer to the announcement. Without one, the machine does not answer at all. */
  readonly status?: number;
  readonly linkPresence?: boolean;
}

/** Announces to linked `peers` over a network of the test's own, noting what each is asked. */
const announceTo = Effect.fn(function* (peers: Record<string, Peer>) {
  const asked: Array<string> = [];
  const network = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const id = url.hostname.replace(".test", "");
      const { status, linkPresence = true } = peers[id]!;
      const probe = url.pathname !== PEER_LINK_PRESENCE_ROUTE;
      asked.push(`${id} ${probe ? "probed" : "told"}`);
      return HttpClientResponse.fromWeb(
        request,
        probe && status !== undefined
          ? Response.json(descriptorOf(id, id, { linkPresence }))
          : new Response(null, { status: status ?? 503 }),
      );
    }),
  );
  const layerNetwork = Layer.succeed(HttpClient.HttpClient, network);
  const linking = yield* Layer.build(
    layerLinkingEnvironment(
      phone,
      undefined,
      undefined,
      undefined,
      Layer.merge(layerNetwork, NodeServices.layer),
    ),
  );
  const sql = Context.get(linking, SqlClient.SqlClient);
  yield* Context.get(linking, ServerSecretStore.ServerSecretStore).set(
    "link",
    new TextEncoder().encode("token"),
  );
  for (const id of Object.keys(peers)) {
    yield* sql`
      INSERT INTO peer_environment_links (
        environment_id, secret_name, label, urls_json, access, linked_at, expires_at, fenced
      ) VALUES (
        ${id}, 'link', ${id}, ${JSON.stringify([`https://${id}.test`])}, 'auto',
        '1970-01-01T00:00:00.000Z', '1970-02-01T00:00:00.000Z', 1
      )
    `;
  }
  const announcing = yield* publishReady.pipe(
    Effect.andThen(PeerPresence.announceOnline),
    Effect.provide(
      Layer.mergeAll(Layer.succeedContext(linking), ServerLifecycleEvents.layer, layerNetwork),
    ),
    Effect.forkScoped,
  );
  return {
    announcing,
    asked: (what: string) => asked.filter((entry) => entry === what).length,
  };
});

/** Moves the clock in steps, with real time between them for the stored token to be read. */
const advanceUntil = (done: () => boolean) =>
  TestClock.adjust("2 seconds").pipe(
    Effect.andThen(TestClock.withLive(Effect.sleep("2 millis"))),
    Effect.repeat({ until: () => done(), times: 600 }),
  );

it.effect("keeps trying a peer that does not answer for about five minutes, then gives up", () =>
  Effect.gen(function* () {
    const peers: Record<string, Peer> = { gone: {}, waking: {}, busy: { status: 503 } };
    const { announcing, asked } = yield* announceTo(peers);
    yield* advanceUntil(() => asked("waking probed") >= 2);
    peers.waking = { status: 204 };
    yield* advanceUntil(() => asked("waking told") === 1);
    expect(yield* Clock.currentTimeMillis).toBeLessThan(30_000);

    yield* advanceUntil(() => announcing.pollUnsafe() !== undefined);
    yield* Fiber.join(announcing);
    const seconds = (yield* Clock.currentTimeMillis) / 1000;
    expect(seconds).toBeGreaterThan(240);
    expect(seconds).toBeLessThan(330);
    expect(asked("busy told")).toBe(8);
    // Each try asks a silent address twice.
    expect(asked("gone probed")).toBe(16);
    expect(asked("gone told")).toBe(0);
    expect(asked("waking told")).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("sends an older peer nothing, and takes a refusal as final", () =>
  Effect.gen(function* () {
    const { announcing, asked } = yield* announceTo({
      older: { status: 204, linkPresence: false },
      refusing: { status: 403 },
    });
    yield* Fiber.join(announcing);
    expect(asked("older probed")).toBe(1);
    expect(asked("older told")).toBe(0);
    expect(asked("refusing told")).toBe(1);
  }).pipe(Effect.scoped),
);
