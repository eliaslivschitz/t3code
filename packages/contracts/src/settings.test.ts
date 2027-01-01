import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "./auth.ts";
import { DEFAULT_CAMERA_TAKES_SETTINGS } from "./cameraTakes.ts";
import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { EnvironmentId, type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  MagicComposerAssessInput,
  MagicComposerAssessResult,
  MagicComposerComposeInput,
  MagicComposerComposeResult,
  MagicComposerDeliverInput,
} from "./magicComposer.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientServerSettingsPatch,
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeUnknownServerSettings = Schema.encodeUnknownSync(ServerSettings);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("voice settings", () => {
  it("does not import voice consent from ordinary device preferences", () => {
    const imported = {
      voiceTranscriptionEnvironmentId: "env-1",
      voiceTranscriptionDestination: { kind: "environment", environmentId: "env-1" },
      speechPostProcessingEnabled: true,
    };
    expect(decodeClientSettings({}).speechSilenceFiltering).toBe(true);
    expect(decodeClientSettings({}).speechStreaming).toBe(true);
    expect(decodeClientSettings({ speechStreaming: false }).speechStreaming).toBe(false);
    expect(decodeClientSettings({ speechSilenceFiltering: false }).speechSilenceFiltering).toBe(
      false,
    );
    for (const key of Object.keys(imported)) {
      expect(decodeClientSettings(imported)).not.toHaveProperty(key);
    }
  });

  it("keeps the correction cue personal and project vocabulary on the environment", () => {
    expect(decodeClientSettings({}).speechCorrectionWord).toBe("");
    expect(() => decodeClientSettings({ speechCorrectionWord: "x".repeat(51) })).toThrow();
    expect(DEFAULT_SERVER_SETTINGS.speechProjectCustomWords).toEqual([]);
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("speechProjectCustomWords");
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

describe("Hex dictation server settings", () => {
  it("defaults to builtin engine with BB Hex defaults and requires providers scope for hexPath", () => {
    const defaults = decodeServerSettings({});
    expect(defaults.speechEngine).toBe("builtin");
    expect(defaults.hexLive).toBe(true);
    expect(defaults.hexLanguage).toBe("auto");
    expect(defaults.hexModel).toBe("ivrit_whisper_large_v3_turbo");
    expect(defaults.hexOtherModel).toBe("whisper_large_v3_turbo");
    expect(defaults.hexOtherModelEnabled).toBe(true);
    expect(defaults.hexPath).toBe("");

    expect(requiredScopesForServerSettingsPatch({ speechEngine: "hex", hexLive: false })).toEqual([
      AuthSettingsWriteScope,
    ]);
    expect(requiredScopesForServerSettingsPatch({ hexPath: "C:\\hex\\hex.exe" })).toEqual([
      AuthProvidersManageScope,
    ]);
  });
});

describe("Magic Composer server settings", () => {
  it("defaults Magic Composer settings and lets clients patch magicComposer without topGit.path", () => {
    const defaults = decodeServerSettings({});
    expect(defaults.topGit).toEqual({ path: "" });
    expect(defaults.magicComposer).toEqual(DEFAULT_MAGIC_COMPOSER_SETTINGS);

    // Legacy stored `splitMode: "off"` decodes as disabled so the split check never silently re-enables.
    expect(
      decodeServerSettings({
        magicComposer: { enabled: true, splitMode: "off" },
      }).magicComposer.enabled,
    ).toBe(false);

    // The retired suggest threshold in an older settings.json is dropped, not rejected.
    expect(decodeServerSettings({ magicComposer: { minConfidence: 0.6 } }).magicComposer).toEqual(
      DEFAULT_MAGIC_COMPOSER_SETTINGS,
    );

    // Sparse settings after stripping defaults must encode cleanly when writing settings.json.
    expect(encodeUnknownServerSettings({ magicComposer: { enabled: true } })).toEqual({
      magicComposer: { enabled: true },
    });

    expect(
      decodeClientServerSettingsPatch({
        topGit: {
          path: "/tmp/should-be-dropped",
          personalView: true,
        },
        magicComposer: {
          autoConfidence: 0.9,
          detailLevel: "expanded",
          instructions: "Ask before splitting UI work.",
        },
      }),
    ).toEqual({
      magicComposer: {
        autoConfidence: 0.9,
        detailLevel: "expanded",
        instructions: "Ask before splitting UI work.",
      },
    });

    expect(
      requiredScopesForServerSettingsPatch({
        magicComposer: { enabled: true },
      }),
    ).toEqual([AuthSettingsWriteScope]);
  });

  it("decodes hook rules with completed outcomes and gates hook actions on operate scope", () => {
    const rule = {
      id: "r1",
      name: "Run tests",
      enabled: true,
      scope: { type: "global" },
      on: "run_settled",
      action: "script",
      script: { scriptId: "test" },
    } as const;
    const decoded = decodeServerSettings({ lifecycleHooks: { rules: [rule] } }).lifecycleHooks;
    expect(decoded.rules[0]?.outcomes).toEqual(["completed"]);
    expect(decoded.maxActiveRunsPerThread).toBe(3);
    const patch = decodeServerSettingsPatch({
      lifecycleHooks: { rules: [rule] },
    });
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual([
      AuthSettingsWriteScope,
      AuthOrchestrationOperateScope,
    ]);
    const agentsRule = {
      id: "r2",
      name: "Review",
      enabled: true,
      scope: { type: "global" },
      on: "run_settled",
      action: "off",
      agents: { prompt: "Review", reviewers: [{}], runtimeMode: "full-access" },
    } as const;
    expect(
      requiredScopesForServerSettingsPatch(
        decodeServerSettingsPatch({ lifecycleHooks: { rules: [agentsRule] } }),
      ),
    ).toEqual([AuthSettingsWriteScope, AuthOrchestrationOperateScope]);
    const textRule = {
      ...rule,
      on: "turn_starting",
      action: "text",
      text: { template: "Answer briefly", to: { type: "context" } },
    } as const;
    expect(
      requiredScopesForServerSettingsPatch(
        decodeServerSettingsPatch({ lifecycleHooks: { turns: [textRule] } }),
      ),
    ).toEqual([AuthSettingsWriteScope, AuthOrchestrationOperateScope]);
    expect(() =>
      decodeServerSettings({ lifecycleHooks: { rules: [rule, { ...rule, name: "Again" }] } }),
    ).toThrow();
    expect(
      requiredScopesForServerSettingsPatch({ lifecycleHooks: { maxActiveRunsPerThread: 2 } }),
    ).toEqual([AuthSettingsWriteScope]);
  });

  it("turns off only a camera step it cannot read, and gates the agent step on operate scope", () => {
    const { cameraTakes } = decodeServerSettings({
      cameraTakes: {
        sound: { denoise: true, loudness: false },
        captions: { style: "from-a-newer-app", position: null },
      },
    });
    expect(cameraTakes).toEqual({
      ...DEFAULT_CAMERA_TAKES_SETTINGS,
      sound: { denoise: true, loudness: false },
    });
    const scopes = (patch: unknown) =>
      requiredScopesForServerSettingsPatch(decodeServerSettingsPatch({ cameraTakes: patch }));
    expect(scopes({ title: false, agent: null })).toEqual([AuthSettingsWriteScope]);
    expect(scopes({ agent: { prompt: "Suggest hooks", modelSelection: null } })).toEqual([
      AuthSettingsWriteScope,
      AuthOrchestrationOperateScope,
    ]);
  });

  it("asks for a synced setting the authority that the same change needs by hand", () => {
    const scopes = (key: string, value: unknown) =>
      requiredScopesForServerSettingsPatch({ syncUserSettings: [{ key, value }] });
    const runsCommands = [AuthSettingsWriteScope, AuthOrchestrationOperateScope];
    const action = { id: "test", name: "Test", command: "npm test" };
    expect(scopes("defaultProjectScripts.test", action)).toEqual(runsCommands);
    expect(scopes("project.app.projectScripts.test", action)).toEqual(runsCommands);
    expect(scopes("project.app.projectScripts", ["test"])).toEqual(runsCommands);
    expect(scopes("lifecycleHooks.rules.test", { action: "decision" })).toEqual(runsCommands);
    expect(scopes("mcpServers.github", "off")).toEqual([AuthProvidersManageScope]);
    expect(scopes("workflowsEnabled", true)).toEqual([AuthSettingsWriteScope]);
  });

  it("round-trips a model rotation with notes through a sparse settings.json write", () => {
    const rotation = [
      { instanceId: "codex", model: "gpt-6.2-sol", note: "Go-to coding model.", effort: "low" },
      { instanceId: "claudeAgent", model: "claude-opus-5-5", note: "", effort: null },
    ];
    const decoded = decodeServerSettings({
      magicComposer: { modelRotation: rotation, systemProjectIds: ["project-t3"] },
    }).magicComposer;
    expect(decoded.modelRotation).toEqual(rotation);
    expect(decoded.systemProjectIds).toEqual(["project-t3"]);
    expect(decoded.allowedEfforts).toEqual(DEFAULT_MAGIC_COMPOSER_SETTINGS.allowedEfforts);
    expect(decoded.detailLevel).toBe("compact");
    expect(encodeUnknownServerSettings({ magicComposer: { modelRotation: rotation } })).toEqual({
      magicComposer: { modelRotation: rotation },
    });
    expect(
      decodeServerSettings({ magicComposer: { ...decoded, detailLevel: "expanded" } }).magicComposer
        .detailLevel,
    ).toBe("expanded");
  });

  it("keeps added Magic Composer settings unset and clears a model without stale fields", () => {
    expect(decodeServerSettings({}).magicComposer).toEqual(DEFAULT_MAGIC_COMPOSER_SETTINGS);
    expect(
      decodeServerSettings({ magicComposer: { autoConfidence: 0 } }).magicComposer.autoConfidence,
    ).toBe(0);
    expect(() => decodeServerSettings({ magicComposer: { autoConfidence: -0.01 } })).toThrow();
    expect(() => decodeServerSettings({ magicComposer: { pipeline: [] } })).toThrow();
    expect(() => decodeServerSettings({ magicComposer: { undoMs: -1 } })).toThrow();
    expect(() => decodeServerSettings({ magicComposer: { undoMs: 2_147_483_648 } })).toThrow();
    expect(() => decodeServerSettings({ magicComposer: { undoAction: "drop" } })).toThrow();
    expect(() => decodeServerSettings({ magicComposer: { onNoDecision: "send" } })).toThrow();
    expect(() => decodeServerSettings({ magicComposer: { onDependency: "fail" } })).toThrow();
    expect(decodeServerSettings({ magicComposer: { undoMs: 60_001 } }).magicComposer.undoMs).toBe(
      60_001,
    );
    expect(
      decodeServerSettings({ magicComposer: { undoMs: 2_147_483_647 } }).magicComposer.undoMs,
    ).toBe(2_147_483_647);
    const stages = [
      "agent",
      "engine",
      "agent",
      "engine",
      "agent",
      "engine",
      "agent",
      "engine",
      "agent",
    ];
    expect(
      decodeServerSettings({ magicComposer: { pipeline: stages } }).magicComposer.pipeline,
    ).toEqual(stages);

    // A client older than the server must still connect when a saved destination is new to it.
    expect(
      decodeServerSettings({
        magicComposer: { allowedDestinations: ["here", "futureDestination", "new"] },
      }).magicComposer.allowedDestinations,
    ).toEqual(["here", "new"]);
    // The same goes for a question that it cannot read, and an answer that does something new to it.
    const split = { _tag: "split", id: "s", before: 0, rule: "", sure: 0.75, unsure: "confirm" };
    const choice = (id: string, effect: object) => ({
      _tag: "choice",
      id,
      before: null,
      ask: "Is it a bug?",
      sure: 0.8,
      unsure: "continue",
      answers: [
        { text: "yes", effect },
        { text: "no", effect: { _tag: "nothing" } },
      ],
    });
    const asks = choice("a", { _tag: "destinations", kinds: ["new"] });
    const questions = [split, { ...split, _tag: "grade" }, choice("b", { _tag: "newer" }), asks];
    const known = decodeServerSettings({ magicComposer: { questions } }).magicComposer;
    expect(known.questions).toEqual([split, asks]);
    expect(encodeUnknownServerSettings({ magicComposer: known })).toMatchObject({
      magicComposer: { questions: [split, asks] },
    });

    const saved = decodeServerSettings({
      magicComposer: {
        pipeline: ["agent", "engine", "agent"],
        requireConfirmation: true,
        undoMs: 6_000,
        useMemory: false,
        recordTasks: true,
        openDestination: true,
        allowedDestinations: [],
        agentModelSelection: null,
        undoAction: "keepDraft",
        onNoDecision: "hold",
        onDependency: "review",
      },
    }).magicComposer;
    expect(saved.pipeline).toEqual(["agent", "engine", "agent"]);
    expect(saved.allowedDestinations).toEqual([]);
    expect(saved.agentModelSelection).toBeNull();
    expect(saved.requireConfirmation).toBe(true);
    expect(saved.undoMs).toBe(6_000);
    expect(saved.useMemory).toBe(false);
    expect(saved.recordTasks).toBe(true);
    expect(saved.openDestination).toBe(true);
    expect(saved.undoAction).toBe("keepDraft");
    expect(saved.onNoDecision).toBe("hold");
    expect(saved.onDependency).toBe("review");
    expect(saved.enabled).toBe(false);
    expect(
      encodeUnknownServerSettings({
        magicComposer: {
          undoAction: "keepDraft",
          onNoDecision: "hold",
          onDependency: "review",
        },
      }),
    ).toEqual({
      magicComposer: {
        undoAction: "keepDraft",
        onNoDecision: "hold",
        onDependency: "review",
      },
    });

    const decodePatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
    const encodePatch = Schema.encodeSync(ClientServerSettingsPatch);
    const staleSelection = {
      provider: "codex",
      model: "gpt-6.2-sol",
      options: null,
      stale: true,
    };
    const canonical = decodePatch({ magicComposer: { agentModelSelection: staleSelection } });
    expect(canonical.magicComposer?.agentModelSelection).toEqual({
      instanceId: "codex",
      model: "gpt-6.2-sol",
    });
    expect(encodePatch(canonical)).toEqual({
      magicComposer: {
        agentModelSelection: { instanceId: "codex", model: "gpt-6.2-sol" },
      },
    });
    const selection = canonical.magicComposer?.agentModelSelection;
    expect(selection === null || selection === undefined || !("options" in selection)).toBe(true);
    expect(selection === null || selection === undefined || !("provider" in selection)).toBe(true);

    const withOptions = decodePatch({
      magicComposer: {
        agentModelSelection: {
          instanceId: "codex",
          model: "gpt-6.2-sol",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
    });
    const replaced = decodePatch({
      magicComposer: { agentModelSelection: { instanceId: "codex", model: "gpt-6.2-sol" } },
    });
    expect(encodePatch(withOptions).magicComposer?.agentModelSelection).toEqual({
      instanceId: "codex",
      model: "gpt-6.2-sol",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(encodePatch(replaced).magicComposer?.agentModelSelection).toEqual({
      instanceId: "codex",
      model: "gpt-6.2-sol",
    });
    expect(decodePatch({ magicComposer: { agentModelSelection: null } }).magicComposer).toEqual({
      agentModelSelection: null,
    });
    const policyPatch = decodePatch({
      magicComposer: {
        undoAction: "sendHere",
        onNoDecision: "continue",
        onDependency: "together",
      },
    });
    expect(policyPatch.magicComposer).toEqual({
      undoAction: "sendHere",
      onNoDecision: "continue",
      onDependency: "together",
    });
    expect(encodePatch(policyPatch)).toEqual({
      magicComposer: {
        undoAction: "sendHere",
        onNoDecision: "continue",
        onDependency: "together",
      },
    });
  });
});

describe("Magic Composer routing contracts", () => {
  const decodeAssess = Schema.decodeUnknownSync(MagicComposerAssessInput);
  const encodeAssess = Schema.encodeSync(MagicComposerAssessInput);
  const decodeResult = Schema.decodeUnknownSync(MagicComposerAssessResult);
  const encodeResult = Schema.encodeSync(MagicComposerAssessResult);

  it("round-trips legacy and versioned wire shapes", () => {
    const legacyInput = { text: "Route this request", target: { kind: "new" } };
    expect(encodeAssess(decodeAssess(legacyInput))).toEqual(legacyInput);
    const versionedInput = {
      ...legacyInput,
      intent: {
        actionId: "action-1",
        revision: 2,
        environmentId: EnvironmentId.make("environment-a"),
        source: "user" as const,
        wandOverride: true,
        hasAttachments: true,
        requestKind: "known-target" as const,
      },
    };
    expect(encodeAssess(decodeAssess(versionedInput))).toEqual(versionedInput);
    expect(
      decodeAssess({ ...versionedInput, intent: { ...versionedInput.intent, source: "typed" } })
        .intent?.source,
    ).toBe("user");
    expect(
      decodeAssess({ ...versionedInput, intent: { ...versionedInput.intent, source: "voice" } })
        .intent?.source,
    ).toBe("user");
    const legacyResult = { outcome: "send", segments: [], latencyMs: 0 };
    expect(encodeResult(decodeResult(legacyResult))).toEqual(legacyResult);

    const environmentId = EnvironmentId.make("environment-a");
    const versioned = {
      outcome: "propose",
      segments: [
        {
          id: "task-1",
          title: "Build it",
          text: "Build it",
          start: 0,
          end: 8,
          relation: "independent",
          dependsOn: ["task-0"],
          sourceRanges: [
            { start: 0, end: 4 },
            { start: 8, end: 12 },
          ],
          sharedRanges: [
            { start: 0, end: 1 },
            { start: 1, end: 2 },
            { start: 2, end: 3 },
            { start: 3, end: 4 },
            { start: 4, end: 5 },
          ],
        },
      ],
      tasks: [
        {
          id: "task-1",
          title: "Build it",
          text: "Build it",
          destination: { _tag: "here" },
          confidence: 1,
          workspaceStrategy: { type: "root" },
        },
      ],
      latencyMs: 12,
      revision: 2,
      actionId: "action-1",
      needsConfirmation: true,
      decisions: [
        {
          stage: "boundaries",
          participant: "engine",
          engine: "jev",
          model: "jev-1",
          latencyMs: 1,
          questionCount: 0,
          optionCount: 0,
          choices: [
            {
              question: "Send this here?",
              options: ["here", "review"],
              selected: "review",
            },
          ],
        },
        { stage: "route", engine: "gemini", latencyMs: 8, questionCount: 1, optionCount: 2 },
        { stage: "rules", participant: "agent", latencyMs: 3, questionCount: 2, optionCount: 4 },
      ],
      environmentId,
      disposition: "hold",
      rulesRevision: "rules-1",
      undoMs: 6_000,
      undoAction: "keepDraft",
      allowSendHere: false,
      openDestination: false,
    };
    expect(encodeResult(decodeResult(versioned))).toEqual(versioned);
    expect(() =>
      decodeAssess({
        ...versionedInput,
        intent: { ...versionedInput.intent, requestKind: "reply" },
      }),
    ).toThrow();
    expect(() => decodeResult({ ...versioned, undoAction: "later" })).toThrow();
    const decodeDeliver = Schema.decodeUnknownSync(MagicComposerDeliverInput);
    const encodeDeliver = Schema.encodeSync(MagicComposerDeliverInput);
    const reference = {
      actionId: "action-1",
      revision: 2,
      environmentId,
      preparedId: "0123456789abcdef0123456789abcdef",
    };
    const validate = {
      operation: "validate" as const,
      reference,
      taskIds: ["task-1"],
      confirmed: true,
    };
    const commit = {
      operation: "commit" as const,
      reference,
      taskIds: ["task-1", "task-2"],
      confirmed: false,
    };
    const status = { operation: "status" as const, reference };
    expect(encodeDeliver(decodeDeliver(validate))).toEqual(validate);
    expect(encodeDeliver(decodeDeliver(commit))).toEqual(commit);
    expect(encodeDeliver(decodeDeliver(status))).toEqual(status);
    expect(encodeDeliver(decodeDeliver({ ...status, taskIds: ["task-1"] }))).toEqual({
      ...status,
      taskIds: ["task-1"],
    });
    expect(encodeDeliver(decodeDeliver({ ...status, confirmed: true }))).toEqual(status);
    expect(() => decodeDeliver({ ...validate, confirmed: "yes" })).toThrow();
    const manyDecisions = Array.from({ length: 9 }, () => ({
      stage: "route",
      latencyMs: 1,
      questionCount: 1_001,
      optionCount: 256,
    }));
    expect(
      encodeResult(decodeResult({ ...versioned, decisions: manyDecisions })).decisions,
    ).toEqual(manyDecisions);
    expect(() =>
      decodeResult({
        ...versioned,
        decisions: [{ stage: "route", latencyMs: 0, questionCount: -1, optionCount: 0 }],
      }),
    ).toThrow();
    expect(() =>
      decodeResult({
        ...versioned,
        decisions: [
          {
            stage: "route",
            latencyMs: 1,
            questionCount: 1,
            optionCount: 2,
            choices: [{ question: "Where?", options: ["here", "here"], selected: "here" }],
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      decodeResult({
        ...versioned,
        decisions: [
          {
            stage: "route",
            latencyMs: 1,
            questionCount: 1,
            optionCount: 2,
            choices: [{ question: "Where?", options: ["here", "review"], selected: "fork" }],
          },
        ],
      }),
    ).toThrow();

    const decodeCompose = Schema.decodeUnknownSync(MagicComposerComposeInput);
    const encodeCompose = Schema.encodeSync(MagicComposerComposeInput);
    const prompt = "  keep  spaces\n";
    expect(encodeCompose(decodeCompose({ text: prompt, consultOnly: true }))).toEqual({
      text: prompt,
      consultOnly: true,
    });
    expect(() => decodeCompose({ text: "   " })).toThrow();
    expect(() => decodeCompose({ text: "" })).toThrow();

    const decodeComposeResult = Schema.decodeUnknownSync(MagicComposerComposeResult);
    const encodeComposeResult = Schema.encodeSync(MagicComposerComposeResult);
    const consulted = {
      status: "consulted" as const,
      rulesRevision: "rules-1",
      tasks: [
        {
          id: "task-1",
          targetKind: "current" as const,
          targetId: "thread-1",
          status: "proposed" as const,
        },
      ],
    };
    expect(encodeComposeResult(decodeComposeResult(consulted))).toEqual(consulted);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);
