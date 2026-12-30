import type { LiveCallFailure } from "./liveCallFailure.ts";

export const liveProviders = ["gemini", "openai"] as const;
export type LiveProvider = (typeof liveProviders)[number];
export const liveProviderNames = { gemini: "Gemini Live", openai: "ChatGPT Live" } as const;
export const openaiLiveVoices = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
];
/** How long a call waits through a pause before it answers. */
export const livePatienceLevels = ["quick", "balanced", "patient"] as const;
export type LivePatience = (typeof livePatienceLevels)[number];
export type LivePreferences = {
  patience: LivePatience;
  captions: boolean;
  instructions: string;
  interruptible: boolean;
  voice: string;
  language: string;
  proactiveVideo: boolean;
};
export const defaultLivePreferences: LivePreferences = {
  patience: "balanced",
  captions: true,
  instructions: "",
  interruptible: true,
  voice: "Zephyr",
  language: "",
  proactiveVideo: false,
};

/** A socket a call lost and replaced, with the code and reason it closed with. */
export type LiveCallDrop = { at: number; code?: number; reason?: string };

/** Lightweight startup and turn-taking timings saved with a call for performance tracking. */
export type LiveCallTimings = {
  /** Time from tapping Call until native audio capture/playback started. */
  tapToAudioReadyMs?: number;
  /** Time from protocol session start until setupComplete / session.updated. */
  connectMs?: number;
  /** Time from protocol session start until the first played model audio chunk. */
  firstAudioMs?: number;
  /** Unprompted model audio chunks suppressed before the caller first spoke. */
  suppressedEarlyAudioChunks?: number;
  /** Recent turn-end to first model audio chunk latencies (ms), capped at 50 samples. */
  turnEndToFirstAudioMs?: number[];
};

export type LiveCallRecord = {
  provider?: LiveProvider;
  started: number;
  ended: number;
  thread: string;
  failed: boolean;
  failure?: LiveCallFailure;
  drops?: LiveCallDrop[];
  timings?: LiveCallTimings;
  visibleRowsAtStart?: number;
  threadSend?: {
    offered: boolean;
    attempts: {
      at: number;
      status: "pending" | "accepted" | "unconfirmed" | "unavailable" | "empty";
      runStatus?: string;
    }[];
  };
  threadSearch?: {
    offered: boolean;
    attempts: {
      at: number;
      matches: number | null;
      error?: "unavailable" | "search_failed" | "response_failed";
    }[];
  };
  transcript: { speaker: "user" | "model"; text: string }[];
  usage: Record<string, unknown>[];
};

export type LiveStorage = {
  read(key: string): string | null;
  write(key: string, value: string): void;
  keys(): string[];
};

export function liveNotebook(storage: LiveStorage) {
  const prefix = "t3.gemini-live.";
  const prefsKey = prefix + "preferences";
  const callPrefix = prefix + "call/";
  function read<T>(key: string, fallback: T): T {
    try {
      const value = storage.read(key);
      return value ? (JSON.parse(value) ?? fallback) : fallback;
    } catch {
      return fallback;
    }
  }
  const listeners = new Set<() => void>();
  function calls() {
    return storage
      .keys()
      .filter(
        (key) => key.startsWith(prefix) && (key.startsWith(callPrefix) || key.includes("/call/")),
      )
      .flatMap((key) => {
        const call = read<LiveCallRecord | null>(key, null);
        if (
          !call ||
          !Number.isFinite(call.started) ||
          !Number.isFinite(call.ended) ||
          !Array.isArray(call.usage) ||
          !Array.isArray(call.transcript)
        )
          return [];
        return [
          {
            ...call,
            key,
            thread: typeof call.thread === "string" ? call.thread : "",
            usage: call.usage.filter((entry) => entry && typeof entry === "object"),
            transcript: call.transcript.filter(
              (line) =>
                line &&
                typeof line.text === "string" &&
                (line.speaker === "user" || line.speaker === "model"),
            ),
          },
        ];
      })
      .sort((a, b) => b.started - a.started);
  }
  let snapshot: ReturnType<typeof calls> | undefined;
  function invalidateCalls() {
    snapshot = undefined;
    for (const listener of listeners) listener();
  }
  return {
    provider: (): LiveProvider =>
      read<string>(prefix + "provider", "gemini") === "openai" ? "openai" : "gemini",
    selectProvider: (provider: LiveProvider) => {
      storage.write(prefix + "provider", JSON.stringify(provider));
      for (const listener of listeners) listener();
    },
    preferences: (provider: LiveProvider = "gemini"): LivePreferences => {
      let saved = read<Partial<LivePreferences> | null>(
        provider === "openai" ? prefix + "openai-preferences" : prefsKey,
        null,
      );
      if (!saved && provider === "gemini") {
        for (const key of storage
          .keys()
          .filter((key) => key.startsWith(prefix) && key.endsWith("/preferences"))
          .sort()) {
          saved = read(key, null);
          if (saved) break;
        }
      }
      return {
        instructions: typeof saved?.instructions === "string" ? saved.instructions : "",
        language: typeof saved?.language === "string" ? saved.language : "",
        voice:
          typeof saved?.voice === "string" && saved.voice
            ? saved.voice
            : provider === "openai"
              ? "marin"
              : defaultLivePreferences.voice,
        proactiveVideo: saved?.proactiveVideo === true,
        interruptible: saved?.interruptible !== false,
        patience:
          saved?.patience && livePatienceLevels.includes(saved.patience)
            ? saved.patience
            : defaultLivePreferences.patience,
        captions: saved?.captions !== false,
      };
    },
    savePreferences: (value: LivePreferences, provider: LiveProvider = "gemini") =>
      storage.write(
        provider === "openai" ? prefix + "openai-preferences" : prefsKey,
        JSON.stringify(value),
      ),
    saveCall: (value: LiveCallRecord) => {
      storage.write(callPrefix + value.started, JSON.stringify(value));
      invalidateCalls();
    },
    calls: () => (snapshot ??= calls()),
    subscribeCalls: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invalidateCalls,
  };
}

function isDetails(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function tokenCount(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function liveCallTotals(call: LiveCallRecord) {
  let input = 0,
    output = 0,
    thinking = 0,
    total = 0,
    estimate = 0;
  let minUnknown = 0,
    maxUnknown = 0;
  let priced = call.usage.length > 0;
  for (const usage of call.usage) {
    const count = (key: string) => (typeof usage[key] === "number" ? usage[key] : 0);
    if (call.provider === "openai") {
      input += count("input_tokens");
      output += count("output_tokens");
      total += count("total_tokens");
      if (usage.model === "gpt-transcribe") {
        // $0.0045 a minute.
        if (usage.type === "duration" && Number.isFinite(usage.seconds))
          estimate += count("seconds") * 75;
        else priced = false;
        continue;
      }
      // Calls saved before gpt-transcribe.
      if (usage.model === "gpt-4o-mini-transcribe") {
        if (usage.type === "tokens" && Number.isFinite(usage.total_tokens)) {
          estimate += count("input_tokens") * 1.25 + count("output_tokens") * 5;
        } else priced = false;
        continue;
      }
      const ins = usage.input_token_details;
      const outs = usage.output_token_details;
      if (!isDetails(ins) || !isDetails(outs)) {
        priced = false;
        continue;
      }
      const cached = isDetails(ins.cached_tokens_details) ? ins.cached_tokens_details : {};
      let cachedSum = 0,
        inputSum = 0,
        outputSum = 0;
      for (const [key, rate, cacheRate, outRate] of [
        ["text_tokens", 4, 0.4, 24],
        ["audio_tokens", 32, 0.4, 64],
        ["image_tokens", 5, 0.5, 0],
      ] as const) {
        const hit = tokenCount(cached[key]);
        const incoming = tokenCount(ins[key]);
        const outgoing = tokenCount(outs[key]);
        cachedSum += hit;
        inputSum += incoming;
        outputSum += outgoing;
        estimate += (incoming - hit) * rate + hit * cacheRate + outgoing * outRate;
        if (hit > incoming) priced = false;
      }
      thinking += tokenCount(outs.reasoning_tokens);
      if (
        inputSum !== count("input_tokens") ||
        cachedSum !== tokenCount(ins.cached_tokens) ||
        outputSum > count("output_tokens")
      )
        priced = false;
      estimate += (count("output_tokens") - outputSum) * 24;
      continue;
    }
    const prompt = count("promptTokenCount");
    const response = count("responseTokenCount") || count("candidatesTokenCount");
    const thoughts = count("thoughtsTokenCount");
    input += prompt;
    output += response;
    thinking += thoughts;
    total += count("totalTokenCount");
    estimate += thoughts * 4.5;
    for (const [details, expected, rates] of [
      [usage.promptTokensDetails, prompt, { TEXT: 0.75, AUDIO: 3, IMAGE: 1, VIDEO: 1 }],
      [
        usage.responseTokensDetails ?? usage.candidatesTokensDetails,
        response,
        { TEXT: 4.5, AUDIO: 12 },
      ],
    ] as const) {
      let accounted = 0;
      for (const item of Array.isArray(details) ? details : []) {
        const rate = (rates as Record<string, number>)[item?.modality];
        if (typeof rate !== "number" || typeof item.tokenCount !== "number") continue;
        estimate += item.tokenCount * rate;
        accounted += item.tokenCount;
      }
      if (accounted > expected) priced = false;
      const missing = Math.max(0, expected - accounted);
      minUnknown += missing * Math.min(...Object.values(rates));
      maxUnknown += missing * Math.max(...Object.values(rates));
    }
    if (
      !Number.isFinite(usage.totalTokenCount) ||
      count("toolUsePromptTokenCount") ||
      count("cachedContentTokenCount")
    )
      priced = false;
  }
  return {
    input,
    output,
    thinking,
    total,
    usd: priced
      ? {
          min: (estimate + minUnknown) / 1_000_000,
          max: (estimate + maxUnknown) / 1_000_000,
        }
      : null,
  };
}

export function formatLiveCost(cost: ReturnType<typeof liveCallTotals>["usd"]) {
  if (!cost) return "-";
  const format = (value: number) => "$" + value.toFixed(5);
  return format(cost.min) === format(cost.max)
    ? format(cost.min)
    : format(cost.min) + " \u2013 " + format(cost.max);
}

export function liveHistoryCost(calls: readonly LiveCallRecord[]) {
  const total = { min: 0, max: 0 };
  let priced = 0;
  for (const call of calls) {
    const cost = liveCallTotals(call).usd;
    if (!cost) continue;
    priced++;
    total.min += cost.min;
    total.max += cost.max;
  }
  return { usd: priced || !calls.length ? total : null, unpriced: calls.length - priced };
}
