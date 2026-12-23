// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console, effecttsgo/global-date -- one tail of the camera journal, run in a child of this server.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { runSteps } from "./automatic.ts";
import { isSettled, shouldProcess } from "./pipeline.ts";
import { parseJournalTake, readSidecar, type JournalTake } from "./sidecar.ts";

const home =
  process.env.T3_CAMERA_EDIT_HOME || NodePath.join(NodeOS.homedir(), ".t3", "camera-edit");
const mediaRoot =
  process.env.T3_CAMERA_MEDIA_DIR || NodePath.join(NodeOS.homedir(), "Videos", "T3 Camera");

const workerId = NodeCrypto.randomUUID();

let tickStartedAt: number | null = null;
let lastError: string | null = null;
let statusWrite = Promise.resolve();

/** Child-process entry. A second editor leaves the journal to the one that already holds the lock. */
export async function runCameraEditWorker(): Promise<void> {
  try {
    if (!(await run())) return;
  } catch (error) {
    const message = error instanceof Error ? error.message : "camera edit did not start";
    console.error(`[camera-edit] ${message}`);
    process.exitCode = 1;
    return;
  }
  // run() returns after installing the tail; stay up until the server stops this process.
  await new Promise(() => undefined);
}

async function run(): Promise<boolean> {
  await NodeFSP.mkdir(home, { recursive: true });
  if (
    !holdLock(NodePath.join(home, "watch.sqlite")) ||
    !(await takeLock(NodePath.join(home, "watch.lock")))
  ) {
    console.error("[camera-edit] already running");
    return false;
  }
  await writeStatus();
  await ensureOffset();
  console.log("[camera-edit] listening");
  const firstTick = tick();
  setInterval(() => {
    void writeStatus();
  }, 15_000);
  await firstTick;
  setInterval(() => {
    void tick().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "camera edit tick failed";
      console.error(`[camera-edit] ${message}`);
    });
  }, 5_000);
  return true;
}

// A retry holds the cursor, while later videos can still finish independently.
async function tick(): Promise<void> {
  if (tickStartedAt !== null) return;
  tickStartedAt = Date.now();
  try {
    const offsetFile = NodePath.join(home, "journal.offset");
    let advance = true;
    for (const line of await pendingLines()) {
      if (line.take && !(await editTake(line.take))) advance = false;
      if (advance) await NodeFSP.writeFile(offsetFile, String(line.end));
    }
    lastError = null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "camera edit tick failed";
    console.error(`[camera-edit] ${message}`);
    lastError = message;
  } finally {
    tickStartedAt = null;
    await writeStatus();
  }
}

async function editTake(take: JournalTake): Promise<boolean> {
  const sidecar = await readSidecar(take.path);
  if (!shouldProcess(sidecar, take.steps, workerId)) return isSettled(sidecar, take.steps);
  return isSettled(await runSteps(take, workerId), take.steps);
}

async function ensureOffset(): Promise<void> {
  const offsetFile = NodePath.join(home, "journal.offset");
  try {
    await NodeFSP.access(offsetFile);
    return;
  } catch {
    // First launch.
  }
  const offset = 0;
  await NodeFSP.writeFile(offsetFile, String(offset));
}

interface PendingLine {
  readonly take: JournalTake | null;
  readonly end: number;
}

async function pendingLines(): Promise<Array<PendingLine>> {
  const journal = NodePath.join(mediaRoot, "journal.jsonl");
  let size = 0;
  try {
    size = (await NodeFSP.stat(journal)).size;
  } catch {
    return [];
  }
  let offset = 0;
  try {
    offset = Number(await NodeFSP.readFile(NodePath.join(home, "journal.offset"), "utf8"));
    if (!Number.isFinite(offset) || offset < 0) offset = 0;
  } catch {
    offset = 0;
  }
  if (offset > size) offset = 0;
  const handle = await NodeFSP.open(journal, "r");
  try {
    const length = size - offset;
    if (length === 0) return [];
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, offset);
    const newline = buffer.lastIndexOf(0x0a);
    if (newline < 0) return [];
    const complete = buffer.subarray(0, newline + 1);
    const lines: Array<PendingLine> = [];
    let start = 0;
    while (start < complete.length) {
      const breakAt = complete.indexOf(0x0a, start);
      if (breakAt < 0) break;
      lines.push({
        take: parseJournalTake(complete.subarray(start, breakAt).toString("utf8")),
        end: offset + breakAt + 1,
      });
      start = breakAt + 1;
    }
    return lines;
  } finally {
    await handle.close();
  }
}

/** Two workers that start together both find a pid file free. Only one gets this lock. */
function holdLock(file: string): boolean {
  const database = new NodeSqlite.DatabaseSync(file);
  try {
    database.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    database.close();
    const busy = error instanceof Error && "errcode" in error && error.errcode === 5;
    if (!busy) throw error;
    return false;
  }
  // Open until this process ends. The system frees the lock with it, also after a crash.
  process.once("exit", () => database.close());
  return true;
}

/** The pid file, for a worker of an older version, which knows no other lock. */
async function takeLock(file: string): Promise<boolean> {
  try {
    const pid = Number(await NodeFSP.readFile(file, "utf8"));
    if (Number.isFinite(pid) && pid > 0 && (await watcherIsAlive(pid))) return false;
  } catch {
    // No lock yet.
  }
  await NodeFSP.writeFile(file, String(process.pid));
  return true;
}

async function watcherIsAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const status = JSON.parse(
      await NodeFSP.readFile(NodePath.join(home, "status.json"), "utf8"),
    ) as {
      pid?: unknown;
      at?: unknown;
    };
    return status.pid === pid && typeof status.at === "number" && Date.now() - status.at < 45_000;
  } catch {
    return false;
  }
}

function writeStatus(): Promise<void> {
  // A heartbeat queued before a failed tick must never overwrite its result.
  statusWrite = statusWrite.then(persistStatus);
  return statusWrite;
}

async function persistStatus(): Promise<void> {
  const body = {
    phase: lastError === null ? "up" : "error",
    tickStartedAt,
    pid: process.pid,
    at: Date.now(),
    ...(lastError === null ? {} : { error: lastError }),
  };
  const file = NodePath.join(home, "status.json");
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await NodeFSP.mkdir(home, { recursive: true });
    await NodeFSP.writeFile(tmp, `${JSON.stringify(body)}\n`);
    await NodeFSP.rename(tmp, file);
  } catch (writeError) {
    await NodeFSP.rm(tmp, { force: true }).catch(() => undefined);
    const message = writeError instanceof Error ? writeError.message : "status write failed";
    console.error(`[camera-edit] ${message}`);
  }
}
