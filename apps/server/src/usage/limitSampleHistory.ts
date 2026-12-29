import type { ServerProvider } from "@t3tools/contracts/server";
import { USAGE_ATTRIBUTION_MAX_DAYS, UsageLimitSample } from "@t3tools/contracts/usageAttribution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

/** Subscription percentages over time: providers only report the current one. */
const LIMIT_SAMPLES_FILE_NAME = "usage-limit-samples.jsonl";

const MIN_CHANGE_PERCENT = 0.5;
/** Providers that recompute a reset time on every read drift by seconds, not hours. */
const RESET_DRIFT_MS = 3_600_000;

const SampleLine = Schema.fromJsonString(UsageLimitSample);
const decodeSample = Schema.decodeUnknownOption(SampleLine);
const encodeSample = Schema.encodeSync(SampleLine);

const keyOf = (sample: UsageLimitSample) => `${sample.instanceId}\u0000${sample.windowId}`;

export const readLimitSamples = Effect.fn("limitSampleHistory.read")(function* (
  stateDir: string,
  sinceMs: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(path.join(stateDir, LIMIT_SAMPLES_FILE_NAME))
    .pipe(Effect.orElseSucceed(() => ""));
  const samples: UsageLimitSample[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const sample = decodeSample(line);
    if (sample._tag === "Some" && Date.parse(sample.value.at) >= sinceMs) {
      samples.push(sample.value);
    }
  }
  return samples;
});

function movedSince(sample: UsageLimitSample, last: UsageLimitSample) {
  if (Math.abs(sample.usedPercent - last.usedPercent) >= MIN_CHANGE_PERCENT) return true;
  if (sample.resetsAt === undefined || last.resetsAt === undefined) return false;
  return Math.abs(Date.parse(sample.resetsAt) - Date.parse(last.resetsAt)) > RESET_DRIFT_MS;
}

/**
 * The lines to add for one provider list. An unchanged reading is held back and written only
 * before the next change, which bounds when that change happened.
 */
function collectLimitSamples(
  providers: ReadonlyArray<ServerProvider>,
  written: Map<string, UsageLimitSample>,
  held: Map<string, UsageLimitSample>,
) {
  const lines: UsageLimitSample[] = [];
  for (const provider of providers) {
    const limits = provider.usageLimits;
    if (!limits) continue;
    for (const window of limits.windows) {
      const sample: UsageLimitSample = {
        at: limits.checkedAt,
        instanceId: provider.instanceId,
        windowId: window.id,
        usedPercent: Math.round(window.usedPercent * 100) / 100,
        ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
      };
      const key = keyOf(sample);
      const last = held.get(key) ?? written.get(key);
      if (last && Date.parse(sample.at) <= Date.parse(last.at)) continue;
      const previous = written.get(key);
      if (previous && !movedSince(sample, previous)) {
        held.set(key, sample);
        continue;
      }
      const unchanged = held.get(key);
      if (unchanged) lines.push(unchanged);
      held.delete(key);
      written.set(key, sample);
      lines.push(sample);
    }
  }
  return lines;
}

const toText = (samples: ReadonlyArray<UsageLimitSample>) =>
  samples.map((sample) => `${encodeSample(sample)}\n`).join("");

export const record = Effect.gen(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, LIMIT_SAMPLES_FILE_NAME);

  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const kept = yield* readLimitSamples(stateDir, nowMs - USAGE_ATTRIBUTION_MAX_DAYS * 86_400_000);
  const written = new Map(kept.map((sample) => [keyOf(sample), sample]));
  const held = new Map<string, UsageLimitSample>();
  if (kept.length > 0) {
    yield* fileSystem.writeFileString(filePath, toText(kept)).pipe(Effect.ignore);
  }

  const append = (providers: ReadonlyArray<ServerProvider>) => {
    const lines = collectLimitSamples(providers, written, held);
    return lines.length === 0
      ? Effect.void
      : fileSystem
          .writeFileString(filePath, toText(lines), { flag: "a" })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not save usage limit readings", cause),
            ),
          );
  };
  yield* Stream.concat(Stream.fromEffect(registry.getProviders), registry.streamChanges).pipe(
    Stream.runForEach(append),
    Effect.forkScoped,
  );
});
