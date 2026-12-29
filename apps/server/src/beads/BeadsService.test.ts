// oxlint-disable effecttsgo/node-builtin-import -- BeadsService tests with a fake `bd` child and fetch.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BeadsError, type BeadsBranchLink, type BeadsProjectTasks } from "@t3tools/contracts/beads";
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
  AUTO_CLOSE_SKIPPED,
  BeadsService,
  type BeadsHttpRequest,
  type BeadsMagicComposerTaskInput,
  beadsChildEnv,
  IDLE_STOP_MS,
  IDLE_SWEEP_INTERVAL,
  makeBeadsService,
  ownerOnlyTarget,
  toThreadIssues,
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

const isServe = (entry: Spawned) => entry.args[0] === "serve";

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
  options: {
    readonly dolt?: boolean;
    readonly modes?: Record<string, BeadsMode>;
    /** What `GET /issues` answers for a thread's metadata query. */
    readonly threadIssues?: ReadonlyArray<unknown>;
    /** Labels `GET /issues/<id>` answers with, by id. */
    readonly labels?: Record<string, ReadonlyArray<string>>;
    readonly details?: Record<string, Record<string, unknown>>;
    /** Text the nth `bd serve` (from 0) exits with instead of answering. */
    readonly serveFails?: (nth: number) => string | undefined;
    /** The beads `GET /issues` by status and `GET /issues:query` answer from. */
    readonly stored?: ReadonlyArray<{
      readonly id: string;
      readonly status: string;
      readonly closed_at?: string;
    }>;
    /** An answer of its own for a request, instead of the fake's. */
    readonly answer?: (path: string, url: URL) => Response | undefined;
  } = {},
) {
  const modes = new Map<string, BeadsMode>(Object.entries(options.modes ?? {}));
  /** Each root's `.beads/dolt/proxy.pid`, and every other running process by PID. */
  const proxyPids = new Map<string, number>();
  const processes = new Map<number, { commandLine: string; parentCommandLine: string | null }>();
  /** Each failing serve by its port: it refuses connections, then exits. */
  const failingPorts = new Map<number, FakeChild>();
  const changed: Array<() => boolean> = [];
  const issues = new Map<string, Array<Record<string, unknown>>>();
  const requests: Array<{
    readonly method: string;
    readonly path: string;
    readonly url: URL;
    readonly body: unknown;
  }> = [];
  let clock = 0;
  let nextPort = 41_000;
  const spawned: Array<Spawned> = [];
  const byPort = new Map<number, string>();
  let kills = 0;
  /** Spawns and kills in the order they happened. */
  const order: Array<string> = [];
  const record = (entry: string) => {
    order.push(entry);
    const waiting = changed.splice(0);
    changed.push(...waiting.filter((settle) => !settle()));
  };
  const killWaiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
  const deps: BeadsRuntimeDeps = {
    resolveBinary: (explicitPath) => (explicitPath === "" ? "C:\\tools\\bd.exe" : explicitPath),
    findDolt: () => ((options.dolt ?? true) ? "C:\\tools\\dolt.exe" : null),
    childPath: () => "C:\\tools",
    readMode: (root) => modes.get(root) ?? "none",
    readProxyPid: (root) => proxyPids.get(root) ?? null,
    processInfo: async (pid) => processes.get(pid) ?? null,
    freePort: async () => nextPort++,
    spawn: (binary, args, spawnOptions) => {
      const child = fakeChild();
      const port = args[0] === "serve" ? Number(args[2]?.split(":")[1]) : null;
      const failure =
        port === null ? undefined : options.serveFails?.(spawned.filter(isServe).length);
      if (port !== null) byPort.set(port, spawnOptions.cwd);
      spawned.push({ args, cwd: spawnOptions.cwd, port, child });
      if (args[0] === "serve" || args[0] === "dolt") record(args[0]);
      if (port !== null && failure !== undefined) {
        failingPorts.set(port, child);
        child.exit(1, failure);
      }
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
      record("kill");
      for (const waiter of killWaiters.filter((entry) => entry.count <= kills)) waiter.resolve();
    },
    killPid: async (pid) => {
      processes.delete(pid);
      record(`kill ${pid}`);
    },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const failing = failingPorts.get(Number(url.port));
      if (failing !== undefined) {
        if (failing.exitCode === null)
          await new Promise((resolve) => failing.once("exit", resolve));
        throw new Error("connect ECONNREFUSED");
      }
      const root = byPort.get(Number(url.port)) ?? "?";
      const mine = issues.get(root) ?? [];
      issues.set(root, mine);
      const method = init?.method ?? "GET";
      const path = url.pathname.replace("/v0/beads", "");
      requests.push({
        method,
        path,
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      const answered = options.answer?.(path, url);
      if (answered !== undefined) return answered;
      const { stored } = options;
      const single = /^\/issues\/([^/:]+)$/.exec(path)?.[1];
      if (stored && method === "GET" && single !== undefined) {
        const issue = stored.find((entry) => entry.id === decodeURIComponent(single));
        return issue
          ? json(issue)
          : json({ status: 404, title: "Not Found", detail: "no issue or wisp with that id" }, 404);
      }
      if (stored && method === "GET" && (path === "/issues" || path === "/issues:query")) {
        const limit = Number(url.searchParams.get("limit"));
        const statuses = url.searchParams.getAll("status");
        // Like bd 1.3.4: `id="..."` terms pick beads by id; `status=closed` alone, sorted by
        // `closed`, is the most recently closed.
        const ids = [...(url.searchParams.get("q") ?? "").matchAll(/id="([^"]+)"/g)].map(
          (match) => match[1],
        );
        const rows =
          path === "/issues"
            ? stored.filter((issue) => statuses.includes(issue.status))
            : ids.length > 0
              ? stored.filter((issue) => ids.includes(issue.id))
              : stored
                  .filter((issue) => issue.status === "closed")
                  .sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""));
        return json({ has_more: rows.length > limit, items: rows.slice(0, limit) });
      }
      if (path === "/issues" && url.searchParams.has("metadata_field")) {
        const fields = url.searchParams.getAll("metadata_field").map((field) => {
          const separator = field.indexOf("=");
          return [field.slice(0, separator), field.slice(separator + 1)] as const;
        });
        const rows = [...(options.threadIssues ?? []), ...mine].filter((issue) => {
          const metadata =
            typeof issue === "object" && issue !== null
              ? ((issue as Record<string, unknown>).metadata as Record<string, unknown> | undefined)
              : undefined;
          return fields.every(([key, value]) => metadata?.[key] === value);
        });
        const limit = Number(url.searchParams.get("limit"));
        return json({ has_more: rows.length > limit, items: rows.slice(0, limit) });
      }
      if (path === "/ready:count") return json({ total: mine.length });
      if (path === "/ready" || (path === "/issues" && method === "GET")) {
        return json({ has_more: false, items: mine.map((issue) => ({ ...issue, priority: 1 })) });
      }
      if (path === "/issues" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown> & { title: string };
        const issue = {
          ...body,
          id: `${root.split(/[\\/]/).at(-1)}-${mine.length + 1}`,
          issue_type: body.issue_type ?? "task",
          priority: body.priority ?? 2,
          status: "open",
          description: body.description ?? "",
          labels: body.labels ?? [],
          dependencies: body.dependencies ?? [],
          metadata: body.metadata ?? {},
        };
        mine.push(issue);
        return json(issue);
      }
      const labeled = /^\/issues\/([^/:]+)$/.exec(path)?.[1];
      if (method === "GET" && labeled !== undefined && options.labels?.[labeled] !== undefined) {
        // Like bd 1.3.4: the issue itself, with its labels at the top level.
        return json({
          id: labeled,
          title: labeled,
          labels: options.labels[labeled],
          ...options.details?.[labeled],
        });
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
    /** A process running under `pid`; with a root, that root's proxy.pid names it. */
    leave: (pid: number, commandLine: string, root?: string, parentCommandLine?: string) => {
      processes.set(pid, { commandLine, parentCommandLine: parentCommandLine ?? null });
      if (root !== undefined) proxyPids.set(root, pid);
    },
    running: (pid: number) => processes.has(pid),
    /** Resolves once `order` satisfies the check, for work that ends in the background. */
    reached: (check: (order: ReadonlyArray<string>) => boolean) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            const settle = () => {
              if (!check(order)) return false;
              resolve();
              return true;
            };
            if (!settle()) changed.push(settle);
          }),
      ),
    /** Every HTTP request `bd serve` got, in order. */
    requests: () => requests,
    serves: () => spawned.filter(isServe),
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
  devAssistantThreadId: null,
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
  beads: {
    readonly enabled: boolean;
    readonly binaryPath?: string;
    readonly agentsMayClose?: boolean;
    readonly magicComposerEnabled?: boolean;
  },
) =>
  Layer.effect(BeadsService, makeBeadsService(deps)).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "win32"),
        ServerSettings.layerTest({
          beads: {
            binaryPath: beads.binaryPath ?? "",
            enabled: beads.enabled,
            agentsMayClose: beads.agentsMayClose ?? true,
          },
          magicComposer: {
            enabled: beads.magicComposerEnabled ?? false,
            newThreadEnabled: beads.magicComposerEnabled ?? false,
          },
        }),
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
    expect(project).toMatchObject({
      state: "not-initialized",
      beadsDir: NodePath.join(ALPHA_ROOT, ".beads"),
    });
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
      beadsDir: NodePath.join(BETA_ROOT, ".beads"),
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

/** How `bd serve` starts its proxy child; Go quotes `--root` when the path has a space. */
const proxyLine = (root: string) =>
  `C:\\tools\\bd.exe db-proxy-child --root "${root}\\.beads\\dolt" --port 0 --idle-timeout -1ns --backend external --external-host 127.0.0.1 --external-port 62983`;

const frontsOtherUpstream = (root: string) =>
  `Error: bd serve: uow: get proxy endpoint: proxy at ${root}\\.beads\\dolt fronts upstream f4a4220dbd5b, not 178ec28fa9af\nError: exit code 1\n`;

it.effect("clears the proxy and Dolt a killed T3 left for a root before starting bd serve", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  fake.leave(777, proxyLine(ALPHA_ROOT), ALPHA_ROOT);
  return Effect.gen(function* () {
    expect((yield* (yield* BeadsService).projectStatus(alpha)).state).toBe("running");
    expect(fake.order).toEqual(["kill 777", "dolt", "serve"]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("kills a leftover proxy only when its PID is that root's bd db-proxy-child", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server", [BETA_ROOT]: "server" } });
  // Unquoted, in another case, and under a parent that is not bd.
  fake.leave(
    701,
    "c:\\tools\\bd.exe db-proxy-child --root c:\\REPOS\\alpha\\.beads\\dolt",
    ALPHA_ROOT,
    "C:\\Windows\\explorer.exe",
  );
  // Another database's proxy, in a folder whose name starts with beta's.
  fake.leave(702, proxyLine(`${BETA_ROOT}\\.beads\\dolt-copy`), BETA_ROOT);
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    yield* beads.projectStatus(alpha);
    yield* beads.projectStatus(beta);
    // Another T3's bd serve still runs on it.
    fake.leave(703, proxyLine(BETA_ROOT), BETA_ROOT, '"C:\\Program Files\\bd\\bd.exe" serve');
    yield* beads.restart(beta);
    // The proxy is gone and Windows gave its PID to something else.
    fake.leave(704, "C:\\Windows\\System32\\notepad.exe", BETA_ROOT);
    yield* beads.restart(beta);
    expect(fake.order.filter((entry) => entry.startsWith("kill "))).toEqual(["kill 701"]);
    expect([701, 702, 703, 704].map(fake.running)).toEqual([false, true, true, true]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("stops what a failed start left running instead of waiting for the next start", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    serveFails: () => {
      // On Windows a bd serve that exits leaves its proxy child and Dolt server running.
      fake.leave(801, proxyLine(ALPHA_ROOT), ALPHA_ROOT);
      return "Error: database is locked\n";
    },
  });
  return Effect.gen(function* () {
    const status = yield* (yield* BeadsService).projectStatus(alpha);
    expect(status).toMatchObject({ state: "failed", error: "Error: database is locked" });
    yield* fake.reached((order) => order.includes("kill 801"));
    expect(fake.order).toEqual(["serve", "dolt", "kill 801"]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("recovers once from a proxy that fronts another Dolt server", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server", [BETA_ROOT]: "server" },
    // alpha's first serve (0) meets such a proxy, its retry (1) does not; both of beta's (2, 3) do.
    serveFails: (nth) => {
      if (nth === 1 || nth > 3) return undefined;
      const root = nth === 0 ? ALPHA_ROOT : BETA_ROOT;
      fake.leave(900 + nth, proxyLine(root), root);
      return frontsOtherUpstream(root);
    },
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    expect((yield* beads.projectStatus(alpha)).state).toBe("running");
    expect(fake.order).toEqual(["serve", "kill 900", "dolt", "serve"]);

    const down = yield* beads.projectStatus(beta);
    expect(down.state).toBe("failed");
    expect(down.error).toContain("fronts upstream");
    yield* fake.reached((order) => order.includes("kill 903"));
    expect(fake.order.slice(4)).toEqual(["serve", "kill 902", "dolt", "serve", "dolt", "kill 903"]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("ends a proxy bd serve adopted, which its tree kill misses, when Beads stops", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* beads.projectStatus(alpha);
    fake.leave(950, proxyLine(ALPHA_ROOT), ALPHA_ROOT);
    yield* settings.updateSettings({ beads: { enabled: false } });
    expect((yield* beads.projectStatus(alpha)).state).toBe("off");
    yield* fake.reached((order) => order.includes("kill 950"));
    expect(fake.order).toEqual(["serve", "dolt", "kill", "kill 950"]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

/** A bead the way `bd serve` lists it, with the description and metadata a thread read needs. */
const issueRow = (fields: {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly priority?: number;
  readonly metadata?: Record<string, unknown>;
  readonly description?: string;
  readonly closed_at?: string;
  readonly updated_at?: string;
  readonly labels?: ReadonlyArray<string>;
}) => ({
  issue_type: "task",
  assignee: null,
  priority: 2,
  description: "",
  metadata: {},
  ...fields,
});

const threadId = ThreadId.make("thread:beads-owner");
const sourceMessageId = MessageId.make("message:beads-source");
const magicComposerInput = {
  projectId: alpha,
  threadId,
  messageId: sourceMessageId,
  title: "Fix the recording issue",
};
const createMagicComposerTask = (
  beads: BeadsService["Service"],
  input: BeadsMagicComposerTaskInput = magicComposerInput,
) =>
  beads.createMagicComposerTask === undefined
    ? Effect.die("The test Beads service does not support Magic Composer task creation.")
    : beads.createMagicComposerTask(input);
const bareMessageCreate = (title: string): BeadsHttpRequest => ({
  method: "POST",
  path: "/issues",
  dedupeMessageCreate: true,
  body: {
    actor: `t3:${threadId}`,
    title,
    issue_type: "task",
    priority: 2,
    metadata: { t3_thread: threadId, t3_message: sourceMessageId },
  },
});

it.effect("reads a thread's beads in one request, with no counts or project ready list", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    threadIssues: [
      issueRow({
        id: "app-a1",
        title: "Fix login",
        status: "in_progress",
        priority: 1,
        metadata: { t3_thread: threadId, t3_message: sourceMessageId },
      }),
    ],
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const status = yield* beads.projectStatus(alpha, threadId);
    expect(status).toMatchObject({ state: "running", counts: null, ready: [] });
    expect(status.thread).toEqual([
      {
        id: "app-a1",
        title: "Fix login",
        status: "in_progress",
        priority: 1,
        issueType: "task",
        assignee: null,
        sourceMessageId,
        ownerCloses: false,
        waitingOwner: false,
      },
    ]);
    // Not brief: brief rows drop the description, which can hold the source message.
    const reads = fake.requests().filter((request) => request.path === "/issues");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.method).toBe("GET");
    expect(reads[0]?.url.searchParams.getAll("metadata_field")).toEqual([`t3_thread=${threadId}`]);
    expect(reads[0]?.url.searchParams.getAll("status")).toEqual([
      "open",
      "in_progress",
      "blocked",
      "deferred",
      "closed",
    ]);
    expect(reads[0]?.url.searchParams.get("limit")).toBe("30");
    expect(reads[0]?.url.searchParams.has("brief")).toBe(false);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("creates one bounded, metadata-linked task for an approved Composer message", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const result = yield* createMagicComposerTask(beads, {
      ...magicComposerInput,
      title: `${"Fix the recording issue. ".repeat(10)}raw prompt must not be stored`,
    });
    expect(result.status).toBe("created");
    const created = fake.requests().find(({ method }) => method === "POST")?.body as {
      readonly title: string;
      readonly metadata: Record<string, unknown>;
    };
    expect(created.title).toHaveLength(120);
    expect(created.metadata).toEqual({
      t3_thread: threadId,
      t3_message: sourceMessageId,
      t3_magic_composer: "created",
    });
    expect(created).not.toHaveProperty("description");
    expect(fake.requests().filter(({ method }) => method === "POST")).toHaveLength(1);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("reuses a task created by the agent first for the same thread and message", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const agentIssue = yield* beads.request(alpha, bareMessageCreate("Agent wording"));
    const composer = yield* createMagicComposerTask(beads);
    expect(composer).toEqual({ status: "created", issueId: (agentIssue as { id: string }).id });
    expect(fake.requests().filter(({ method }) => method === "POST")).toHaveLength(1);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, magicComposerEnabled: true })));
});

it.effect("serializes concurrent Composer and bare agent creates for one source message", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const [composer, agent] = yield* Effect.all(
      [createMagicComposerTask(beads), beads.request(alpha, bareMessageCreate("Agent wording"))],
      { concurrency: "unbounded" },
    );
    expect(composer.status).toBe("created");
    expect(agent).toMatchObject({ id: composer.status === "created" ? composer.issueId : "" });
    expect(fake.requests().filter(({ method }) => method === "POST")).toHaveLength(1);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, magicComposerEnabled: true })));
});

it.effect("fails closed on incomplete message lookup and malformed created IDs", () => {
  let phase: "missing-items" | "malformed-create" = "missing-items";
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    answer: (path, url) => {
      if (path !== "/issues") return undefined;
      if (url.searchParams.has("metadata_field")) {
        return phase === "missing-items"
          ? json({ has_more: false })
          : json({ has_more: false, items: [] });
      }
      if (phase === "malformed-create") return json({ id: "x".repeat(129) });
      return undefined;
    },
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    expect(yield* createMagicComposerTask(beads)).toEqual({ status: "uncertain" });
    phase = "malformed-create";
    expect(yield* createMagicComposerTask(beads)).toEqual({ status: "uncertain" });
    expect(fake.requests().filter(({ method }) => method === "POST")).toHaveLength(1);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, magicComposerEnabled: true })));
});

it.effect("does not create a second task when a bare MCP lookup is paginated", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    answer: (path, url) =>
      path === "/issues" && url.searchParams.has("metadata_field")
        ? json({
            has_more: true,
            items: [
              issueRow({
                id: "automatic-task",
                title: "Existing automatic task",
                status: "open",
                metadata: {
                  t3_thread: threadId,
                  t3_message: sourceMessageId,
                  t3_magic_composer: "created",
                },
              }),
            ],
          })
        : undefined,
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const result = yield* Effect.result(beads.request(alpha, bareMessageCreate("Agent wording")));
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure._tag).toBe("BeadsError");
    expect(fake.requests().filter(({ method }) => method === "POST")).toHaveLength(0);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, magicComposerEnabled: true })));
});

it.effect(
  "reuses the auto-created root for a bare agent create, while explicit tasks remain distinct",
  () => {
    const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
    return Effect.gen(function* () {
      const beads = yield* BeadsService;
      const composer = yield* createMagicComposerTask(beads);
      const bare = yield* beads.request(alpha, bareMessageCreate("Different agent wording"));
      expect(bare).toMatchObject({ id: composer.status === "created" ? composer.issueId : "" });
      const explicit = yield* beads.request(alpha, {
        method: "POST",
        path: "/issues",
        body: {
          ...(bareMessageCreate("A separate requested task").body as Record<string, unknown>),
          priority: 1,
          labels: ["urgent"],
        },
      });
      expect(explicit).toHaveProperty("id");
      expect(fake.requests().filter(({ method }) => method === "POST")).toHaveLength(2);
    }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, magicComposerEnabled: true })));
  },
);

it.effect("keeps Composer task lookup off when Beads is disabled", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    expect(yield* createMagicComposerTask(beads)).toEqual({ status: "not-created" });
    expect(fake.requests()).toEqual([]);
    expect(fake.serves()).toEqual([]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: false, magicComposerEnabled: true })));
});

it.effect("does not initialize an unconfigured project for a Composer task", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "none" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    expect(yield* createMagicComposerTask(beads)).toEqual({ status: "not-created" });
    expect(fake.requests()).toEqual([]);
    expect(fake.serves()).toEqual([]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, magicComposerEnabled: true })));
});

it.effect("does no message lookup for a bare MCP create when Magic Composer is disabled", () => {
  const fake = fakeBeads({ modes: { [ALPHA_ROOT]: "server" } });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    yield* beads.request(alpha, bareMessageCreate("Agent wording"));
    expect(fake.requests().filter(({ method }) => method === "POST")).toHaveLength(1);
    expect(fake.requests().some(({ url }) => url.searchParams.has("metadata_field"))).toBe(false);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, magicComposerEnabled: false })));
});

it.effect("keeps the project's counts and ready list without a thread, and thread empty", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    threadIssues: [issueRow({ id: "app-a1", title: "Unused", status: "open" })],
  });
  return Effect.gen(function* () {
    yield* create(alpha, "alpha work");
    const status = yield* (yield* BeadsService).projectStatus(alpha);
    expect(status.counts).toEqual({ ready: 1, inProgress: 1 });
    expect(status.ready.map((issue) => issue.title)).toEqual(["alpha work"]);
    expect(status.thread).toEqual([]);
    expect(fake.requests().some((request) => request.url.searchParams.has("metadata_field"))).toBe(
      false,
    );
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it("lists a thread's beads in progress, open, blocked, deferred, then the newest five closed", () => {
  const row = (id: string, status: string, priority = 2, fields = {}) =>
    issueRow({ id, title: id, status, priority, ...fields });
  const closed = (id: string, day: number) =>
    row(id, "closed", 2, { closed_at: `2026-12-${String(day).padStart(2, "0")}T00:00:00Z` });
  const ids = toThreadIssues([
    closed("closed-1", 1),
    row("open-p2", "open", 2),
    row("progress-p3", "in_progress", 3),
    row("blocked-p0", "blocked", 0),
    row("deferred-p1", "deferred", 1),
    row("review", "review", 0),
    closed("closed-2", 2),
    row("open-p1", "open", 1),
    row("progress-p1", "in_progress", 1),
    closed("closed-3", 3),
    closed("closed-4", 4),
    closed("closed-5", 5),
    closed("closed-6", 6),
    // No closed_at: its updated_at stands in, and it is the newest.
    row("closed-updated", "closed", 2, { updated_at: "2026-12-08T00:00:00Z" }),
  ]).map((issue) => issue.id);
  expect(ids).toEqual([
    "progress-p1",
    "progress-p3",
    "open-p1",
    "open-p2",
    "blocked-p0",
    "deferred-p1",
    "closed-updated",
    "closed-6",
    "closed-5",
    "closed-4",
    "closed-3",
  ]);
});

it("names each bead's source message from its stamp, else its description's source_message line", () => {
  const stamped = MessageId.make("message:stamped");
  const written = MessageId.make("message:written");
  const issues = toThreadIssues([
    issueRow({
      id: "stamped",
      title: "Stamped",
      status: "open",
      metadata: { t3_message: stamped },
      description: "source_message: message:written",
    }),
    issueRow({
      id: "written",
      title: "Written",
      status: "open",
      description: "Check the logs.\nsource_message: message:written extra",
    }),
    issueRow({ id: "none", title: "None", status: "open", description: "No source here" }),
  ]);
  expect(issues.map((issue) => [issue.id, issue.sourceMessageId])).toEqual([
    ["stamped", stamped],
    ["written", written],
    ["none", null],
  ]);
});

it("gates only a close or the removal of owner-closes, on one issue", () => {
  const patch = (body: unknown) => ({ method: "PATCH" as const, path: "/issues/app-1", body });
  expect(ownerOnlyTarget({ method: "POST", path: "/issues/app-1:close" })).toBe("app-1");
  expect(ownerOnlyTarget(patch({ patch: { status: " Closed " } }))).toBe("app-1");
  // A custom status can count as done in bd, so only the working ones pass unchecked.
  expect(ownerOnlyTarget(patch({ patch: { status: "shipped" } }))).toBe("app-1");
  expect(ownerOnlyTarget(patch({ patch: { remove_labels: ["Owner-Closes"] } }))).toBe("app-1");
  expect(ownerOnlyTarget(patch({ patch: { status: "in_progress", remove_labels: ["x"] } }))).toBe(
    null,
  );
  expect(ownerOnlyTarget({ method: "POST", path: "/issues/app-1:reopen" })).toBe(null);
  expect(ownerOnlyTarget({ method: "POST", path: "/issues/app-1:claim" })).toBe(null);
  expect(ownerOnlyTarget({ method: "GET", path: "/issues/app-1" })).toBe(null);
});

it.effect("refuses an agent's close of an owner-closes bead; the owner changes it", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    labels: { "app-voice": ["Owner-Closes"], "app-fix": ["bug"], "app-wait": ["Waiting-Owner"] },
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const close = (id: string) =>
      beads.request(alpha, { method: "POST", path: `/issues/${id}:close`, body: {} });
    const refused = yield* close("app-voice").pipe(Effect.asVoid, Effect.flip);
    expect(refused.message).toContain("only the owner closes it");
    const unlabel = yield* beads
      .request(alpha, {
        method: "PATCH",
        path: "/issues/app-voice",
        body: { patch: { remove_labels: ["owner-closes"] } },
      })
      .pipe(Effect.asVoid, Effect.flip);
    expect(unlabel.message).toContain("only the owner closes it");
    // An issue the gate cannot read is refused, not let through.
    const unread = yield* close("app-unknown").pipe(Effect.asVoid, Effect.flip);
    expect(unread.message).toContain("Could not read app-unknown");
    const batch = yield* beads
      .request(alpha, { method: "POST", path: "/issues:batchClose", body: {} })
      .pipe(Effect.asVoid, Effect.flip);
    expect(batch.message).toContain("Batch changes");
    // Paths bd would decode or normalize into a gated route are refused before any lookup.
    for (const path of [
      "/x/../issues/app-voice:close",
      "/issues/./app-voice:close",
      "/issues/app-voice:close?x=1",
      "/issues/app-voice%3Aclose",
      "/issues%3AbatchClose",
      "/issues/app-voice:cl	ose",
      "/issues/app-voice:close ",
      "//issues/app-voice:close",
      "/issues/app-voice:close/",
      "/Issues/app-voice:close",
    ]) {
      const odd = yield* beads
        .request(alpha, { method: "POST", path, body: {} })
        .pipe(Effect.asVoid, Effect.flip);
      expect(odd.message).toContain("not available here");
    }
    yield* close("app-fix");
    yield* beads.ownerAction(alpha, "app-voice", "close");
    yield* beads.ownerAction(alpha, "app-voice", "reopen");
    yield* beads.ownerAction(alpha, "app-voice", "release");
    // Keeping a task open only drops its waiting label; one without it is left alone.
    yield* beads.ownerAction(alpha, "app-wait", "keep");
    yield* beads.ownerAction(alpha, "app-fix", "keep");
    const writes = fake
      .requests()
      .filter((request) => request.method !== "GET")
      .map((request) => `${request.method} ${request.path}`);
    const release = fake.requests().find((request) => request.method === "PATCH");
    expect(release?.body).toMatchObject({ patch: { remove_labels: ["Owner-Closes"] } });
    expect(writes).toEqual([
      "POST /issues/app-fix:close",
      "POST /issues/app-voice:close",
      "POST /issues/app-voice:reopen",
      "PATCH /issues/app-voice",
      "PATCH /issues/app-wait",
    ]);
    expect(fake.requests().filter((request) => request.method === "PATCH")[1]?.body).toMatchObject({
      patch: { remove_labels: ["Waiting-Owner"] },
    });
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("checks current ownership and blocking dependencies just before automatic close", () => {
  const issue = {
    status: "in_progress",
    assignee: "t3:other",
    dependencies: [
      { dependency_type: "blocks", status: "open" },
      { dependency_type: "related", status: "open" },
    ],
  };
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    labels: { task: [] },
    details: { task: issue },
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const close = beads.request(alpha, {
      method: "POST",
      path: "/issues/task:close",
      expectedAssignee: "t3:mine",
    });
    expect(yield* close).toBe(AUTO_CLOSE_SKIPPED);
    issue.dependencies[0]!.status = "closed";
    expect(yield* close).toBe(AUTO_CLOSE_SKIPPED);
    issue.assignee = "t3:mine";
    issue.dependencies[0]!.status = "in_progress";
    expect(yield* close).toBe(AUTO_CLOSE_SKIPPED);
    issue.dependencies[0]!.status = "closed";
    yield* close;
    expect(
      fake
        .requests()
        .filter((r) => r.method === "POST")
        .map((r) => r.path),
    ).toEqual(["/issues/task:close"]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("keeps agents from closing when the owner chose so, and nobody else", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    labels: { "app-fix": ["bug"] },
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const close = (byAgent: boolean) =>
      beads.request(alpha, { method: "POST", path: "/issues/app-fix:close", body: {}, byAgent });
    const refused = yield* close(true).pipe(Effect.asVoid, Effect.flip);
    expect(refused.message).toContain("does not let agents close");
    const patched = yield* beads
      .request(alpha, {
        method: "PATCH",
        path: "/issues/app-fix",
        body: { patch: { status: "closed" } },
        byAgent: true,
      })
      .pipe(Effect.asVoid, Effect.flip);
    expect(patched.message).toContain("does not let agents close");
    expect(fake.requests().filter((request) => request.method !== "GET")).toEqual([]);
    yield* close(false);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true, agentsMayClose: false })));
});

it("marks a thread's owner-closes beads", () => {
  const issues = toThreadIssues([
    issueRow({ id: "a", title: "a", status: "open", labels: ["owner-closes", "voice"] }),
    issueRow({ id: "b", title: "b", status: "open", labels: ["voice"] }),
  ]);
  expect(issues.map((issue) => [issue.id, issue.ownerCloses])).toEqual([
    ["a", true],
    ["b", false],
  ]);
});

const branchLink = (
  issueId: string,
  state: BeadsBranchLink["state"],
  linkedAt = "2026-12-14T00:00:00.000Z",
): BeadsBranchLink => ({
  issueId,
  branch: `feat/${issueId}`,
  state,
  abandonReason: null,
  linkedAt,
  linkedByThreadId: null,
});

const readFailed = () =>
  json({ status: 500, title: "Internal Server Error", detail: "read failed" }, 500);

const closedOn = (day: number) => `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`;

it.effect(
  "lists open beads by priority, the recently closed, and every closed bead a branch holds or abandoned",
  () => {
    const fake = fakeBeads({
      modes: { [ALPHA_ROOT]: "server" },
      stored: [
        issueRow({ id: "a-open", title: "open work", status: "open", priority: 1 }),
        issueRow({
          id: "a-busy",
          title: "busy work",
          status: "in_progress",
          priority: 3,
          labels: ["owner-closes"],
        }),
        // More beads closed since the held ones than the recent window takes.
        ...Array.from({ length: 21 }, (_, day) =>
          issueRow({
            id: `done-${day}`,
            title: `done ${day}`,
            status: "closed",
            closed_at: closedOn(day + 5),
          }),
        ),
        issueRow({ id: "held", title: "held", status: "closed", closed_at: closedOn(2) }),
        issueRow({ id: "dropped", title: "dropped", status: "closed", closed_at: closedOn(1) }),
      ],
    });
    return Effect.gen(function* () {
      const beads = yield* BeadsService;
      const tasks = yield* beads.projectTasks(
        alpha,
        Effect.succeed([
          { ...branchLink("held", "open"), branch: "feat/shared" },
          // Linked, then deleted from Beads.
          { ...branchLink("deleted", "open"), branch: "feat/shared" },
          branchLink("dropped", "abandoned"),
          branchLink("done-0", "merged"),
        ]),
      );
      expect(tasks.tasks.map((task) => task.id)).toEqual([
        "a-busy",
        "a-open",
        ...Array.from({ length: 20 }, (_, index) => `done-${20 - index}`),
        "held",
        "dropped",
      ]);
      expect(tasks.tasks[0]?.ownerCloses).toBe(true);
      expect(tasks).toMatchObject({ truncated: false, branchesError: null, closedError: null });
      expect(tasks.branches.map((link) => [link.issueId, link.branch])).toEqual([
        ["held", "feat/shared"],
        ["dropped", "feat/dropped"],
      ]);
      const reads = fake.requests().filter((request) => request.method === "GET");
      const open = reads.find((request) => request.path === "/issues");
      expect(open?.url.searchParams.getAll("status")).toEqual([
        "open",
        "in_progress",
        "blocked",
        "deferred",
      ]);
      expect(open?.url.searchParams.get("sort")).toBe("priority");
      expect(
        reads
          .filter((request) => request.path === "/issues:query")
          .map((request) => Object.fromEntries(request.url.searchParams)),
      ).toEqual([
        { q: "status=closed", sort: "closed", limit: "20" },
        {
          q: '(status=closed OR status!=closed) AND (id="held" OR id="deleted" OR id="dropped")',
          limit: "3",
        },
      ]);
      expect(reads.some((request) => request.path.startsWith("/issues/"))).toBe(false);

      const unread = yield* beads.projectTasks(
        alpha,
        Effect.fail(new BeadsError({ message: "git failed" })),
      );
      expect(unread).toMatchObject({ state: "running", branches: [], branchesError: "git failed" });
      expect(unread.tasks.map((task) => task.id).slice(0, 2)).toEqual(["a-busy", "a-open"]);
    }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
  },
);

it.effect(
  "reports a failed read instead of no tasks, and keeps the links it could not check",
  () => {
    let failing: "open" | "linked" = "open";
    const fake = fakeBeads({
      modes: { [ALPHA_ROOT]: "server" },
      stored: [issueRow({ id: "a-open", title: "open work", status: "open" })],
      answer: (path, url) =>
        (
          failing === "open"
            ? path === "/issues"
            : (url.searchParams.get("q") ?? "").includes('id="')
        )
          ? readFailed()
          : undefined,
    });
    const links = Effect.succeed([
      { ...branchLink("a-open", "open"), branch: "feat/shared" },
      { ...branchLink("held", "open"), branch: "feat/shared" },
    ]);
    return Effect.gen(function* () {
      const beads = yield* BeadsService;
      expect(yield* beads.projectTasks(alpha, links)).toMatchObject({
        state: "running",
        error: "Internal Server Error: read failed",
        tasks: [],
      });
      failing = "linked";
      const partial = yield* beads.projectTasks(alpha, links);
      expect(partial).toMatchObject({
        error: null,
        closedError: "Internal Server Error: read failed",
      });
      expect(partial.tasks.map((task) => task.id)).toEqual(["a-open"]);
      // Unread is not deleted: the shared branch still names the bead it holds.
      expect(partial.branches.map((link) => link.issueId)).toEqual(["a-open", "held"]);
    }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
  },
);

it.effect("never takes an answer it cannot trust for a deleted bead", () => {
  let phase: (path: string, url: URL) => Response | undefined = () => undefined;
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    stored: [
      issueRow({ id: "a-open", title: "open work", status: "open" }),
      issueRow({ id: "held", title: "held", status: "closed", closed_at: closedOn(2) }),
      issueRow({ id: "odd id", title: "odd", status: "closed", closed_at: closedOn(1) }),
    ],
    // No recent window, so every closed bead here comes from a lookup by id.
    answer: (path, url) =>
      phase(path, url) ??
      (url.searchParams.get("q") === "status=closed"
        ? json({ has_more: false, items: [] })
        : undefined),
  });
  const long = `long-${"x".repeat(2100)}`;
  const links = Effect.succeed(
    ["a-open", "held", "odd id", "gone id", long].map((issueId) => ({
      ...branchLink(issueId, "open"),
      branch: "feat/shared",
    })),
  );
  const holders = (tasks: BeadsProjectTasks) => tasks.branches.map((link) => link.issueId);
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    // An id a query term cannot carry, or too long for one, is read on its own: found, or
    // deleted on a 404.
    const whole = yield* beads.projectTasks(alpha, links);
    expect(whole.tasks.map((task) => task.id)).toEqual(["a-open", "held", "odd id"]);
    expect(holders(whole)).toEqual(["a-open", "held", "odd id"]);
    expect(whole.closedError).toBeNull();
    expect(
      fake
        .requests()
        .filter((request) => request.path.startsWith("/issues/"))
        .map((request) => decodeURIComponent(request.path))
        .sort(),
    ).toEqual(["/issues/gone id", `/issues/${long}`, "/issues/odd id"]);

    const lookup = (body: unknown) => (_path: string, url: URL) =>
      (url.searchParams.get("q") ?? "").includes('id="') ? json(body) : undefined;
    for (const [body, closedError] of [
      [{ has_more: true, items: [] }, "Beads answered only part of a lookup."],
      [{ items: [] }, "Beads did not say whether it answered all of a lookup."],
      [{ has_more: null, items: [] }, "Beads did not say whether it answered all of a lookup."],
    ] as const) {
      phase = lookup(body);
      const partial = yield* beads.projectTasks(alpha, links);
      expect(partial.closedError).toBe(closedError);
      expect(holders(partial)).toEqual(["a-open", "held", "odd id"]);
    }

    for (const body of [null, {}, { id: "other" }, { id: "odd id", status: "closed" }]) {
      phase = (path) => (path === "/issues/odd%20id" ? json(body) : undefined);
      const odd = yield* beads.projectTasks(alpha, links);
      expect(odd.closedError).toBe("Beads answered the lookup of odd id without it.");
      expect(holders(odd)).toEqual(["a-open", "held", "odd id"]);
    }

    phase = (path) => (path === "/issues/odd%20id" ? readFailed() : undefined);
    const unread = yield* beads.projectTasks(alpha, links);
    expect(unread.closedError).toBe("Internal Server Error: read failed");
    expect(holders(unread)).toEqual(["a-open", "held", "odd id"]);

    phase = (path) => (path === "/issues" ? json({ has_more: false }) : undefined);
    expect(yield* beads.projectTasks(alpha, links)).toMatchObject({
      error: "Beads answered without a list of issues.",
      tasks: [],
    });
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("lists a bead closed mid-read once, and names no deleted bead on a shown branch", () => {
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    stored: [
      issueRow({ id: "a-open", title: "open work", status: "open" }),
      issueRow({ id: "old", title: "old", status: "closed", closed_at: closedOn(1) }),
    ],
    // The closed read ran after a-open closed; the open read, before.
    answer: (_path, url) =>
      url.searchParams.get("q") === "status=closed"
        ? json({
            has_more: false,
            items: [
              issueRow({
                id: "a-open",
                title: "open work",
                status: "closed",
                closed_at: closedOn(3),
              }),
            ],
          })
        : undefined,
  });
  const shared = (issueId: string, state: BeadsBranchLink["state"]) => ({
    ...branchLink(issueId, state),
    branch: "feat/shared",
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const tasks = yield* beads.projectTasks(
      alpha,
      Effect.succeed([
        shared("a-open", "open"),
        shared("deleted", "merged"),
        shared("old", "merged"),
        branchLink("far", "merged"),
      ]),
    );
    expect(tasks.tasks.map((task) => [task.id, task.status])).toEqual([["a-open", "open"]]);
    // A merged link is read only to learn the bead still exists, so old closed work stays out.
    expect(tasks.branches.map((link) => link.issueId)).toEqual(["a-open", "old"]);
    expect(tasks.closedError).toBeNull();
    expect(
      fake
        .requests()
        .filter((request) => request.url.searchParams.get("q")?.includes('id="'))
        .map((request) => request.url.searchParams.get("q")),
    ).toEqual(['(status=closed OR status!=closed) AND (id="deleted" OR id="old")']);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});

it.effect("takes no lookup answer that names beads it did not ask for", () => {
  const ids = Array.from({ length: 51 }, (_, index) => `w-${index}`);
  const last = issueRow({ id: "w-50", title: "w-50", status: "closed", closed_at: closedOn(1) });
  const fake = fakeBeads({
    modes: { [ALPHA_ROOT]: "server" },
    stored: [issueRow({ id: "a-open", title: "open work", status: "open" })],
    // The first lookup answers with the second one's bead; the second answers whole and empty.
    answer: (_path, url) => {
      const q = url.searchParams.get("q") ?? "";
      if (q === "status=closed") return json({ has_more: false, items: [] });
      if (q.includes('id="w-0"')) return json({ has_more: false, items: [last] });
      if (q.includes('id="w-50"')) return json({ has_more: false, items: [] });
      return undefined;
    },
  });
  return Effect.gen(function* () {
    const beads = yield* BeadsService;
    const tasks = yield* beads.projectTasks(
      alpha,
      Effect.succeed(
        ["a-open", ...ids].map((issueId) => ({
          ...branchLink(issueId, "open"),
          branch: "feat/shared",
        })),
      ),
    );
    expect(tasks.closedError).toBe("Beads answered a lookup with rows that do not match it.");
    // w-50 is not taken from the wrong answer, so it lands in no lane; the right one deletes it.
    expect(tasks.tasks.map((task) => task.id)).toEqual(["a-open"]);
    // The wrong answer deletes none of the beads it was asked for.
    expect(tasks.branches.map((link) => link.issueId)).toEqual(["a-open", ...ids.slice(0, 50)]);
    const lookups = fake
      .requests()
      .filter((request) => request.url.searchParams.get("q")?.includes('id="'));
    expect(lookups.map((request) => request.url.searchParams.get("limit"))).toEqual(["50", "1"]);
  }).pipe(Effect.provide(layerFor(fake.deps, { enabled: true })));
});
