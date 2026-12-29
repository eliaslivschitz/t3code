import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CloudSpeechSynthesisProvider,
  ReadAloudSettings,
  SPEECH_SYNTHESIS_MAX_TEXT,
  type SpeechSynthesisCatalog,
  type SpeechSynthesisProvider,
} from "@t3tools/contracts/readAloud";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { getSpeechSynthesisModels } from "../voice-input/environment.ts";
import type { StudioAloudOps, StudioAloudTopics, StudioSpeechCatalog } from "./aloudProtocol.ts";
import { applyChanges } from "./changes.ts";
import { Changes, Paths } from "./coreHandlers.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import {
  StudioError,
  type OpHandlers,
  type StudioHost,
  type StudioReadAloud,
  type TopicHandlers,
} from "./host.ts";
import type { Json } from "./protocol.ts";

const SAMPLE = "studio";
const hasAloud = (host: StudioHost) => host.readAloud !== undefined && host.voice !== undefined;

const KEYS = [
  "provider",
  "environmentId",
  "model",
  "voice",
  "speed",
  "skipCodeBlocks",
  "skipAddresses",
  "shortenLists",
  "auto",
  "backgroundPlayback",
] as const satisfies readonly (keyof ReadAloudSettings)[];
function keyOf(path: string) {
  const key = KEYS.find((name) => path === `aloud.${name}`);
  if (!key) throw new StudioError("unsupported", `The studio does not open ${path}`);
  return key;
}
const valuesOf = (
  settings: ReadAloudSettings,
  { background }: StudioReadAloud,
  paths: readonly string[],
): StudioValues =>
  Object.fromEntries(
    paths.map((path) => {
      const key = keyOf(path);
      return [path, key === "backgroundPlayback" && !background ? null : (settings[key] ?? null)];
    }),
  );

const isSettings = Schema.is(ReadAloudSettings);
const isCloud = Schema.is(CloudSpeechSynthesisProvider);
/** What is saved with other values in it, when this page may choose them. */
function settingsWith(saved: ReadAloudSettings, values: Readonly<Record<string, Json>>) {
  const next: unknown = {
    ...saved,
    ...Object.fromEntries(
      Object.entries(values).flatMap(([path, value]) =>
        // Only the computer may be none. Anything else that is missing stays as it is saved.
        value === null && keyOf(path) !== "environmentId" ? [] : [[keyOf(path), value]],
      ),
    ),
  };
  if (!isSettings(next)) throw new StudioError("failed", "Read aloud cannot work that way");
  if (
    isCloud(next.provider) &&
    (next.provider !== saved.provider || next.environmentId !== saved.environmentId)
  )
    throw new StudioError("forbidden", "Sending text to a cloud service is agreed to in settings");
  return next;
}

async function saveAloud({ readAloud }: StudioHost, changes: readonly StudioChange[]) {
  const device = readAloud!,
    paths = changes.map((change) => change.path),
    saved = await device.read(),
    current = valuesOf(saved, device, paths),
    merged = applyChanges(current, changes);
  if (merged.conflicts)
    throw new StudioError("conflict", "Someone changed this meanwhile", current);
  const next = settingsWith(saved, merged.values);
  // What is being read now would go on with the old voice.
  device.controller.stop();
  await device.save(next);
  return valuesOf(await device.read(), device, paths);
}

function catalogOf(catalog: SpeechSynthesisCatalog): StudioSpeechCatalog {
  return {
    failed: catalog.error !== undefined,
    defaultModel: catalog.defaultModel,
    choosesVoice: catalog.supportsVoiceSelection,
    models: catalog.models.map(({ id, name, install, voices, voiceNames }) => ({
      id,
      name,
      ready: install === undefined || install.state === "installed",
      voices: voices.map((voice) => [voice, voiceNames?.[voice] ?? voice] as const),
    })),
  };
}
const NO_ANSWER: StudioSpeechCatalog = {
  failed: true,
  defaultModel: "",
  choosesVoice: false,
  models: [],
};

export const aloudOps: OpHandlers<StudioAloudOps> = {
  "aloud.save": {
    local: true,
    offered: hasAloud,
    input: Changes,
    run: ({ host }, { changes }) => saveAloud(host, changes),
  },
  "aloud.try": {
    local: true,
    offered: hasAloud,
    input: Schema.Struct({
      text: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(SPEECH_SYNTHESIS_MAX_TEXT),
      ),
      values: Schema.Record(Schema.String, Schema.Unknown as unknown as Schema.Codec<Json>),
    }),
    run: async ({ host }, { text, values }) => {
      const { read, controller } = host.readAloud!;
      // How it goes is told by `aloud.state`.
      void controller.start(SAMPLE, text, settingsWith(await read(), values));
      return null;
    },
  },
  "aloud.stop": {
    local: true,
    offered: hasAloud,
    input: Schema.Null,
    run: async ({ host }) => {
      stopSample(host.readAloud!);
      return null;
    },
  },
};
/** Stops the sample, and never a reply that is read in a chat. */
function stopSample({ controller }: StudioReadAloud) {
  if (controller.getSnapshot().id === SAMPLE) controller.stop();
}

export const aloudTopics: TopicHandlers<StudioAloudTopics> = {
  aloud: {
    local: true,
    offered: hasAloud,
    input: Paths,
    watch: ({ host }, { paths }, emit) => {
      const device = host.readAloud!;
      for (const path of paths) keyOf(path);
      let latest = 0;
      const again = () => {
        const mine = (latest += 1);
        void device.read().then(
          (settings) => {
            if (mine === latest) emit(valuesOf(settings, device, paths));
          },
          (error: unknown) => {
            if (mine === latest) emit.lose(error);
          },
        );
      };
      const stop = device.onChanged(again);
      again();
      return () => {
        latest = -1;
        stop();
      };
    },
  },
  "aloud.voices": {
    local: true,
    offered: hasAloud,
    input: Schema.Null,
    watch: ({ host }, _input, emit) => {
      void host.readAloud!.voices().then(emit, emit.lose);
      return () => undefined;
    },
  },
  "aloud.catalogs": {
    local: true,
    offered: hasAloud,
    input: Schema.Null,
    watch: ({ host, signal }, _input, emit) => {
      const { registry, presentations, session } = host,
        found = new Map<string, StudioSpeechCatalog>(),
        asked = new Set<string>();
      const ask = (provider: SpeechSynthesisProvider, computer: EnvironmentId) => {
        const place = `${provider}:${computer}`,
          prepared = Option.getOrNull(registry.get(session.preparedConnectionValueAtom(computer)));
        if (prepared === null || asked.has(place)) return;
        asked.add(place);
        const tell = (catalog: StudioSpeechCatalog) => {
          if (signal.aborted) return;
          found.set(place, catalog);
          emit(Object.fromEntries(found));
        };
        void host.voice!.run(getSpeechSynthesisModels(prepared, provider), signal).then(
          (catalog) => tell(catalogOf(catalog)),
          () => tell(NO_ANSWER),
        );
      };
      const look = () => {
        for (const [id, { connection }] of registry.get(presentations.presentationsAtom))
          if (connection.phase === "connected") ask("local", id);
        void host.readAloud!.read().then(
          ({ provider, environmentId }) => {
            if (isCloud(provider) && environmentId) ask(provider, environmentId);
          },
          () => undefined,
        );
      };
      emit({});
      const stops = [
        host.readAloud!.onChanged(look),
        registry.subscribe(presentations.presentationsAtom, look, { immediate: true }),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  },
  "aloud.state": {
    local: true,
    offered: hasAloud,
    input: Schema.Null,
    watch: ({ host }, _input, emit) => {
      const { controller } = host.readAloud!,
        tell = () => {
          const { id, status, error } = controller.getSnapshot();
          emit(id === SAMPLE ? { status, error: error ?? null } : { status: "idle", error: null });
        },
        stop = controller.subscribe(tell);
      tell();
      return () => {
        stop();
        stopSample(host.readAloud!);
      };
    },
  },
};
