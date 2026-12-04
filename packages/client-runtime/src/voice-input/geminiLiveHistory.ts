export const liveThinkingLevels = ["MINIMAL", "LOW", "MEDIUM", "HIGH"] as const;
export type LivePreferences = {
  instructions: string;
  interruptible: boolean;
  voice: string;
  language: string;
  proactiveVideo: boolean;
  thinking: (typeof liveThinkingLevels)[number];
};
export const defaultLivePreferences: LivePreferences = {
  instructions: "",
  interruptible: true,
  voice: "Zephyr",
  language: "",
  proactiveVideo: false,
  thinking: "MINIMAL",
};

export type LiveCallRecord = {
  started: number;
  ended: number;
  thread: string;
  failed: boolean;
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
  return {
    preferences: (): LivePreferences => {
      const saved = read<Partial<LivePreferences> | null>(prefsKey, null);
      if (saved) return { ...defaultLivePreferences, ...saved };
      const legacyKey = storage
        .keys()
        .filter((key) => key.startsWith(prefix) && key.endsWith("/preferences"))
        .sort()[0];
      return { ...defaultLivePreferences, ...(legacyKey ? read(legacyKey, {}) : {}) };
    },
    savePreferences: (value: LivePreferences) => storage.write(prefsKey, JSON.stringify(value)),
    saveCall: (value: LiveCallRecord) =>
      storage.write(callPrefix + value.started, JSON.stringify(value)),
    calls: () =>
      storage
        .keys()
        .filter(
          (key) => (key.startsWith(prefix) && key.includes("/call/")) || key.startsWith(callPrefix),
        )
        .flatMap((key) => read<LiveCallRecord | null>(key, null) ?? [])
        .sort((a, b) => b.started - a.started),
  };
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
  for (const call of calls) {
    const cost = liveCallTotals(call).usd;
    if (!cost) return null;
    total.min += cost.min;
    total.max += cost.max;
  }
  return total;
}
