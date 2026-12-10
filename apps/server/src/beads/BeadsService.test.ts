// @effect-diagnostics nodeBuiltinImport:off globalFetch:off - BeadsService tests with a fake `bd` child and fetch.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { BeadsMode } from "./binary.ts";
import {
  BeadsService,
  beadsChildEnv,
  IDLE_STOP_MS,
  IDLE_SWEEP_INTERVAL,
  makeBeadsService,
  type BeadsRuntimeDeps,
} from "./BeadsService.ts";

type FakeChild = NodeChildProcess.ChildProcess & {
  readonly exit: (code: number, stderr?: string) => void;
  /** Already exited when spawn returns, so a stop finishes without waiting on a timer. */
  readonly exitNow: (code: number) => void;
  readonly wasKilled: () => boolean;
};

function fakeChild(): FakeChild {
  const emitter = new NodeEvents.EventEmitter();
  const stdout = new NodeStream.PassThrough();
  const stderr = new NodeStream.PassThrough();
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  let killed = false;
  return Object.defineProperties(
    Object.assign(emitter, {
      stdout,
      stderr,
      pid: 1234,
      kill: () => {
        killed = true;
        signalCode = "SIGTERM";
        emitter.emit("exit", null, "SIGTERM");
        return true;
      },
      exit: (code: number, text = "") => {
        if (text !== "") stderr.write(text);
        // Let the stream deliver the text before the exit handler reads it.
        setImmediate(() => {
          exitCode = code;
          emitter.emit("exit", code, null);
        });
      },
      exitNow: (code: number) => {
        exitCode = code;
      },
      wasKilled: () => killed,
    }),
    {
      exitCode: { get: () => exitCode },
      signalCode: { get: () => signalCode },
    },
  ) as unknown as FakeChild;
}

interface Spawned {
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly port: number | null;
  readonly child: FakeChild;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * A fake `bd`: `init` creates `.beads` in its working directory, and each `serve` answers from
 * the issues of the folder it was started in.
 */
function fakeBeads(
  options: { readonly dolt?: boolean; readonly modes?: Record<string, BeadsMode> } = {},
) {
  const modes = new Map<string, BeadsMode>(Object.entries(options.modes ?? {}));
  const issues = new Map<string, Array<{ id: string; title: string }>>();
  let clock = 0;
  let nextPort = 41_000;
  const spawned: Array<Spawned> = [];
  const byPort = new Map<number, string>();
  let kills = 0;
  /** Spawns and kills in the order they happened. */
  const order: Array<string> = [];
  const killWaiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
  const deps: BeadsRuntimeDeps = {
    resolveBinary: (explicitPath) => (explicitPath === "" ? "C:\\tools\\bd.exe" : explicitPath),
    findDolt: () => ((options.dolt ?? true) ? "C:\\tools\\dolt.exe" : null),
    childPath: () => "C:\\tools",
    readMode: (root) => modes.get(root) ?? "none",
    freePort: async () => nextPort++,
    spawn: (binary, args, spawnOptions) => {
      const child = fakeChild();
      const port = args[0] === "serve" ? Number(args[2]?.split(":")[1]) : null;
      if (port !== null) byPort.set(port, spawnOptions.cwd);
      spawned.push({ args, cwd: spawnOptions.cwd, port, child });
      if (args[0] === "serve" || args[0] === "dolt") order.push(args[0]);
      if (args[0] === "init") {
        modes.set(spawnOptions.cwd, "server");
        child.exit(0);
      }
      if (args[0] === "version") {
        const tool = binary.endsWith("dolt.exe") ? "dolt version 1.9.0" : "bd version 1.3.4 (abc)";
        child.stdout?.push(`${tool}\n`);
        child.exit(0);
      }
      if (args[0] === "dolt") child.exitNow(0);
      return child;
    },
    killTree: async (child) => {
      child.kill();
      kills += 1;
      order.push("kill");
      for (const waiter of killWaiters.filter((entry) => entry.count <= kills)) waiter.resolve();
    },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const root = byPort.get(Number(url.port)) ?? "?";
      const mine = issues.get(root) ?? [];
      issues.set(root, mine);
      const method = init?.method ?? "GET";
      const path = url.pathname.replace("/v0/beads", "");
      if (path === "/ready:count") return json({ total: mine.length });
      if (path === "/ready" || (path === "/issues" && method === "GET")) {
        return json({ has_more: false, items: mine.map((issue) => ({ ...issue, priority: 1 })) });
      }
      if (path === "/issues" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { title: string };
        const issue = { id: `${root.split(/[\\/]/).at(-1)}-${mine.length + 1}`, title: body.title };
        mine.push(issue);
        return json(issue);
      }
      if (path === "/issues/x-missing") {
        return json(
          { status: 404, title: "Not Found", code: "not_found", detail: "no issue with that id" },
          404,
        );
      }
      return json({ ok: true });
    },
    now: () => clock,
    wait: async () => undefined,
  };
  return {
    deps,
    spawned,
    order,
    serves: () => spawned.filter((entry) => entry.args[0] === "serve"),
    doltStops: () => spawned.filter((entry) => entry.args[0] === "dolt").map((entry) => entry.cwd),
    advance: (ms: number) => {
      clock += ms;
    },
    /** Stops end bd serve after `bd dolt stop` returns, so a test waits for the kill itself. */
    killed: (count: number) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            if (kills >= count) resolve();
            else killWaiters.push({ count, resolve });
          }),
      ),
  };
}

const alpha = ProjectId.make("project:alpha");
const beta = ProjectId.make("project:beta");
const alphaAgain = ProjectId.make("project:alpha-again");
const ALPHA_ROOT = "C:\\repos\\alpha";
const BETA_ROOT = "C:\\repos\\beta";

const row = (
  projectId: ProjectId,
  title: string,
  workspaceRoot: string,
): ProjectStore.ProjectRow => ({
  projectId,
  title,
  hasCustomTitle: false,
  workspaceRoot,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deletedAt: null,
});

const rows = new Map([
  [alpha, row(alpha, "alpha", ALPHA_ROOT)],
  [beta, row(beta, "beta", BETA_ROOT)],
  // The same folder, written the other way round.
  [alphaAgain, row(alphaAgain, "alpha (again)", "c:/Repos/Alpha/")],
]);

const layerFor = (
  deps: BeadsRuntimeDeps,
  beads: { readonly enabled: boolean; readonly binaryPath?: string },
) =>
  Layer.effect(BeadsService, makeBeadsService(deps)).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "win32"),
        ServerSettings.layerTest({ beads: { binaryPath: "", ...beads } }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-beads-test-" }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (projectId) => Effect.succeed(Option.fromNullishOr(rows.get(projectId))),
          list: () => Effect.succeed([...rows.values()]),
        }),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );

const create = (projectId: ProjectId, title: string) =>
  Effect.flatMap(BeadsService, (beads) =>
    beads.request(projectId, { method: "POST", path: "/issues", body: { title } }),
  );

it("never hands an inherited BEADS_DIR to bd", () => {
  const env = beadsChildEnv(
    { BEADS_DIR: "C:\\shared\\.beads", Beads_Db: "x.db", Path: "C:\\old", HOME: "C:\\me" },
    "C:\\tools;C:\\old",
  );
  expect(Object.keys(env).filter((key) => key.toUpperCase().startsWith("BEADS_"))).toEqual([]);
  expect(env).toMatchObject({ PATH: "C:\\tools;C:\\old", HOME: "C:\\me", BD_NON_INTERACTIVE: "1" });
  expect(Object.keys(env).filter((key) => key.toUpperCase() === "PATH")).toEqual(["PATH"]);
});

it.effect("stays off and starts nothing until Beads is turned on", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const status = yield* beads.status;
    expect(status.enabled).toBe(false);
    expect(status.projects.map((project) => project.state)).toEqual(["off", "off", "off"]);
    expect((yield* beads.projectStatus(alpha)).state).toBe("off");
    const failure = yield* beads
      .request(alpha, { method: "GET", path: "/ready" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(failure.message).toContain("Beads is off");
    expect(fake.spawned.filter((entry) => entry.args[0] !== "version")).toEqual([]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: false })));
});

it.effect("initializes nothing on its own; a project without .beads asks for Settings", () => {
  const fake = fakeBeads();
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const project = yield* beads.projectStatus(alpha);
    expect(project).toMatchObject({ state: "not-initialized", beadsDir: `${ALPHA_ROOT}\\.beads` });
    const failure = yield* beads
      .request(alpha, { method: "GET", path: "/ready" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(failure.message).toBe(
      'Project "alpha" has no Beads database yet. Create it in Settings → Beads.',
    );
    const status = yield* beads.status;
    expect(status.projects.find((entry) => entry.projectId === beta)).toEqual({
      projectId: beta,
      name: "beta",
      state: "not-initialized",
      error: null,
      beadsDir: `${BETA_ROOT}\\.beads`,
    });
    expect(fake.spawned.filter((entry) => entry.args[0] !== "version")).toEqual([]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("reads dolt's path and version without starting a server", () => {
  const fake = fakeBeads();
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    expect(yield* beads.dolt).toEqual({ path: "C:\\tools\\dolt.exe", version: "1.9.0" });
    expect(fake.spawned.map((entry) => entry.args)).toEqual([["version"]]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: false })));
});

it.effect("refuses to create a database without dolt, which bd serve needs", () => {
  const fake = fakeBeads({ dolt: false });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const failure = yield* Effect.flip(beads.initialize(alpha));
    expect(failure.message).toContain("`dolt` was not found");
    expect(fake.spawned).toEqual([]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("gives two projects two databases at their own roots, each with its own bd serve", () => {
  const fake = fakeBeads();
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const first = yield* beads.initialize(alpha);
    expect(first.state).toBe("running");
    // Only the project asked for; beta stays without a database.
    expect((yield* beads.projectStatus(beta)).state).toBe("not-initialized");
    yield* beads.initialize(beta);

    const inits = fake.spawned.filter((entry) => entry.args[0] === "init");
    expect(inits.map((entry) => entry.cwd)).toEqual([ALPHA_ROOT, BETA_ROOT]);
    expect(inits[0]?.args).toEqual([
      "init",
      "--server",
      "--non-interactive",
      "--skip-agents",
      "--skip-hooks",
      "--quiet",
    ]);

    yield* create(alpha, "alpha work");
    yield* create(beta, "beta work");
    const alphaStatus = yield* beads.projectStatus(alpha);
    const betaStatus = yield* beads.projectStatus(beta);
    expect(alphaStatus.ready.map((issue) => issue.title)).toEqual(["alpha work"]);
    expect(betaStatus.ready.map((issue) => issue.title)).toEqual(["beta work"]);
    expect(alphaStatus.counts).toEqual({ ready: 1, inProgress: 1 });

    expect(fake.serves().map((entry) => [entry.cwd, entry.args])).toEqual([
      [ALPHA_ROOT, ["serve", "--addr", "127.0.0.1:41000"]],
      [BETA_ROOT, ["serve", "--addr", "127.0.0.1:41001"]],
    ]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("shares one bd serve for one folder however its path is written", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server", "c:/Repos/Alpha/": "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    yield* create(alpha, "from alpha");
    const again = yield* beads.projectStatus(alphaAgain);
    expect(again.ready.map((issue) => issue.title)).toEqual(["from alpha"]);
    expect(fake.serves()).toHaveLength(1);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("names an embedded-mode .beads instead of failing to serve it", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "embedded" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const status = yield* beads.projectStatus(alpha);
    expect(status.state).toBe("embedded");
    expect(status.error).toContain("embedded Dolt");
    expect(status.error).toContain("bd init --server");
    const failure = yield* beads
      .request(alpha, { method: "GET", path: "/ready" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(failure.message).toContain("embedded Dolt");
    expect((yield* Effect.flip(beads.initialize(alpha))).message).toContain("embedded Dolt");
    expect(fake.spawned.filter((entry) => entry.args[0] !== "version")).toEqual([]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("reads bd's problem responses as one line", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const failure = yield* beads
      .request(alpha, { method: "GET", path: "/issues/x-missing" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(failure.message).toBe("Not Found: no issue with that id");
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("shows a dead bd serve, waits before retrying, then starts a new one", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    yield* beads.projectStatus(alpha);
    const serve = fake.serves()[0]!.child;
    // Listeners run in order, so the service has seen the exit once this resolves.
    const exited = new Promise((resolve) => serve.once("exit", resolve));
    serve.exit(1, "Error: dolt server went away\n");
    yield* Effect.promise(() => exited);

    const down = yield* beads.projectStatus(alpha);
    expect(down.state).toBe("failed");
    expect(down.error).toBe("Error: dolt server went away");
    expect(fake.serves()).toHaveLength(1);

    fake.advance(20_000);
    const back = yield* beads.projectStatus(alpha);
    expect(back.state).toBe("running");
    expect(fake.serves()).toHaveLength(2);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("stops a project's bd serve and Dolt after it sits idle", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server", [BETA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    yield* beads.projectStatus(alpha);
    fake.advance(IDLE_STOP_MS - 60_000);
    yield* beads.projectStatus(beta);
    fake.advance(60_000);
    yield* TestClock.adjust(IDLE_SWEEP_INTERVAL);
    yield* fake.killed(1);

    const [alphaServe, betaServe] = fake.serves();
    expect(alphaServe?.child.wasKilled()).toBe(true);
    expect(betaServe?.child.wasKilled()).toBe(false);
    expect(fake.doltStops()).toEqual([ALPHA_ROOT]);
    expect((yield* beads.status).projects.find((p) => p.projectId === alpha)?.state).toBe(
      "stopped",
    );

    expect((yield* beads.projectStatus(alpha)).state).toBe("running");
    expect(fake.serves()).toHaveLength(3);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("stops every bd serve when Beads is turned off or bd changes", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server", [BETA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* beads.projectStatus(alpha);
    yield* beads.projectStatus(beta);
    yield* settings.updateSettings({ beads: { enabled: false } });
    expect((yield* beads.projectStatus(alpha)).state).toBe("off");
    yield* fake.killed(2);
    expect(fake.serves().map((entry) => entry.child.wasKilled())).toEqual([true, true]);

    yield* settings.updateSettings({ beads: { enabled: true } });
    expect((yield* beads.projectStatus(alpha)).state).toBe("running");
    yield* settings.updateSettings({ beads: { binaryPath: "D:\\other\\bd.exe" } });
    yield* beads.status;
    yield* fake.killed(3);
    expect(fake.serves()[2]?.child.wasKilled()).toBe(true);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("starts a root's next bd serve only after its last one and Dolt have stopped", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* beads.projectStatus(alpha);
    yield* settings.updateSettings({ beads: { binaryPath: "D:\\other\\bd.exe" } });
    // The same call that notices the new `bd` stops the old serve and starts the next one.
    expect((yield* beads.projectStatus(alpha)).state).toBe("running");
    expect(fake.order).toEqual(["serve", "dolt", "kill", "serve"]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("stops every bd serve and Dolt when the server shuts down", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server", [BETA_ROOT]: "server" } });
  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const beads = yield* BeadsService;
      yield* beads.projectStatus(alpha);
      yield* beads.projectStatus(beta);
    }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
    expect(fake.serves().map((entry) => entry.child.wasKilled())).toEqual([true, true]);
    expect(fake.doltStops().toSorted()).toEqual([ALPHA_ROOT, BETA_ROOT]);
  });
});
