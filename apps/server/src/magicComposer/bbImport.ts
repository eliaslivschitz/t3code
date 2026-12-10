import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";

import {
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type MagicComposerRotationEntry,
  type MagicComposerSettingsPatch,
  type OrchestrationProjectShell,
  type ServerProvider,
} from "@t3tools/contracts";

/** BB's provider ids, mapped to the T3 driver that runs the same CLI. */
const BB_PROVIDER_DRIVERS: Readonly<Record<string, string>> = {
  codex: "codex",
  "claude-code": "claudeAgent",
  "antigravity-cli": "antigravity",
  "acp-grok": "grok",
};

/** T3 Code itself, or a fork of it: the system project when none is picked. */
export const isT3CodeRepository = (project: {
  readonly repositoryIdentity?: { readonly canonicalKey: string } | null | undefined;
}): boolean => project.repositoryIdentity?.canonicalKey.endsWith("/t3code") === true;

export interface BbMagicComposeStore {
  readonly preferences: unknown;
  readonly scope: unknown;
  readonly rotation: unknown;
}

export function defaultBbDatabasePath(): string {
  return `${NodeOS.homedir()}/.bb/bb.db`;
}

/** Reads BB's Magic Compose plugin storage. Read-only: BB may be running. */
export function readBbMagicComposeStore(databasePath: string): BbMagicComposeStore {
  const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = database
      .prepare("select key, value from plugin_kv where plugin_id = 'magic-compose'")
      .all();
    const parsed = new Map(rows.map((row) => [String(row.key), safeJson(String(row.value))]));
    return {
      preferences: parsed.get("preferences"),
      scope: parsed.get("scope"),
      rotation: parsed.get("rotation"),
    };
  } finally {
    database.close();
  }
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export interface BbImportPlan {
  readonly patch: MagicComposerSettingsPatch;
  readonly importedRotation: number;
  readonly importedInstructions: number;
  readonly systemProject: boolean;
  readonly skipped: ReadonlyArray<string>;
}

export function planBbImport(input: {
  readonly store: BbMagicComposeStore;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly currentSystemProjectIds: ReadonlyArray<string>;
}): BbImportPlan {
  const skipped: string[] = [];
  const rotation: MagicComposerRotationEntry[] = [];
  const seen = new Set<string>();
  const rows = Array.isArray(input.store.rotation) ? input.store.rotation : [];

  for (const raw of rows) {
    const row = record(raw);
    const providerId = text(row.providerId, 200);
    const model = text(row.model, 200);
    if (providerId === "" || model === "") continue;
    const label = `${providerId}/${model}`;
    const driver = BB_PROVIDER_DRIVERS[providerId];
    const provider = input.providers.find(
      (candidate) =>
        candidate.driver === driver &&
        candidate.models.some((entry) => entry.slug === model || entry.aliases?.includes(model)),
    );
    const slug = provider?.models.find(
      (entry) => entry.slug === model || entry.aliases?.includes(model),
    )?.slug;
    const key = `${provider?.instanceId}:${slug}`;
    if (provider === undefined || slug === undefined || seen.has(key)) {
      if (provider === undefined || slug === undefined) skipped.push(label);
      continue;
    }
    if (rotation.length >= MAGIC_COMPOSER_MAX_ROTATION_ENTRIES) {
      skipped.push(label);
      continue;
    }
    seen.add(key);
    const effort = text(row.reasoningLevel, 40);
    rotation.push({
      instanceId: provider.instanceId,
      model: slug,
      note: text(row.note, MAGIC_COMPOSER_NOTE_MAX_CHARS),
      effort: effort === "" ? null : effort,
    });
  }

  const preferences = record(input.store.preferences);
  const instructions = text(preferences.generalInstructions, MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS);
  const projectInstructions = text(
    preferences.projectInstructions,
    MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  );
  const modelInstructions = text(
    preferences.modelInstructions,
    MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS,
  );

  const levels = record(input.store.scope).reasoningLevels;
  const allowedEfforts = Array.isArray(levels)
    ? levels.filter(
        (level): level is string =>
          typeof level === "string" &&
          (MAGIC_COMPOSER_EFFORT_LEVELS as ReadonlyArray<string>).includes(level),
      )
    : [];

  const t3Project =
    input.currentSystemProjectIds.length === 0
      ? input.projects.find(isT3CodeRepository)
      : undefined;

  const patch: MagicComposerSettingsPatch = {
    ...(rotation.length > 0 ? { modelRotation: rotation } : {}),
    ...(instructions !== "" ? { instructions } : {}),
    ...(projectInstructions !== "" ? { projectInstructions } : {}),
    ...(modelInstructions !== "" ? { modelInstructions } : {}),
    ...(allowedEfforts.length > 0 ? { allowedEfforts } : {}),
    ...(t3Project !== undefined ? { systemProjectIds: [t3Project.id] } : {}),
  };

  return {
    patch,
    importedRotation: rotation.length,
    importedInstructions: [instructions, projectInstructions, modelInstructions].filter(
      (value) => value !== "",
    ).length,
    systemProject: t3Project !== undefined,
    skipped,
  };
}
