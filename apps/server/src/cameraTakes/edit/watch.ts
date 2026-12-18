// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console, effecttsgo/global-date -- one tail of the camera journal, owned by this server process.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { planGroup } from "./join.ts";
import { groupSidecar, isSettled, processEdit, processTake, shouldProcess } from "./pipeline.ts";
import { parseJournalTake, readSidecar, type JournalTake } from "./sidecar.ts";

const home =
  process.env.T3_CAMERA_EDIT_HOME || NodePath.join(NodeOS.homedir(), ".t3", "camera-edit");
const mediaRoot =
  process.env.T3_CAMERA_MEDIA_DIR || NodePath.join(NodeOS.homedir(), "Videos", "T3 Camera");

let ticking = false;
let statusWrites = 0;

/** Starts the tail. A second server leaves it to the one that already holds the lock. */
export function startCameraEdit(): void {
  void run().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "camera edit did not start";
    console.error(`[camera-edit] ${message}`);
  });
}

async function run(): Promise<void> {
  await NodeFSP.mkdir(home, { recursive: true });
  if (!(await takeLock(NodePath.join(home, "watch.lock")))) {
    console.error("[camera-edit] already running");
    return;
  }
  await ensureOffset();
  console.log("[camera-edit] listening");
  await tick();
  setInterval(() => {
    void tick();
  }, 5_000);
  setInterval(() => {
    void writeStatus("up");
  }, 15_000);
}

/**
 * The offset only moves past settled lines. A group still waiting for clips holds the offset but
 * not the queue: later takes are edited meanwhile and skipped as settled once it moves.
 */
async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const offsetFile = NodePath.join(home, "journal.offset");
    let advance = true;
    let journal: Promise<Array<JournalTake>> | null = null;
    for (const line of await pendingLines()) {
      if (line.take) {
        const outcome = line.take.group
          ? await editGroup(line.take.group.id, await (journal ??= journalTakes()))
          : await editTake(line.take);
        if (outcome === "blocked") break;
        if (outcome === "waiting") {
          advance = false;
          continue;
        }
      }
      if (advance) await NodeFSP.writeFile(offsetFile, String(line.end));
    }
    await writeStatus("up");
  } catch (error) {
    const message = error instanceof Error ? error.message : "camera edit tick failed";
    console.error(`[camera-edit] ${message}`);
    await writeStatus("error", message);
  } finally {
    ticking = false;
  }
}

type Outcome = "settled" | "waiting" | "blocked";

async function editTake(take: JournalTake): Promise<Outcome> {
  const sidecar = await readSidecar(take.path);
  if (isSettled(sidecar)) return "settled";
  if (!shouldProcess(sidecar)) return "blocked";
  await processTake(take);
  return isSettled(await readSidecar(take.path)) ? "settled" : "blocked";
}

async function editGroup(groupId: string, journal: ReadonlyArray<JournalTake>): Promise<Outcome> {
  const members = journal.filter((take) => take.group?.id === groupId);
  const sidecar = groupSidecar(await Promise.all(members.map((take) => readSidecar(take.path))));
  if (isSettled(sidecar)) return "settled";
  const plan = planGroup(members, Date.now());
  if (plan.kind === "wait") return "waiting";
  if (!shouldProcess(sidecar)) return "blocked";
  const settled = await processEdit({ clips: plan.clips, groupId, missing: plan.missing });
  return isSettled(settled) ? "settled" : "blocked";
}

/** Every take in the journal; a group's earlier clips can sit before the offset. */
async function journalTakes(): Promise<Array<JournalTake>> {
  let text = "";
  try {
    text = await NodeFSP.readFile(NodePath.join(mediaRoot, "journal.jsonl"), "utf8");
  } catch {
    return [];
  }
  const takes: Array<JournalTake> = [];
  for (const line of text.split("\n")) {
    const take = parseJournalTake(line);
    if (take) takes.push(take);
  }
  return takes;
}

async function ensureOffset(): Promise<void> {
  const offsetFile = NodePath.join(home, "journal.offset");
  try {
    await NodeFSP.access(offsetFile);
    return;
  } catch {
    // First launch.
  }
  let size = 0;
  try {
    size = (await NodeFSP.stat(NodePath.join(mediaRoot, "journal.jsonl"))).size;
  } catch {
    size = 0;
  }
  const offset = process.env.T3_CAMERA_EDIT_FROM_START === "1" ? 0 : size;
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

async function writeStatus(phase: "up" | "error", error?: string): Promise<void> {
  const body = {
    phase,
    pid: process.pid,
    at: Date.now(),
    ...(error ? { error } : {}),
  };
  const file = NodePath.join(home, "status.json");
  // The interval and a tick can write at once; a shared temp name made one rename throw and
  // the unhandled rejection took the whole server down.
  const tmp = `${file}.${process.pid}.${++statusWrites}.tmp`;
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
