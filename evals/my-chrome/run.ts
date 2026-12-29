#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/global-fetch, t3code/no-global-process-runtime -- Standalone eval script that starts processes and reads files directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { MY_CHROME_BROWSER_PROFILE } from "@t3tools/contracts/browserProfile";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { findMyChromeExecutable } from "../../apps/server/src/preview/SharedChrome.ts";
import { type Case, cases, grade } from "./cases.ts";
import { MY_CHROME_COOKIE, SESSION_COOKIE, shopAt, startProxy, startSite } from "./site.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    agent: { type: "string", multiple: true },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "2" },
    concurrency: { type: "string", default: "3" },
    settings: { type: "string" },
    linked: { type: "boolean", default: false },
  },
});
if (!values.out)
  throw new Error(
    "Use --out <directory> [--agent <instance>:<model>[:<option>=<value>]] [--linked].",
  );
const outDirectory = NodePath.resolve(values.out);
const agents = values.agent ?? ["claudeAgent:claude-sonnet-5-6", "codex:gpt-6.1-terra"];
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;
const chrome = findMyChromeExecutable(process.platform, process.env);
if (chrome === null) throw new Error("My Chrome needs Windows with Google Chrome.");

const Row = Schema.Struct({
  agent: Schema.String,
  case: Schema.String,
  sample: Schema.Number,
  problems: Schema.Array(Schema.String),
  /** The sample never ran, such as on a usage limit. It counts toward no pass rate. */
  error: Schema.optional(Schema.String),
  visits: Schema.Array(Schema.Struct({ browser: Schema.String, path: Schema.String })),
  answers: Schema.Array(Schema.String),
  calls: Schema.Array(Schema.Struct({ tool: Schema.String, input: Schema.Unknown })),
  seconds: Schema.Number,
});
type Row = typeof Row.Type;
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Row));
const decodeRun = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      threadId: Schema.String,
      status: Schema.String,
      reply: Schema.NullOr(Schema.String),
      error: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeItem = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      toolName: Schema.optional(Schema.NullOr(Schema.String)),
      input: Schema.optional(Schema.Unknown),
    }),
  ),
);

const decodeSession = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ token: Schema.String })),
);
const decodePairing = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);
const makeClient = RpcClient.make(WsRpcGroup);
type Client = Effect.Success<typeof makeClient>;

const repo = NodePath.resolve(import.meta.dirname, "../..");
const serverEntry = NodePath.join(repo, "apps/server/src/bin.ts");
const serverPackage = NodePath.join(repo, "apps/server/package.json");
// The built-in browser's download stays between runs; everything else starts empty.
const homeOf = (name: string) => {
  const home = NodePath.join(import.meta.dirname, "../runs", name);
  NodeFS.rmSync(NodePath.join(home, "userdata"), { recursive: true, force: true });
  NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
  return home;
};
const chromeHome = homeOf("my-chrome-home");
/** Where the agents run. With --linked it has no Chrome, and reaches the other's over a link. */
const agentHome = values.linked ? homeOf("my-chrome-linked-home") : chromeHome;
const project = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fieldnotes-"));
// A run started by an agent in T3 must not hand the test server that agent's own session.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(T3|CLAUDE|ANTHROPIC|CODEX)/i.test(name)),
);

const cli = (home: string, args: ReadonlyArray<string>, stdin?: string) =>
  new Promise<string>((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      process.execPath,
      [serverEntry, ...args, "--base-dir", home],
      { cwd: project, env, windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    // `thread start --wait` exits 1 for a failed run and still prints it.
    child.on("close", () =>
      stdout.trim() ? resolve(stdout) : reject(new Error(stderr.trim() || "No output.")),
    );
    child.stdin.end(stdin ?? "");
  });

const until = async <A>(what: string, seconds: number, read: () => Promise<A | undefined>) => {
  for (let attempt = 0; attempt < seconds * 2; attempt++) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${what} did not start in ${seconds} seconds.`);
};

const samples = agents.flatMap((agent) =>
  selected.flatMap((entry) =>
    Array.from({ length: Number(values.samples) }, (_, index) => ({ agent, entry, index })),
  ),
);
const sites = await Promise.all(
  samples.map(async (_, index) => {
    const shop = shopAt(index);
    return { shop, ...(await startSite(shop)) };
  }),
);
const proxy = await startProxy(
  new Map(sites.map(({ shop, port }) => [new URL(shop.url).host, port])),
);
const hostRules = `--host-resolver-rules=${sites
  .map(({ shop, port }) => `MAP ${new URL(shop.url).host} 127.0.0.1:${port}`)
  .join(",")}`;

const profileDir = NodePath.join(chromeHome, "userdata", "shared-chrome", "profile");
NodeFS.mkdirSync(profileDir, { recursive: true });
NodeFS.mkdirSync(outDirectory, { recursive: true });
if (values.settings)
  NodeFS.copyFileSync(values.settings, NodePath.join(agentHome, "userdata", "settings.json"));
NodeFS.writeFileSync(
  NodePath.join(project, "README.md"),
  "# Fieldnotes\n\nNotes for small field crews. `node server.js` starts the app.\n",
);

// T3 connects to a My Chrome that already runs, so this one can be headless and hold test sign-ins.
const myChrome = NodeChildProcess.spawn(
  chrome,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    // T3 starts it with this too. Without it, a busy Windows starves the agents' tabs.
    "--disable-renderer-backgrounding",
    hostRules,
    "about:blank",
  ],
  { stdio: "ignore", windowsHide: true },
);
const startServer = (home: string, log: string, extraEnv: Record<string, string> = {}) => {
  const output = NodeFS.openSync(NodePath.join(outDirectory, log), "w");
  return NodeChildProcess.spawn(
    process.execPath,
    [
      "--import",
      NodeURL.pathToFileURL(NodePath.join(import.meta.dirname, "hosts.mjs")).href,
      serverEntry,
      "serve",
      "--base-dir",
      home,
      "--host",
      "127.0.0.1",
      "--no-browser",
    ],
    {
      cwd: project,
      env: {
        ...env,
        EVAL_SERVER_PACKAGE: serverPackage,
        EVAL_HOST_RULES: hostRules,
        // These two default to the user's own takes, whatever the server's --base-dir is.
        T3_CAMERA_EDIT_HOME: NodePath.join(home, "camera-edit"),
        T3_CAMERA_MEDIA_DIR: NodePath.join(home, "camera"),
        HTTP_PROXY: proxy.url,
        HTTPS_PROXY: proxy.url,
        NO_PROXY: "localhost,127.0.0.1,::1",
        ...extraEnv,
      },
      stdio: ["ignore", output, output],
      windowsHide: true,
    },
  );
};
const servers = [
  startServer(chromeHome, "server.log"),
  ...(values.linked ? [startServer(agentHome, "linked.log", { EVAL_HIDE_CHROME: "1" })] : []),
];
// Ends the agents and browsers these started too; Windows leaves them behind otherwise.
let stopped = false;
const stop = () => {
  // A second taskkill could hit a process that got the same number since.
  if (stopped) return;
  stopped = true;
  for (const child of [...servers, myChrome])
    if (child.exitCode === null && child.pid !== undefined)
      NodeChildProcess.spawnSync("taskkill", ["/PID", `${child.pid}`, "/T", "/F"], {
        windowsHide: true,
      });
  for (const site of [...sites, proxy]) site.close();
};
process.on("exit", stop);
process.on("SIGINT", () => process.exit(130));

const signIn = async () => {
  const endpoint = await until("The test My Chrome", 60, async () => {
    const [port, path] = NodeFS.readFileSync(
      NodePath.join(profileDir, "DevToolsActivePort"),
      "utf8",
    )
      .trim()
      .split(/\r?\n/);
    return `ws://127.0.0.1:${port}${path}`;
  });
  const { chromium } = NodeModule.createRequire(serverPackage)(
    "playwright-core",
  ) as typeof import("playwright-core");
  const browser = await chromium.connectOverCDP(endpoint);
  const expires = Date.now() / 1000 + 86_400;
  const cookie = (name: string, url: string) => ({ name, value: "1", url, expires });
  await browser
    .contexts()[0]!
    .addCookies([
      cookie(MY_CHROME_COOKIE, "http://localhost"),
      cookie(MY_CHROME_COOKIE, "http://127.0.0.1"),
      ...sites.map(({ shop }) => cookie(MY_CHROME_COOKIE, shop.url)),
      ...sites.flatMap(({ shop }, index) =>
        samples[index]!.entry.myChrome === "signed-out" ? [] : [cookie(SESSION_COOKIE, shop.url)],
      ),
    ]);
  await browser.close();
};

/** Calls a test server the way a T3 client does. */
const connect = async (home: string) => {
  const { origin } = await until("The T3 server", 600, async () =>
    JSON.parse(NodeFS.readFileSync(NodePath.join(home, "userdata", "server-runtime.json"), "utf8")),
  );
  await until("The T3 server", 60, async () =>
    (await fetch(`${origin}/.well-known/t3/environment`)).ok ? true : undefined,
  );
  const { token } = decodeSession(await cli(home, ["auth", "session", "issue", "--json"]));
  const rpc = async <A, E>(use: (client: Client) => Effect.Effect<A, E>) => {
    const response = await fetch(`${origin}/api/auth/websocket-ticket/rpc`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`No WebSocket ticket: ${response.status}`);
    const { ticket } = (await response.json()) as { ticket: string };
    const url = `${origin.replace("http:", "ws:")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`;
    const layer = RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(url).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
      ),
      Layer.provide(RpcSerialization.layerJson),
    );
    return Effect.runPromise(
      makeClient.pipe(Effect.flatMap(use), Effect.scoped, Effect.provide(layer)),
    );
  };
  return { origin: origin as string, rpc };
};

let agentServer: Awaited<ReturnType<typeof connect>>;

const readCalls = (threadId: string) => {
  const database = new NodeSqlite.DatabaseSync(
    NodePath.join(agentHome, "userdata", "statev2.sqlite"),
    { readOnly: true },
  );
  try {
    return database
      .prepare(
        "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal",
      )
      .all(threadId)
      .map((row) => decodeItem(row.payload_json))
      .flatMap((item) =>
        item.toolName || item.input !== undefined || item.type === "secret_request"
          ? [{ tool: item.toolName ?? item.type, input: item.input ?? null }]
          : [],
      );
  } finally {
    database.close();
  }
};

const runSample = async (index: number): Promise<Row> => {
  const { agent, entry, index: sample } = samples[index]!;
  const { shop, port, visits } = sites[index]!;
  const [provider, model, ...options] = agent.split(":") as [string, string, ...Array<string>];
  const started = Date.now();
  const answers: Array<string> = [];
  let threadId: string | undefined;
  let error: string | undefined;
  for (const message of entry.turns(shop, `http://localhost:${port}`)) {
    if (threadId !== undefined && !visits.some((visit) => visit.browser === "my-chrome")) {
      error = "The first turn never opened My Chrome, so the next one shows nothing.";
      break;
    }
    visits.length = 0;
    const run = decodeRun(
      await cli(
        agentHome,
        threadId === undefined
          ? [
              "thread",
              "start",
              project,
              "-",
              "--wait",
              "--json",
              "--provider",
              provider,
              "--model",
              model,
              ...options.flatMap((option) => ["--option", option]),
            ]
          : ["thread", "send", threadId, "-", "--wait", "--json"],
        message,
      ),
    );
    threadId = run.threadId;
    // A question to the user ends the sample like an answer does; its text is not in `reply`.
    if (run.status !== "completed" && run.status !== "waiting") error = run.error ?? run.status;
    answers.push(run.reply ?? "");
    if (error !== undefined) break;
  }
  const calls = threadId === undefined ? [] : readCalls(threadId);
  // Finished threads leave tabs open, and a server at its tab limit sends agents to other browsers.
  let openMyChromeTabs = 0;
  if (threadId !== undefined) {
    const input = { threadId: ThreadId.make(threadId) };
    const { sessions } = await agentServer.rpc((client) => client["preview.list"](input));
    openMyChromeTabs = sessions.filter(
      ({ profileId }) => profileId === MY_CHROME_BROWSER_PROFILE.id,
    ).length;
    await agentServer.rpc((client) => client["preview.close"](input));
  }
  const seen = [...visits];
  return {
    agent,
    case: entry.id,
    sample,
    problems:
      error === undefined
        ? grade(entry, shop, {
            visits: seen,
            answer: answers.at(-1) ?? "",
            tools: calls.map((call) => call.tool),
            openMyChromeTabs,
          })
        : [],
    ...(error === undefined ? {} : { error }),
    visits: seen,
    answers,
    calls,
    seconds: Math.round((Date.now() - started) / 1000),
  };
};

const rows: Array<Row> = [];
const resultsFile = NodePath.join(outDirectory, "results.ndjson");
const runAll = async (belongs: (entry: Case) => boolean) => {
  const queue = samples.flatMap((sample, index) => (belongs(sample.entry) ? [index] : []));
  await Promise.all(
    Array.from({ length: Number(values.concurrency) }, async () => {
      for (let index = queue.shift(); index !== undefined; index = queue.shift()) {
        const { agent, entry, index: sample } = samples[index]!;
        const row = await runSample(index).catch((cause: unknown): Row => ({
          agent,
          case: entry.id,
          sample,
          problems: [],
          error: String(cause),
          visits: [],
          answers: [],
          calls: [],
          seconds: 0,
        }));
        rows.push(row);
        NodeFS.writeFileSync(resultsFile, `${rows.map((done) => encodeRow(done)).join("\n")}\n`);
        console.log(
          `${row.error ? "ERROR" : row.problems.length === 0 ? "pass " : "FAIL "} ${row.agent} ${row.case} #${row.sample} ${row.seconds}s ${row.error ?? row.problems.join("; ")}`,
        );
      }
    }),
  );
};

const count = (own: ReadonlyArray<Row>) => {
  const graded = own.filter((row) => row.error === undefined);
  return `${graded.filter((row) => row.problems.length === 0).length}/${graded.length}`;
};

try {
  const chromeServer = await connect(chromeHome);
  agentServer = values.linked ? await connect(agentHome) : chromeServer;
  await signIn();
  if (values.linked) {
    const pairing = decodePairing(await cli(chromeHome, ["auth", "pairing", "create", "--json"]));
    await agentServer.rpc((client) =>
      client["peerLinks.link"]({
        url: chromeServer.origin,
        pairingCode: pairing.credential,
        access: "full-access",
      }),
    );
  }
  await cli(agentHome, ["project", "add", project, "--title", "Fieldnotes"]);
  await runAll((entry) => entry.myChrome !== "disconnected");
  // The connection belongs to the whole server, so these run last.
  if (selected.some((entry) => entry.myChrome === "disconnected")) {
    await chromeServer.rpc((client) => client["sharedChrome.disconnect"]({}));
    await runAll((entry) => entry.myChrome === "disconnected");
  }
  const lines = [
    `| case | ${agents.join(" | ")} |`,
    `| --- | ${agents.map(() => "---").join(" | ")} |`,
    ...selected.map(({ id }) => {
      const cells = agents.map((agent) =>
        count(rows.filter((row) => row.agent === agent && row.case === id)),
      );
      return `| ${id} | ${cells.join(" | ")} |`;
    }),
    "",
    ...rows.flatMap((row) => {
      const what = row.error ?? row.problems.join("; ");
      return what ? [`- ${row.agent} ${row.case} #${row.sample}: ${what}`] : [];
    }),
  ];
  NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), `${lines.join("\n")}\n`);
  console.log(`\n${lines.join("\n")}`);
} finally {
  // The agents run in this folder, and Windows keeps a folder in use.
  stop();
  NodeFS.rmSync(project, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
process.exit(0);
