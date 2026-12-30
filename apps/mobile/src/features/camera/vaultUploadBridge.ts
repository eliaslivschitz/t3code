/* oxlint-disable t3code/no-untranslated-copy -- protocol errors returned to server MCP agents */
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ProjectId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CAMERA_TAKE_TUS_ROUTE_PREFIX,
  type CameraTakeCreateUploadUrlInput,
} from "@t3tools/contracts/cameraTakes";
import * as Option from "effect/Option";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { cameraTakeEnvironment } from "./cameraUploads";
import { nativeCamera } from "./nativeCamera";

interface VaultUploadItemInput {
  readonly path: string;
  readonly takeId?: string;
  readonly fileName?: string;
  readonly capturedAt?: number;
  readonly durationMs?: number;
}

interface VaultUploadFileStatus {
  readonly path: string;
  readonly fileName: string;
  readonly takeId: string;
  readonly status: "pending" | "hashing" | "uploading" | "verified" | "failed" | "cancelled";
  readonly sizeBytes?: number;
  readonly sentBytes?: number;
  readonly sha256?: string;
  readonly remotePath?: string;
  readonly error?: string;
}

interface VaultUploadJob {
  readonly jobId: string;
  readonly targetEnvironmentId: EnvironmentId;
  readonly folder: string;
  readonly startedAt: number;
  finishedAt?: number;
  state: "running" | "done" | "failed" | "cancelled";
  cancelled: boolean;
  currentFile: string | null;
  files: VaultUploadFileStatus[];
  error?: string;
}

const jobs = new Map<string, VaultUploadJob>();
let progressAttached = false;

function ensureProgressListener() {
  if (progressAttached || !nativeCamera) return;
  progressAttached = true;
  nativeCamera.addListener("onUploadProgress", (event) => {
    for (const job of jobs.values()) {
      if (job.state !== "running") continue;
      const idx = job.files.findIndex((file) => file.takeId === event.takeId);
      if (idx >= 0) {
        job.files[idx] = {
          ...job.files[idx]!,
          status: "uploading",
          sentBytes: event.sentBytes,
          sizeBytes: event.totalBytes,
        };
      }
    }
  });
}

function stableTakeId(seed: string): string {
  // FNV-1a 64-bit split into two 32-bit hex words — zero extra deps, deterministic across retries.
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    const c = seed.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  const a = (h1 >>> 0).toString(16).padStart(8, "0");
  const b = (h2 >>> 0).toString(16).padStart(8, "0");
  return `vault-${a}${b}`;
}

function baseNameOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function isValidTakeId(value: string): boolean {
  return /^[A-Za-z0-9-]{8,64}$/u.test(value);
}

function snapshotJob(job: VaultUploadJob) {
  const verified = job.files.filter((f) => f.status === "verified").length;
  const failed = job.files.filter((f) => f.status === "failed").length;
  const pending = job.files.filter(
    (f) => f.status === "pending" || f.status === "hashing" || f.status === "uploading",
  ).length;
  return {
    jobId: job.jobId,
    targetEnvironmentId: job.targetEnvironmentId,
    folder: job.folder,
    state: job.state,
    startedAt: job.startedAt,
    ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
    currentFile: job.currentFile,
    totalCount: job.files.length,
    verifiedCount: verified,
    failedCount: failed,
    pendingCount: pending,
    totalBytes: job.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0),
    verifiedBytes: job.files
      .filter((f) => f.status === "verified")
      .reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0),
    ...(job.error ? { error: job.error } : {}),
    files: job.files,
  };
}

async function runVaultJob(job: VaultUploadJob, items: ReadonlyArray<VaultUploadItemInput>) {
  const camera = nativeCamera;
  if (!camera?.hashFilePath || !camera.uploadFilePath) {
    job.state = "failed";
    job.error = "Upgrade T3Code+ APK to support direct vault upload.";
    job.finishedAt = Date.now();
    return;
  }

  for (let i = 0; i < items.length; i += 1) {
    if (job.cancelled) {
      for (let j = i; j < job.files.length; j += 1) {
        if (job.files[j]!.status === "pending") {
          job.files[j] = { ...job.files[j]!, status: "cancelled" };
        }
      }
      job.state = "cancelled";
      job.currentFile = null;
      job.finishedAt = Date.now();
      return;
    }

    const item = items[i]!;
    const current = job.files[i]!;
    job.currentFile = current.fileName;
    job.files[i] = { ...current, status: "hashing" };

    const connection = appAtomRegistry.get(
      environmentSession.preparedConnectionValueAtom(job.targetEnvironmentId),
    );
    if (
      Option.isNone(connection) ||
      !readEnvironmentScope(job.targetEnvironmentId, AuthOrchestrationOperateScope)
    ) {
      job.files[i] = {
        ...current,
        status: "failed",
        error: `Target environment ${job.targetEnvironmentId} is offline or lacks operate scope.`,
      };
      continue;
    }

    try {
      const hashed = await camera.hashFilePath(item.path);
      // A replaced file is a new take, so the vault keeps and lists both versions.
      const takeId = item.takeId ?? stableTakeId(`${item.path}\n${hashed.sha256}`);
      const markFiled = (state: { readonly sha256?: string; readonly path?: string }) => {
        const matches = state.sha256 === hashed.sha256;
        job.files[i] = {
          ...job.files[i]!,
          ...(matches
            ? { status: "verified", sentBytes: Math.round(hashed.sizeBytes) }
            : {
                status: "failed",
                error: "The server did not confirm the SHA-256 of this file. Keep it on the phone.",
              }),
          sha256: state.sha256,
          remotePath: state.path,
        };
      };
      job.files[i] = {
        ...job.files[i]!,
        takeId,
        status: "uploading",
        sizeBytes: hashed.sizeBytes,
        sentBytes: 0,
      };
      const input: CameraTakeCreateUploadUrlInput = {
        takeId,
        projectId: ProjectId.make("vault"),
        projectTitle: job.folder,
        fileName: current.fileName,
        mimeType: "video/mp4",
        sizeBytes: Math.round(hashed.sizeBytes),
        sha256: hashed.sha256,
        capturedAt: Math.round(item.capturedAt ?? hashed.mtimeMs ?? Date.now()),
        capture: {
          lens: "vault",
          width: 0,
          height: 0,
          fps: 0,
          videoCodec: "unknown",
          videoBitrate: 0,
          dynamicRange: "sdr",
          audioDevice: "vault",
          audioSampleRate: 0,
          audioChannels: 0,
          durationMs: Math.round(item.durationMs ?? 0),
        },
        mode: "vault",
      };

      let settled = false;
      for (let attempt = 0; attempt < 2 && !settled; attempt += 1) {
        const minted = await runAtomCommand(
          appAtomRegistry,
          cameraTakeEnvironment.createUploadUrl,
          { environmentId: job.targetEnvironmentId, input },
          { reportFailure: false },
        );
        if (minted._tag === "Failure") {
          const err = squashAtomCommandFailure(minted);
          job.files[i] = {
            ...job.files[i]!,
            status: "failed",
            error: err instanceof Error ? err.message : String(err),
          };
          break;
        }
        if (minted.value.complete) {
          markFiled(minted.value);
          settled = true;
          break;
        }
        const token = minted.value.relativeUrl.slice(minted.value.relativeUrl.lastIndexOf("/") + 1);
        const tusUrl = resolveAssetUrl(
          connection.value.httpBaseUrl,
          `${CAMERA_TAKE_TUS_ROUTE_PREFIX}/${token}`,
        );
        if (!tusUrl) {
          job.files[i] = { ...job.files[i]!, status: "failed", error: "Could not build tus URL." };
          break;
        }
        const state = await camera.uploadFilePath(takeId, item.path, tusUrl, input.sizeBytes);
        if (state.remint && attempt === 0) continue;
        if (state.complete) {
          markFiled(state);
          settled = true;
        } else {
          job.files[i] = {
            ...job.files[i]!,
            status: "failed",
            sentBytes: state.receivedBytes,
            error: state.error ?? "Incomplete upload",
          };
          break;
        }
      }
    } catch (error) {
      job.files[i] = {
        ...job.files[i]!,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  job.currentFile = null;
  job.finishedAt = Date.now();
  job.state = job.files.some((f) => f.status === "failed") ? "failed" : "done";
}

export async function handleVaultBridgeFilesAction(
  callerEnvironmentId: EnvironmentId,
  params: Record<string, unknown>,
): Promise<{ ok: boolean; result?: unknown; error?: string } | null> {
  const action = params.action;
  if (action !== "uploadToServer" && action !== "uploadStatus" && action !== "uploadCancel") {
    return null;
  }

  if (action === "uploadStatus") {
    const jobId = typeof params.jobId === "string" ? params.jobId : undefined;
    const battery = nativeCamera?.getBatteryState
      ? await nativeCamera.getBatteryState().catch(() => null)
      : null;
    if (jobId) {
      const job = jobs.get(jobId);
      if (!job) return { ok: false, error: `Unknown upload job: ${jobId}` };
      return { ok: true, result: { ...snapshotJob(job), ...(battery ? { battery } : {}) } };
    }
    return {
      ok: true,
      result: {
        ...(battery ? { battery } : {}),
        jobs: Array.from(jobs.values()).map(snapshotJob),
      },
    };
  }

  if (action === "uploadCancel") {
    const jobId = typeof params.jobId === "string" ? params.jobId : undefined;
    const target = jobId
      ? jobs.get(jobId)
      : Array.from(jobs.values()).find((j) => j.state === "running");
    if (!target) return { ok: false, error: "No matching running upload job." };
    target.cancelled = true;
    return { ok: true, result: { jobId: target.jobId, cancelling: true } };
  }

  // action === "uploadToServer"
  if (!nativeCamera?.hashFilePath || !nativeCamera.uploadFilePath) {
    return { ok: false, error: "Upgrade T3Code+ APK to support direct vault upload." };
  }
  ensureProgressListener();

  const rawItems: unknown[] = Array.isArray(params.items)
    ? params.items
    : typeof params.path === "string"
      ? [{ path: params.path, fileName: params.fileName, takeId: params.takeId }]
      : [];
  const items: VaultUploadItemInput[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.path !== "string" || entry.path.trim().length === 0) continue;
    items.push({
      path: entry.path.trim(),
      ...(typeof entry.takeId === "string" && isValidTakeId(entry.takeId)
        ? { takeId: entry.takeId }
        : {}),
      ...(typeof entry.fileName === "string" && entry.fileName.trim().length > 0
        ? { fileName: entry.fileName.trim() }
        : {}),
      ...(typeof entry.capturedAt === "number" && Number.isFinite(entry.capturedAt)
        ? { capturedAt: entry.capturedAt }
        : {}),
      ...(typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs)
        ? { durationMs: entry.durationMs }
        : {}),
    });
  }
  if (items.length === 0) {
    return { ok: false, error: "Provide path or non-empty items array." };
  }

  const minBatteryPct =
    typeof params.minBatteryPct === "number" && Number.isFinite(params.minBatteryPct)
      ? params.minBatteryPct
      : 85;
  const requireCharging = params.requireCharging !== false;
  if (nativeCamera.getBatteryState) {
    const battery = await nativeCamera.getBatteryState();
    if (battery.batteryPct <= minBatteryPct || (requireCharging && !battery.charging)) {
      return {
        ok: false,
        error: `waiting_for_battery: batteryPct=${battery.batteryPct}, charging=${battery.charging}, required=>${minBatteryPct}%${requireCharging ? " and charging" : ""}`,
      };
    }
  }

  const targetEnvironmentId = (
    typeof params.targetEnvironmentId === "string" && params.targetEnvironmentId.trim().length > 0
      ? params.targetEnvironmentId.trim()
      : callerEnvironmentId
  ) as EnvironmentId;
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(targetEnvironmentId),
  );
  if (Option.isNone(connection)) {
    return {
      ok: false,
      error: `Target environment ${targetEnvironmentId} is not connected from this phone.`,
    };
  }
  if (!readEnvironmentScope(targetEnvironmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: `Target environment ${targetEnvironmentId} lacks orchestration operate scope.`,
    };
  }

  const folder =
    typeof params.folder === "string" && params.folder.trim().length > 0
      ? params.folder.trim()
      : "from-fold8";
  const jobId = `vup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const job: VaultUploadJob = {
    jobId,
    targetEnvironmentId,
    folder,
    startedAt: Date.now(),
    state: "running",
    cancelled: false,
    currentFile: null,
    files: items.map((item) => {
      const fileName = item.fileName ?? baseNameOf(item.path);
      return {
        path: item.path,
        fileName,
        takeId: item.takeId ?? stableTakeId(item.path),
        status: "pending",
      };
    }),
  };
  jobs.set(jobId, job);
  void runVaultJob(job, items);

  return {
    ok: true,
    result: {
      jobId,
      status: "started",
      totalCount: items.length,
      targetEnvironmentId,
      folder,
    },
  };
}
