// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/global-random, effecttsgo/abort-controller-in-effect -- manages local embedded Hex child processes and loopback HTTP API.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import {
  DEFAULT_HEX_MODEL,
  DEFAULT_HEX_OTHER_MODEL,
  type EnvironmentHexStatus,
  type HexModelEntry,
  type HexPhase,
  type SpeechReheard,
} from "@t3tools/contracts/speech";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../serverSettings.ts";
import { decodeSpeechPcm, SpeechInvalidAudioError } from "../SpeechService.ts";
import { LETTERS, newMind, write, type Mind } from "./language.ts";
import { float32ToPcm16, LiveSession, wav, type About, type LiveReply } from "./live.ts";
import { resolveHexProgram, type ResolvedHexProgram } from "./program.ts";

const API_VERSION = "2";
const HANDSHAKE_TIMEOUT_MS = 10_000;
const CATALOG_TIMEOUT_MS = 15_000;
const PREPARE_IDLE_TIMEOUT_MS = 60_000;
const TRANSCRIBE_TIMEOUT_MS = 60_000;
const RETRY_AFTER_MS = 15_000;
const STATUS_WAIT_MS = 1_000;
const RESTART_WAIT_MS = 1_500;
const GPU_STOP_GRACE_MS = 6_000;
const MAX_STARTS = 8;
const MAX_LIVE_SESSIONS = 4;
const LIVE_IDLE_MS = 95_000;
const MAX_OWN_SPOKEN_KEYS = 256;

export class HexServiceError extends Schema.TaggedError<HexServiceError>()("HexServiceError", {
  message: Schema.String,
}) {}

export type HexSelection = {
  readonly hexPath: string;
  readonly model: string;
  readonly otherModel: string;
  readonly language: string;
};

type Api = { readonly url: string; readonly token: string };
type HexProcess = Api & { readonly model: string; readonly language: string };
type Route = {
  readonly hex: HexProcess;
  readonly detector?: HexProcess | undefined;
  readonly letters?: RegExp | undefined;
  readonly catalog: ReadonlyArray<HexModelEntry>;
};

type RunningService = {
  readonly key: string;
  readonly generation: number;
  readonly program: ResolvedHexProgram;
  readonly abort: AbortController;
  readonly prepareAbort: AbortController;
  readonly children: NodeChildProcess.ChildProcessWithoutNullStreams[];
  readonly up: Promise<Route>;
  phase: Exclude<HexPhase, "idle" | "unavailable">;
  message: string;
  failedAt: number | null;
  catalog: ReadonlyArray<HexModelEntry>;
  preparingGpu: Promise<void> | null;
};

type LiveEntry = {
  readonly sessionId: string;
  readonly generation: number;
  readonly selection: HexSelection;
  readonly ownSpokenKey: string;
  readonly session: LiveSession;
  readonly mind: Mind;
  busy: Promise<unknown>;
  seq: number;
  touched: number;
  closed: boolean;
};

export type HexLiveStepResult = LiveReply & {
  readonly sessionId: string;
  readonly seq: number;
  /** Only the user's steps say it: a phrase that `tentative` showed ended without words. */
  readonly unsaid?: true;
  /** Only with the user's steps: words that were heard once more since the last answer. */
  readonly reheard?: ReadonlyArray<SpeechReheard>;
};

export type HexLiveSession = {
  readonly sessionId: string;
  readonly step: (
    pcm16: Uint8Array,
    final: boolean,
  ) => Effect.Effect<HexLiveStepResult, HexServiceError>;
  readonly cancel: Effect.Effect<void>;
};

export type HexRuntimeDeps = {
  readonly resolveProgram: (explicitPath: string) => ResolvedHexProgram | null;
  readonly spawn: (
    program: string,
    args: ReadonlyArray<string>,
  ) => NodeChildProcess.ChildProcessWithoutNullStreams;
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
};

const makeDefaultDeps = (platform: NodeJS.Platform): HexRuntimeDeps => ({
  resolveProgram: (explicitPath) => resolveHexProgram(explicitPath, { platform }),
  spawn: (program, args) =>
    NodeChildProcess.spawn(program, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }),
  fetch: globalThis.fetch,
  now: () => Date.now(),
  wait: (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    }),
});

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
const lastLine = (text: string) => {
  const line =
    text
      .replace(/\x1b\[[0-9;]*m/g, "")
      .trim()
      .split("\n")
      .pop()
      ?.trim() ?? "";
  return line === "" ? "" : `: ${line}`;
};

/** Hex prints one JSON line when its loopback API is up: where it listens and its bearer token. */
export function parseHexHandshake(line: string): Api {
  const unexpected = new Error("Hex printed an unexpected start-up line");
  let value: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null) throw unexpected;
    value = parsed as Record<string, unknown>;
  } catch {
    throw unexpected;
  }
  if (value.apiVersion !== API_VERSION) {
    throw new Error(
      `This Hex speaks local API ${String(value.apiVersion)}; T3 Code requires API ${API_VERSION}.`,
    );
  }
  if (
    value.type !== "ready" ||
    typeof value.token !== "string" ||
    typeof value.url !== "string" ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value.url)
  ) {
    throw unexpected;
  }
  return { url: value.url, token: value.token };
}

/**
 * Picks primary model + language and optional detector model (matching BB's `chooseModels`).
 */
export function chooseHexModels(
  catalog: ReadonlyArray<HexModelEntry>,
  { model, otherModel, language }: Omit<HexSelection, "hexPath">,
): { readonly model: string; readonly language: string; readonly detector?: string } {
  const find = (id: string) => {
    const entry = catalog.find((candidate) => candidate.id === id);
    if (!entry) {
      throw new Error(
        `Hex has no model "${id}". Available models: ${catalog.map((candidate) => candidate.id).join(", ")}`,
      );
    }
    return entry;
  };
  const takes = (entry: HexModelEntry, wanted: string) =>
    entry.languages.includes(wanted) || entry.languages.includes("*");
  const main = find(model);
  if (language !== "auto") {
    if (takes(main, language)) return { model, language };
    if (otherModel !== "" && takes(find(otherModel), language)) {
      return { model: otherModel, language };
    }
    throw new Error(
      `The model ${model} does not support "${language}". Supported: ${main.languages.join(", ")}`,
    );
  }
  if (main.languages.includes("auto")) return { model, language: "auto" };
  const own = main.languages[0] ?? "en";
  const detects =
    otherModel !== "" &&
    otherModel !== model &&
    own in LETTERS &&
    find(otherModel).languages.includes("auto");
  return detects ? { model, language: own, detector: otherModel } : { model, language: own };
}

function handshake(child: NodeChildProcess.ChildProcessWithoutNullStreams): Promise<Api> {
  return new Promise((resolve, reject) => {
    let text = "";
    const settle = (work: () => Api) => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.stdout.resume();
      try {
        resolve(work());
      } catch (error) {
        reject(error);
      }
    };
    const fail = (message: string) =>
      settle(() => {
        throw new Error(message);
      });
    const onData = (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const end = text.indexOf("\n");
      if (end >= 0 || text.length > 16_384) {
        settle(() => parseHexHandshake(text.slice(0, Math.max(end, 0))));
      }
    };
    const timer = setTimeout(
      () => fail(`Hex did not start within ${HANDSHAKE_TIMEOUT_MS / 1000} seconds.`),
      HANDSHAKE_TIMEOUT_MS,
    );
    child.stdout.on("data", onData);
    child.once("error", (error) => fail(`Hex could not start: ${error.message}`));
    child.once("exit", () => fail("Hex stopped before becoming ready."));
  });
}

type ProgressEvent = {
  readonly type?: unknown;
  readonly downloadedBytes?: unknown;
  readonly totalBytes?: unknown;
  readonly error?: { readonly code?: unknown; readonly message?: unknown };
};

export class HexService extends Context.Service<
  HexService,
  {
    readonly status: Effect.Effect<EnvironmentHexStatus, HexServiceError>;
    readonly transcribeFloat32Pcm: (
      pcmBytes: Uint8Array,
      clientKey?: string,
    ) => Effect.Effect<string, HexServiceError | SpeechInvalidAudioError>;
    readonly openLiveSession: (input?: {
      readonly clientKey?: string | undefined;
    }) => Effect.Effect<HexLiveSession, HexServiceError, Scope.Scope>;
  }
>()("t3/speech/hex/HexService") {}

const isSpeechInvalidAudioError = Schema.is(SpeechInvalidAudioError);

export const makeHexService = Effect.fn("HexService.make")(function* (customDeps?: HexRuntimeDeps) {
  const platform = yield* HostProcess.Platform;
  const deps = customDeps ?? makeDefaultDeps(platform);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  let service: RunningService | null = null;
  let configGen = 0;
  let stoppingPrev: Promise<void> = Promise.resolve();
  const lives = new Map<string, LiveEntry>();
  /** Per-client + model-pair language memory so concurrent users do not interfere. */
  const ownSpokenByClient = new Map<string, boolean>();
  let closing = false;
  const lifetime = new AbortController();

  const getOwnSpoken = (key: string) => ownSpokenByClient.get(key) ?? false;
  const setOwnSpoken = (key: string, value: boolean) => {
    ownSpokenByClient.delete(key);
    ownSpokenByClient.set(key, value);
    if (ownSpokenByClient.size > MAX_OWN_SPOKEN_KEYS) {
      const oldest = ownSpokenByClient.keys().next().value;
      if (oldest !== undefined) ownSpokenByClient.delete(oldest);
    }
  };

  const withTimeoutSignal = (
    parentSignal: AbortSignal | undefined,
    timeoutMs: number,
  ): {
    readonly signal: AbortSignal;
    readonly clear: () => void;
    readonly didTimeout: () => boolean;
  } => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("Hex request timed out."));
    }, timeoutMs);
    timer.unref?.();
    const onParentAbort = () => controller.abort(parentSignal?.reason ?? new Error("Cancelled"));
    if (parentSignal) {
      if (parentSignal.aborted) {
        clearTimeout(timer);
        controller.abort(parentSignal.reason ?? new Error("Cancelled"));
      } else {
        parentSignal.addEventListener("abort", onParentAbort, { once: true });
      }
    }
    return {
      signal: controller.signal,
      didTimeout: () => timedOut,
      clear: () => {
        clearTimeout(timer);
        parentSignal?.removeEventListener("abort", onParentAbort);
      },
    };
  };

  const hexFetch = async (
    api: Api,
    path: string,
    init: RequestInit = {},
    timeoutMs?: number,
  ): Promise<Response> => {
    const timed =
      timeoutMs !== undefined ? withTimeoutSignal(init.signal ?? undefined, timeoutMs) : undefined;
    try {
      const response = await deps.fetch(`${api.url}${path}`, {
        ...init,
        signal: timed ? timed.signal : (init.signal ?? null),
        redirect: "error",
        headers: { ...init.headers, authorization: `Bearer ${api.token}` },
      });
      if (response.ok) return response;
      const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
      throw new Error(
        `Hex refused the request: ${typeof body?.code === "string" ? body.code : `HTTP ${response.status}`}`,
      );
    } catch (error) {
      if (timed?.didTimeout()) {
        throw Object.assign(new Error("Hex did not respond in time."), { hexTimeout: true });
      }
      throw error;
    } finally {
      timed?.clear();
    }
  };

  const catalogOf = async (api: Api, signal: AbortSignal): Promise<HexModelEntry[]> => {
    const body: unknown = await (
      await hexFetch(api, "/models", { signal }, CATALOG_TIMEOUT_MS)
    ).json();
    return (Array.isArray(body) ? body : []).filter(
      (entry): entry is HexModelEntry =>
        typeof entry?.id === "string" && Array.isArray(entry.languages),
    );
  };

  const readChunkWithTimeout = <T>(
    promise: Promise<T>,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error("Hex was stopped."));
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        reject(
          Object.assign(new Error("Hex stalled while preparing the model."), { hexTimeout: true }),
        );
      }, timeoutMs);
      timer.unref?.();
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error("Hex was stopped."));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });

  const prepare = async (
    api: Api,
    model: string,
    language: string,
    signal: AbortSignal,
    onProgress: (phase: "downloading" | "loading", text: string) => void,
  ): Promise<void> => {
    const response = await hexFetch(
      api,
      `/models/${model}/prepare?${new URLSearchParams({ language })}`,
      { method: "POST", signal },
      PREPARE_IDLE_TIMEOUT_MS,
    );
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Hex sent no model progress.");
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await readChunkWithTimeout(
          reader.read(),
          PREPARE_IDLE_TIMEOUT_MS,
          signal,
        );
        if (done) throw new Error("Hex ended model preparation without a result.");
        buffer += decoder.decode(value, { stream: true });
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line.startsWith("data:")) continue;
          const event = JSON.parse(line.slice(5)) as ProgressEvent;
          if (event.type === "ok") return;
          if (event.type === "error") {
            const said = `Hex could not prepare ${model}: ${String(event.error?.message ?? event.error?.code ?? "unknown error")}`;
            throw Object.assign(new Error(said), { code: String(event.error?.code ?? "") });
          }
          const { downloadedBytes: got, totalBytes: total } = event;
          if (event.type !== "downloading") {
            onProgress(
              "loading",
              event.type === "verifying" ? "Checking the model…" : "Loading the model…",
            );
          } else if (typeof got === "number" && typeof total === "number" && got > 0 && total > 0) {
            onProgress("downloading", `Downloading ${model}: ${Math.floor((100 * got) / total)}%`);
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  };

  const endChild = (child: NodeChildProcess.ChildProcessWithoutNullStreams): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(giveUpTimer);
        child.off("exit", done);
        child.off("close", done);
        resolve();
      };
      child.once("exit", done);
      child.once("close", done);
      try {
        child.stdin.end();
      } catch {
        // Ignore already-closed stdin.
      }
      const killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill();
          } catch {
            // Process already exited.
          }
        }
      }, 6_000);
      killTimer.unref?.();
      const giveUpTimer = setTimeout(done, 6_500);
      giveUpTimer.unref?.();
    });
  };

  const stopCurrentService = (waitForGpuLoad = true, bumpGeneration = true): Promise<void> => {
    if (bumpGeneration) configGen += 1;
    const current = service;
    service = null;
    if (!current) return stoppingPrev;
    current.abort.abort(new Error("Hex was stopped."));
    const stopAll = async () => {
      const inFlightPrepare = current.preparingGpu;
      if (waitForGpuLoad && inFlightPrepare && current.phase !== "downloading") {
        // Wait briefly for in-flight GPU init to finish so Hex removes its gpu-start.pending marker.
        await Promise.race([inFlightPrepare, deps.wait(GPU_STOP_GRACE_MS)]);
      }
      current.prepareAbort.abort(new Error("Hex was stopped."));
      await Promise.all([...current.children].map(endChild));
    };
    const nextStop = stoppingPrev.catch(() => undefined).then(stopAll);
    stoppingPrev = nextStop;
    return nextStop;
  };

  const selectionFromSettings = (
    settings: Effect.Success<ServerSettings.ServerSettingsService["Service"]["getSettings"]>,
  ): HexSelection => ({
    hexPath: settings.hexPath.trim(),
    model: settings.hexModel.trim() || DEFAULT_HEX_MODEL,
    otherModel: settings.hexOtherModelEnabled
      ? settings.hexOtherModel.trim() || DEFAULT_HEX_OTHER_MODEL
      : "",
    language: settings.hexLanguage,
  });

  const selectionKey = (program: ResolvedHexProgram, selection: HexSelection) =>
    JSON.stringify([program.path, selection.model, selection.otherModel, selection.language]);

  const startService = (
    key: string,
    generation: number,
    program: ResolvedHexProgram,
    selection: HexSelection,
    waitPrev: Promise<void>,
  ): RunningService => {
    const abort = new AbortController();
    const prepareAbort = new AbortController();
    const started: RunningService = {
      key,
      generation,
      program,
      abort,
      prepareAbort,
      children: [],
      up: undefined as unknown as Promise<Route>,
      phase: "starting",
      message: "Starting Hex…",
      failedAt: null,
      catalog: [],
      preparingGpu: null,
    };
    let stderr = "";
    const serviceSignal = AbortSignal.any([abort.signal, lifetime.signal]);

    const launch = () => {
      const child = deps.spawn(program.path, ["service", "--embedded"]);
      let said = "";
      let mark: string | undefined;
      let seen: (marker: string) => void = () => {};
      const onCpu = new Promise<string>((resolve) => {
        seen = resolve;
      });
      child.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        said = (said + text).slice(-8_000);
        stderr = (stderr + text).slice(-2_000);
        mark ??= /transcribing on the CPU.*marker=(.*gpu-start\.pending)/.exec(
          said.replace(/\x1b\[[0-9;]*m/g, ""),
        )?.[1];
        if (mark !== undefined) seen(mark);
      });
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      started.children.push(child);
      return { child, onCpu, mark: () => mark };
    };

    // Starts one Hex child with the requested model/language.
    // Never touches or removes an external `gpu-start.pending` marker file;
    // if blocked by another Hex starting or a stale external marker, closes only our child
    // and retries up to MAX_STARTS before reporting a clear error without leaking host paths.
    const bring = async (
      model: string,
      language: string,
      initial?: { readonly hex: ReturnType<typeof launch>; readonly api: Api },
    ): Promise<HexProcess> => {
      let up = initial;
      for (let starts = 1; ; starts += 1) {
        if (service !== started || closing || serviceSignal.aborted) {
          throw new Error("Hex was stopped.");
        }
        const hex = up?.hex ?? launch();
        const api = up?.api ?? (await handshake(hex.child));
        up = undefined;
        const preparing = prepare(api, model, language, prepareAbort.signal, (phase, text) => {
          started.phase = phase;
          started.message = text;
        });
        const preparingDone = preparing.catch(() => undefined);
        started.preparingGpu = preparingDone;
        try {
          await Promise.race([preparing, hex.onCpu]);
        } catch (error) {
          if (started.preparingGpu === preparingDone) started.preparingGpu = null;
          if (
            service !== started ||
            closing ||
            serviceSignal.aborted ||
            (error as { code?: unknown }).code !== "download-failed" ||
            starts >= MAX_STARTS
          ) {
            throw error;
          }
          await deps.wait(RESTART_WAIT_MS * (0.5 + Math.random()));
          if (service !== started || closing || serviceSignal.aborted) {
            throw new Error("Hex was stopped.", { cause: error });
          }
          up = { hex, api };
          continue;
        }
        if (started.preparingGpu === preparingDone) started.preparingGpu = null;
        if (service !== started || closing || serviceSignal.aborted) {
          throw new Error("Hex was stopped.");
        }
        const mark = hex.mark();
        if (mark === undefined) return { ...api, model, language };

        // Close ONLY our child; never touch or delete the external marker file.
        const childIdx = started.children.indexOf(hex.child);
        if (childIdx >= 0) started.children.splice(childIdx, 1);
        await endChild(hex.child);

        if (starts >= MAX_STARTS) {
          throw new Error(
            "Hex could not start on the GPU because a startup lock file exists (gpu-start.pending). Wait for another Hex instance to finish starting, or remove the stale marker file manually and retry.",
          );
        }
        started.message = "Waiting for Hex GPU lock…";
        await deps.wait(RESTART_WAIT_MS * (0.5 + Math.random()));
        if (service !== started || closing || serviceSignal.aborted) {
          throw new Error("Hex was stopped.");
        }
      }
    };

    const upPromise = (async (): Promise<Route> => {
      await waitPrev.catch(() => undefined);
      if (service !== started || closing || serviceSignal.aborted) {
        throw new Error("Hex was stopped.");
      }
      const first = launch();
      const api = await handshake(first.child);
      const catalog = await catalogOf(api, serviceSignal);
      started.catalog = catalog;
      const chosen = chooseHexModels(catalog, selection);
      const hex = await bring(chosen.model, chosen.language, { hex: first, api });
      if (chosen.detector === undefined) return { hex, catalog };
      if (service !== started || closing || serviceSignal.aborted) {
        throw new Error("Hex was stopped.");
      }
      const detector = await bring(chosen.detector, "auto");
      return { hex, detector, letters: LETTERS[chosen.language], catalog };
    })().then(
      (route) => {
        started.phase = "ready";
        started.message = "Ready";
        return route;
      },
      (error: unknown) => {
        const gone = started.children.find((child) => child.exitCode !== null);
        started.phase = "failed";
        started.failedAt = deps.now();
        started.message = gone
          ? `Hex stopped while starting (exit ${gone.exitCode})${lastLine(stderr)}`
          : errorMessage(error);
        if (service === started) {
          started.children.forEach((child) => {
            void endChild(child);
          });
        }
        throw new Error(started.message);
      },
    );
    upPromise.catch(() => {});
    (started as { up: Promise<Route> }).up = upPromise;
    return started;
  };

  const ensure = (selection: HexSelection): RunningService | string => {
    const program = deps.resolveProgram(selection.hexPath);
    if (program === null) {
      return selection.hexPath === ""
        ? "Hex is not installed on this environment. Install Hex from anoma.ly/hex, or set the Hex program path in Settings → Voice."
        : "No Hex executable was found at the configured path.";
    }
    const key = selectionKey(program, selection);
    if (service?.key === key) {
      const died = service.children.some(
        (child) => child.exitCode !== null || child.signalCode !== null,
      );
      const shouldReplace =
        service.failedAt === null ? died : deps.now() - service.failedAt > RETRY_AFTER_MS;
      if (!shouldReplace) return service;
    } else {
      // Settings changed: end any open live sessions cleanly (their already-received text stays in drafts).
      for (const entry of lives.values()) entry.closed = true;
      lives.clear();
    }
    const prevStop = stopCurrentService(true, false);
    service = startService(key, configGen, program, selection, prevStop);
    return service;
  };

  const waitForRoute = async (up: Promise<Route>, signal: AbortSignal): Promise<Route> => {
    signal.throwIfAborted();
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error("Cancelled"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([up, cancelled]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  };

  const hear = async (
    selection: HexSelection,
    audioWav: Buffer,
    signal: AbortSignal,
    waitDownload: boolean,
    ownSpokenKey: string,
    told?: { readonly about: About; readonly mind: Mind },
    expectedGeneration?: number,
  ): Promise<string> => {
    if (
      signal.aborted ||
      closing ||
      (expectedGeneration !== undefined && expectedGeneration !== configGen)
    ) {
      throw new Error("Hex configuration changed or dictation was cancelled.");
    }
    const current = ensure(selection);
    if (typeof current === "string") throw new Error(current);
    if (!waitDownload && current.phase === "downloading") {
      throw new Error(`Hex isn't ready yet. ${current.message}`);
    }
    const combinedSignal = AbortSignal.any([signal, current.abort.signal]);
    const route = await waitForRoute(current.up, combinedSignal);
    const ask = async (hex: HexProcess) => {
      try {
        const response = await hexFetch(
          hex,
          `/transcriptions?${new URLSearchParams({ model: hex.model, language: hex.language })}`,
          {
            method: "POST",
            headers: { "content-type": "audio/wav" },
            body: new Uint8Array(audioWav.buffer, audioWav.byteOffset, audioWav.byteLength),
            signal: combinedSignal,
          },
          TRANSCRIBE_TIMEOUT_MS,
        );
        const body = (await response.json()) as { transcript?: unknown } | null;
        if (typeof body?.transcript !== "string") {
          throw new Error("Hex returned a response without a transcript.");
        }
        return body.transcript;
      } catch (error) {
        if ((error as { hexTimeout?: unknown })?.hexTimeout === true && service === current) {
          void stopCurrentService(false, false);
        }
        throw error;
      }
    };
    const { detector, letters } = route;
    if (!detector || !letters) return ask(route.hex);
    const { about, mind } = told ?? {
      about: { phrase: 0, ms: Math.max(0, (audioWav.length - 44) / 32) },
      mind: newMind(getOwnSpoken(ownSpokenKey)),
    };
    const text = await write(mind, about, {
      own: () => ask(route.hex),
      other: () => ask(detector),
      letters,
    });
    setOwnSpoken(ownSpokenKey, mind.own);
    return text;
  };

  // React to server settings changes: stop Hex when switching back to builtin or changing Hex settings.
  yield* serverSettings.streamChanges.pipe(
    Stream.runForEach((next) =>
      Effect.sync(() => {
        if (next.speechEngine !== "hex") {
          for (const entry of lives.values()) entry.closed = true;
          lives.clear();
          void stopCurrentService(true);
          return;
        }
        if (!service) {
          configGen += 1;
          return;
        }
        const nextSelection = selectionFromSettings(next);
        const program = deps.resolveProgram(nextSelection.hexPath);
        const nextKey = program ? selectionKey(program, nextSelection) : null;
        if (nextKey !== service.key) {
          for (const entry of lives.values()) entry.closed = true;
          lives.clear();
          void stopCurrentService(true, true);
        }
      }),
    ),
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      closing = true;
      lifetime.abort();
      for (const entry of lives.values()) entry.closed = true;
      lives.clear();
      await stopCurrentService(true);
    }),
  );

  const readSettings = serverSettings.getSettings.pipe(
    Effect.mapError((cause) => new HexServiceError({ message: errorMessage(cause) })),
  );

  const status: Effect.Effect<EnvironmentHexStatus, HexServiceError> = Effect.gen(function* () {
    const settings = yield* readSettings;
    const selection = selectionFromSettings(settings);
    const program = deps.resolveProgram(selection.hexPath);
    const baseSettings = {
      speechEngine: settings.speechEngine,
      hexLive: settings.hexLive,
      hexLanguage: settings.hexLanguage,
      hexModel: settings.hexModel,
      hexOtherModel: settings.hexOtherModel,
      hexOtherModelEnabled: settings.hexOtherModelEnabled,
      hexPath: settings.hexPath,
    };
    if (program === null) {
      return {
        available: false,
        phase: "unavailable" as const,
        message:
          selection.hexPath === ""
            ? "Hex is not installed on this environment."
            : "No Hex executable was found at the configured path.",
        resolvedPath: null,
        version: null,
        models: [],
        settings: baseSettings,
      };
    }

    // Only spawn/warm Hex when Hex is selected as the speech engine; when builtin is active,
    // report availability without loading GPU models unexpectedly.
    if (settings.speechEngine !== "hex") {
      return {
        available: true,
        phase: "idle" as const,
        message: "Hex is installed and ready to enable.",
        resolvedPath: program.path,
        version: program.version,
        models: [],
        settings: baseSettings,
      };
    }

    const current = ensure(selection);
    if (typeof current === "string") {
      return {
        available: false,
        phase: "unavailable" as const,
        message: current,
        resolvedPath: null,
        version: null,
        models: [],
        settings: baseSettings,
      };
    }
    // Wait briefly so initial handshake / catalog settles before replying to Settings UI.
    yield* Effect.promise(async () => {
      const until = deps.now() + STATUS_WAIT_MS;
      while (current.phase === "starting" && deps.now() < until) {
        await deps.wait(25);
      }
    });
    return {
      available: true,
      phase: current.phase,
      message: current.message,
      resolvedPath: current.program.path,
      version: current.program.version,
      models: current.catalog,
      settings: baseSettings,
    };
  });

  const transcribeFloat32Pcm = Effect.fn("HexService.transcribeFloat32Pcm")(function* (
    pcmBytes: Uint8Array,
    clientKey = "default",
  ) {
    const pcm = yield* Effect.try({
      try: () => decodeSpeechPcm(pcmBytes),
      catch: (cause) =>
        isSpeechInvalidAudioError(cause)
          ? cause
          : new HexServiceError({ message: errorMessage(cause) }),
    });
    if (pcm.length === 0) return "";
    const settings = yield* readSettings;
    const selection = selectionFromSettings(settings);
    const pcm16 = float32ToPcm16(pcm);
    const audioWav = wav([pcm16], pcm16.byteLength);
    const ownSpokenKey = `${clientKey}:${selection.model}:${selection.otherModel}`;
    const generation = configGen;
    return yield* Effect.tryPromise({
      try: (signal) =>
        hear(
          selection,
          audioWav,
          AbortSignal.any([signal, lifetime.signal]),
          true,
          ownSpokenKey,
          undefined,
          generation,
        ),
      catch: (cause) => new HexServiceError({ message: errorMessage(cause) }),
    });
  });

  const openLiveSession = Effect.fn("HexService.openLiveSession")(function* (input?: {
    readonly clientKey?: string | undefined;
  }) {
    const settings = yield* readSettings;
    if (settings.speechEngine !== "hex") {
      return yield* new HexServiceError({
        message: "Hex is not the active speech engine on this environment.",
      });
    }
    const selection = selectionFromSettings(settings);
    const now = deps.now();
    for (const [id, existing] of lives) {
      if (now - existing.touched > LIVE_IDLE_MS || existing.closed) lives.delete(id);
    }
    if (lives.size >= MAX_LIVE_SESSIONS) {
      return yield* new HexServiceError({
        message: "Too many live dictation sessions are open.",
      });
    }
    const current = ensure(selection);
    if (typeof current === "string") {
      return yield* new HexServiceError({ message: current });
    }
    if (current.phase === "failed") {
      return yield* new HexServiceError({ message: current.message });
    }
    if (current.phase === "downloading") {
      return yield* new HexServiceError({
        message: `Hex isn't ready yet. ${current.message}`,
      });
    }

    const sessionId = NodeCrypto.randomUUID();
    const clientKey = input?.clientKey?.trim() || "default";
    const ownSpokenKey = `${clientKey}:${selection.model}:${selection.otherModel}`;
    const entry: LiveEntry = {
      sessionId,
      generation: current.generation,
      selection,
      ownSpokenKey,
      session: new LiveSession(),
      mind: newMind(getOwnSpoken(ownSpokenKey)),
      busy: Promise.resolve(),
      seq: 0,
      touched: now,
      closed: false,
    };
    lives.set(sessionId, entry);

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        entry.closed = true;
        lives.delete(sessionId);
      }),
    );

    const liveSession: HexLiveSession = {
      sessionId,
      step: (pcm16Bytes, final) =>
        Effect.tryPromise({
          try: async (signal) => {
            if (entry.closed || !lives.has(sessionId)) {
              throw new Error("This live dictation session is no longer open.");
            }
            entry.touched = deps.now();
            const combinedSignal = AbortSignal.any([signal, lifetime.signal]);
            const raw = Buffer.from(
              pcm16Bytes.buffer,
              pcm16Bytes.byteOffset,
              pcm16Bytes.byteLength & ~1,
            );
            const listen = (audioWav: Buffer, about: About) =>
              hear(
                entry.selection,
                audioWav,
                combinedSignal,
                false,
                entry.ownSpokenKey,
                {
                  about,
                  mind: entry.mind,
                },
                entry.generation,
              ).catch(async (error: unknown) => {
                if (
                  !final ||
                  combinedSignal.aborted ||
                  entry.closed ||
                  entry.generation !== configGen
                ) {
                  throw error;
                }
                await deps.wait(300);
                if (combinedSignal.aborted || entry.closed || entry.generation !== configGen) {
                  throw error;
                }
                return hear(
                  entry.selection,
                  audioWav,
                  combinedSignal,
                  false,
                  entry.ownSpokenKey,
                  {
                    about,
                    mind: entry.mind,
                  },
                  entry.generation,
                );
              });
            const stepPromise = entry.busy.then(() => entry.session.push(raw, final, listen));
            entry.busy = stepPromise.catch(() => undefined);
            const reply = await stepPromise;
            entry.seq += 1;
            if (final) {
              entry.closed = true;
              lives.delete(sessionId);
            }
            return { sessionId, seq: entry.seq, ...reply };
          },
          catch: (cause) => {
            entry.closed = true;
            lives.delete(sessionId);
            return new HexServiceError({ message: errorMessage(cause) || "Hex failed." });
          },
        }),
      cancel: Effect.sync(() => {
        entry.closed = true;
        lives.delete(sessionId);
      }),
    };

    return liveSession;
  });

  return HexService.of({
    status,
    transcribeFloat32Pcm,
    openLiveSession,
  });
});

export const layer = Layer.effect(HexService, makeHexService());
