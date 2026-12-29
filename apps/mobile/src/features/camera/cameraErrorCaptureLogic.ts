import type { ExecutionEnvironmentPlatform } from "@t3tools/contracts/environment";

export type CameraErrorSource =
  | "render"
  | "crash"
  | "engine"
  | "open"
  | "record"
  | "ai"
  | "ai-live"
  | "model-download"
  | "takes"
  | "upload";

export type CameraErrorContext = Readonly<Record<string, string | number | boolean | null>>;

export interface CameraErrorRecord {
  readonly id: string;
  readonly source: CameraErrorSource;
  readonly message: string;
  readonly stack?: string;
  readonly context?: CameraErrorContext;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly count: number;
  /** When an agent was last given this error. */
  readonly sentAt: number | null;
}

const MAX_RECORDS = 15;
const RESEND_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Conditions the camera already explains on screen and no code change would fix: a step the user
 * still has to take, a full phone, another app holding the camera, or no way to the computer.
 * Unanchored, because Expo wraps a native message in "Call to function … has been rejected".
 */
const EXPECTED = [
  /Download .+ first\.?$/,
  /already downloading/,
  /Enable FastVLM or Gemma 4 first/,
  /Stop recording (first|before)/,
  /storage is (almost )?full/i,
  /Camera disconnected/,
  /Camera error [12]\b/,
  /permission/i,
  /No camera frame available|preview is not ready|deleted from the phone|model is not on the phone/,
  /network|timed? ?out|unable to resolve host|failed to connect|connection (abort|reset|closed|refused|lost)|end of stream|offline|disconnected|not connected|unreachable|no route to host|broken pipe|handshake|socket/i,
  // A tunnel answers with these for a computer that is asleep.
  /HTTP (429|50[234]|52\d)\b/,
];

export function isExpectedCameraCondition(message: string): boolean {
  return EXPECTED.some((pattern) => pattern.test(message));
}

export function describeCameraError(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      message: error.message.trim() || error.name,
      ...(error.stack ? { stack: error.stack.slice(0, 1200) } : {}),
    };
  }
  return { message: String(error).trim().slice(0, 600) };
}

/** Names what ran, so a crash under another model is another fault. */
export function cameraCrash(
  context: CameraErrorContext,
): Pick<CameraErrorRecord, "source" | "message" | "context"> {
  const ran = ["liveMode", "visionModel", "effect"].map(
    (key) => `${key} ${context[key] ?? "none"}`,
  );
  return {
    source: "crash",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- error text for the agent, like the native errors beside it
    message: `The app closed by itself while the camera was open: ${ran.join(", ")}`,
    context,
  };
}

/**
 * Ids, sizes and codes change between two sightings of one fault. A digit inside a word is part of
 * a name, like the model in "depth_v2".
 */
const CHANGING =
  /(?:take|group)-[a-z0-9]+-[a-z0-9]+|0x[0-9a-f]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8,}|\b\d+/g;
const fingerprint = (error: Pick<CameraErrorRecord, "source" | "message">) =>
  `${error.source}:${error.message.toLowerCase().replace(CHANGING, "#")}`;

/** Newest first. A fault seen before is counted on its record instead of added again. */
export function recordCameraError(
  records: ReadonlyArray<CameraErrorRecord>,
  error: Pick<CameraErrorRecord, "source" | "message" | "stack" | "context">,
  now: number,
): ReadonlyArray<CameraErrorRecord> {
  const id = fingerprint(error);
  const known = records.find((record) => record.id === id);
  const next: CameraErrorRecord = known
    ? { ...known, ...error, lastAt: now, count: known.count + 1 }
    : { ...error, id, firstAt: now, lastAt: now, count: 1, sentAt: null };
  return [next, ...records.filter((record) => record !== known)].slice(0, MAX_RECORDS);
}

/** Each fault reaches an agent once; one that is still happening a day later goes again. */
export function cameraErrorsToSend(
  records: ReadonlyArray<CameraErrorRecord>,
): ReadonlyArray<CameraErrorRecord> {
  return records.filter(
    (record) => record.sentAt === null || record.lastAt - record.sentAt > RESEND_AFTER_MS,
  );
}

const PERSONAL_MACHINES = new Set(["desktop", "laptop", "mac-mini", "mac-studio"]);

export interface CameraErrorComputer {
  readonly environmentId: string;
  /** Null until the computer has said what it is. */
  readonly platform: ExecutionEnvironmentPlatform | null;
}

/**
 * Servers and phones can hold a copy of this app's source too, but the app is built on a personal
 * computer. Any other machine gets the errors only when the user picks it.
 */
export function cameraErrorComputer<T extends CameraErrorComputer>(
  computers: ReadonlyArray<T>,
  chosenId: string | null,
): T | null {
  const personal = ({ platform }: T) =>
    platform?.os === "windows" ||
    platform?.os === "darwin" ||
    PERSONAL_MACHINES.has(platform?.machine ?? "");
  return (
    computers.find((computer) => computer.environmentId === chosenId) ??
    computers.find(personal) ??
    null
  );
}

export function cameraErrorPrompt(records: ReadonlyArray<CameraErrorRecord>, app: string): string {
  const errors = records.map((record, index) => {
    const context = Object.entries(record.context ?? {}).map(([key, value]) => `${key}=${value}`);
    return [
      `${index + 1}. [${record.source}] ${record.message}`,
      `   Seen ${record.count} time(s), last at ${new Date(record.lastAt).toISOString()}`,
      ...(context.length > 0 ? [`   Camera state: ${context.join(", ")}`] : []),
      ...(record.stack ? ["```", record.stack, "```"] : []),
    ].join("\n");
  });
  return [
    "T3 Camera errors from the phone",
    "",
    `The phone's camera sent this by itself. App: ${app}.`,
    "",
    ...errors,
    "",
    "Find the root cause in `apps/mobile/src/features/camera`, or `apps/mobile/modules/t3-camera` when it is native. Bring this worktree up to date with local `main` first. Fix and check it here, then report the cause and the fix. Do not merge to `main` without the owner's approval: a commit there ships to the phone.",
  ].join("\n");
}
