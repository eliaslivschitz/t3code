import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Application from "expo-application";
import * as SecureStore from "expo-secure-store";
import * as Updates from "expo-updates";
import * as Atom from "effect/reactivity/Atom";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { enqueueThreadOutboxMessage, threadOutboxManager } from "../../state/thread-outbox";
import { environmentThreadShells } from "../../state/threads";
import {
  cameraCrash,
  cameraErrorComputer,
  cameraErrorPrompt,
  cameraErrorsToSend,
  describeCameraError,
  isExpectedCameraCondition,
  recordCameraError,
  type CameraErrorContext,
  type CameraErrorRecord,
  type CameraErrorSource,
} from "./cameraErrorCaptureLogic";

const STORAGE_KEY = "t3code.camera.errors.v1";
const OPEN_KEY = "t3code.camera.open.v1";
/** One fault often throws several errors at once; they go to the agent as one message. */
const SEND_DELAY_MS = 5_000;

export interface CameraErrorThread {
  readonly environmentId: string;
  readonly threadId: string;
}

interface CameraErrorLog {
  readonly autoSend: boolean;
  readonly records: ReadonlyArray<CameraErrorRecord>;
  /** The thread that gets every report, so its agent sees them together. */
  readonly thread: CameraErrorThread | null;
  /** The computer the user picked for the reports; null picks one by itself. */
  readonly computer: string | null;
}

export interface CameraErrorState extends CameraErrorLog {
  /** Why the last attempt to send did not go out; null after one that did. */
  readonly blocked: "no-project" | "offline" | "no-model" | "failed" | null;
}

let state: CameraErrorState = {
  autoSend: true,
  records: [],
  thread: null,
  computer: null,
  blocked: null,
};
const listeners = new Set<() => void>();
let readContext: (() => CameraErrorContext) | null = null;
let loading: Promise<void> | null = null;
let sendTimer: ReturnType<typeof setTimeout> | null = null;
let sending = false;
let stopWaiting: (() => void) | null = null;
let markQueue: Promise<unknown> = Promise.resolve();

export const cameraErrorState = (): CameraErrorState => state;

export function subscribeCameraErrors(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What the camera was doing, read at the moment something fails. */
export function setCameraErrorContext(read: (() => CameraErrorContext) | null): void {
  readContext = read;
}

function update(patch: Partial<CameraErrorState>): void {
  state = { ...state, ...patch };
  const { blocked: _blocked, ...saved } = state;
  void SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(saved)).catch(() => undefined);
  for (const listener of listeners) listener();
}

const appVersion = () =>
  `${Application.nativeApplicationVersion ?? "dev"} (${Application.nativeBuildVersion ?? "dev"}), update ${Updates.updateId ?? "embedded"}`;

/** What could not be sent before goes out now, with the crash that may have ended the last session. */
export function loadCameraErrors(): Promise<void> {
  loading ??= (async () => {
    const [saved, open] = await Promise.all([
      SecureStore.getItemAsync(STORAGE_KEY),
      SecureStore.getItemAsync(OPEN_KEY),
    ]);
    if (saved) state = { ...state, ...(JSON.parse(saved) as CameraErrorLog) };
    const note = open ? (JSON.parse(open) as CameraErrorContext) : null;
    if (note) await SecureStore.deleteItemAsync(OPEN_KEY);
    // Installing a new version leaves the note behind too, and that is not a crash.
    if (note?.app === appVersion()) {
      update({ records: recordCameraError(state.records, cameraCrash(note), Date.now()) });
    } else {
      for (const listener of listeners) listener();
    }
  })().catch(() => undefined);
  void loading.then(sendSoon);
  return loading;
}

/**
 * A native crash takes this app down before it can report anything. So what the camera runs is
 * written down while it is on screen, and a note still there at the next start is a crash.
 */
export function markCameraOpen(context: CameraErrorContext | null): void {
  markQueue = Promise.all([markQueue, loadCameraErrors()])
    .then(() =>
      context
        ? SecureStore.setItemAsync(OPEN_KEY, JSON.stringify({ ...context, app: appVersion() }))
        : SecureStore.deleteItemAsync(OPEN_KEY),
    )
    .catch(() => undefined);
}

export function captureCameraError(
  source: CameraErrorSource,
  error: unknown,
  context?: CameraErrorContext,
): void {
  const described = describeCameraError(error);
  if (isExpectedCameraCondition(described.message)) return;
  const record = { source, ...described, context: { ...readContext?.(), ...context } };
  void loadCameraErrors().then(() => {
    update({ records: recordCameraError(state.records, record, Date.now()) });
    sendSoon();
  });
}

export function setCameraAutoSend(autoSend: boolean): void {
  update({ autoSend });
  sendSoon();
}

export function setCameraErrorComputer(computer: string): void {
  update({ computer });
  sendSoon();
}

export function clearCameraErrors(): void {
  update({ records: [], blocked: null });
}

function sendSoon(): void {
  if (!state.autoSend || sendTimer || cameraErrorsToSend(state.records).length === 0) return;
  sendTimer = setTimeout(() => {
    sendTimer = null;
    if (state.autoSend) void sendCameraErrors(cameraErrorsToSend(state.records));
  }, SEND_DELAY_MS);
}

/** The computers that hold this app's source; an agent anywhere else has nothing to fix. */
export const cameraErrorComputersAtom = Atom.make((get) => {
  const seen = new Set<string>();
  return get(environmentProjects.projectsAtom).flatMap((project) => {
    const { environmentId } = project;
    if (project.repositoryIdentity?.name !== "t3code" || seen.has(environmentId)) return [];
    seen.add(environmentId);
    const config = get(serverEnvironment.configValueAtom(environmentId));
    return [
      {
        environmentId,
        project,
        config,
        platform: config?.environment.platform ?? null,
        label: config?.environment.label ?? project.title,
        // Before the shell is live, the thread that already has the reports can look deleted.
        ready:
          get(environmentShell.statusAtom(environmentId)) === "live" &&
          sessionHasScope(
            get(environmentSession.sessionStateAtom(environmentId)),
            AuthOrchestrationOperateScope,
          ),
      },
    ];
  });
}).pipe(Atom.withLabel("camera-error-computers"));

function existingThread(environmentId: EnvironmentId): CameraErrorThread | null {
  const { thread } = state;
  if (thread?.environmentId !== environmentId) return null;
  const threadId = ThreadId.make(thread.threadId);
  // Until the first report is delivered, its thread exists only in this phone's outbox.
  const queued = appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom);
  if (queued[scopedThreadKey(environmentId, threadId)]?.length) return thread;
  const shell = appAtomRegistry.get(
    environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
  );
  return shell && !shell.archivedAt ? thread : null;
}

function block(blocked: NonNullable<CameraErrorState["blocked"]>): void {
  // A computer that connects or finishes loading is the moment to try again.
  stopWaiting ??= appAtomRegistry.subscribe(cameraErrorComputersAtom, sendSoon);
  if (state.blocked !== blocked) update({ blocked });
}

export async function sendCameraErrors(records: ReadonlyArray<CameraErrorRecord>): Promise<void> {
  if (sending || records.length === 0) return;
  sending = true;
  try {
    const computers = appAtomRegistry.get(cameraErrorComputersAtom);
    const computer = cameraErrorComputer(computers, state.computer);
    if (!computer) return block(computers.length > 0 ? "offline" : "no-project");
    if (!computer.ready) return block("offline");
    const { environmentId, project, config } = computer;
    const reuse = existingThread(environmentId);
    const threadId = ThreadId.make(reuse?.threadId ?? uuidv4());
    const modelSelection = reuse ? null : scheduledTaskDefaultModel(config, project);
    if (!reuse && !modelSelection) return block("no-model");
    await enqueueThreadOutboxMessage({
      environmentId,
      threadId,
      messageId: MessageId.make(uuidv4()),
      commandId: CommandId.make(uuidv4()),
      text: cameraErrorPrompt(records, appVersion()),
      attachments: [],
      createdAt: new Date().toISOString(),
      ...(modelSelection
        ? {
            modelSelection,
            creation: {
              projectId: project.id,
              projectTitle: project.title,
              projectCwd: project.workspaceRoot,
              // A commit on the main checkout ships to the phone, so the agent gets its own.
              workspaceMode: "worktree",
              branch: "main",
              worktreePath: null,
            },
          }
        : { dispatchMode: "queue" }),
    });
    stopWaiting?.();
    stopWaiting = null;
    const sent = new Set(records.map((record) => record.id));
    const sentAt = Date.now();
    update({
      blocked: null,
      thread: { environmentId, threadId },
      records: state.records.map((record) =>
        sent.has(record.id) ? { ...record, sentAt } : record,
      ),
    });
  } catch {
    block("failed");
  } finally {
    sending = false;
  }
  // Errors that came in meanwhile found the send busy.
  if (state.blocked === null) sendSoon();
}
