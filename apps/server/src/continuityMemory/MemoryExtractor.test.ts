import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ServerSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  computeAvailableUsagePercent,
  formatTextGenerationErrorDetail,
  pickSimplestModelForProvider,
  rankExtractionModelCandidates,
} from "./MemoryExtractor.ts";

const decodeServerSettings = Schema.decodeSync(ServerSettings);
const NOW = Date.parse("2026-12-08T20:00:00.000Z");

const makeProvider = (input: {
  readonly id: string;
  readonly driver: string;
  readonly models: ReadonlyArray<string>;
  readonly usedPercent?: number;
  readonly exhausted?: boolean;
  readonly enabled?: boolean;
}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(input.id),
  driver: ProviderDriverKind.make(input.driver),
  enabled: input.enabled ?? true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-08T19:59:00.000Z",
  models: input.models.map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    supportsTextGeneration: true,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
  ...(input.usedPercent !== undefined || input.exhausted
    ? {
        usageLimits: {
          checkedAt: "2026-12-08T19:59:00.000Z",
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "Primary",
              usedPercent: input.exhausted ? 100 : (input.usedPercent ?? 0),
              resetsAt: "2026-12-09T00:00:00.000Z",
            },
          ],
        },
      }
    : {}),
});

describe("MemoryExtractor quota-aware model selection", () => {
  it("picks the simplest/cheapest model on each provider", () => {
    const claude = makeProvider({
      id: "claudeAgent",
      driver: "claudeAgent",
      models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    });
    const codex = makeProvider({
      id: "codex",
      driver: "codex",
      models: ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
    });
    const cursor = makeProvider({
      id: "cursor",
      driver: "cursor",
      models: ["claude-opus-5-5", "grok-4.7", "composer-2.5"],
    });
    const antigravity = makeProvider({
      id: "antigravity",
      driver: "antigravity",
      models: ["gemini-4-neon", "gemini-4-flash-lite"],
    });

    expect(pickSimplestModelForProvider(claude)).toBe("claude-haiku-5-5");
    expect(pickSimplestModelForProvider(codex)).toBe("gpt-6-luna");
    expect(pickSimplestModelForProvider(cursor)).toBe("composer-2.5");
    expect(pickSimplestModelForProvider(antigravity)).toBe("gemini-4-flash-lite");

    const gemini = makeProvider({
      id: "gemini",
      driver: "antigravity",
      models: ["gemini-3.1-pro", "gemini-3.8-flash"],
    });
    expect(pickSimplestModelForProvider(gemini)).toBe("gemini-3.8-flash");

    const minimax = makeProvider({
      id: "minimax",
      driver: "opencode",
      models: ["minimax-m2", "minimax-m2-fast"],
    });
    expect(pickSimplestModelForProvider(minimax)).toBe("minimax-m2-fast");
  });

  it("ranks all ready providers by most available free usage and skips exhausted providers", () => {
    const settings = decodeServerSettings({ enableContinuityMemory: true });
    const providers = [
      makeProvider({
        id: "codex",
        driver: "codex",
        models: ["gpt-6.2-sol", "gpt-6-luna"],
        exhausted: true,
      }),
      makeProvider({
        id: "claudeAgent",
        driver: "claudeAgent",
        models: ["claude-opus-5-5", "claude-haiku-5-5"],
        usedPercent: 70, // 30% free
      }),
      makeProvider({
        id: "cursor",
        driver: "cursor",
        models: ["grok-4.7", "composer-2.5"],
        usedPercent: 15, // 85% free
      }),
      makeProvider({
        id: "antigravity",
        driver: "antigravity",
        models: ["gemini-4-neon", "gemini-4-flash-lite"],
        usedPercent: 5, // 95% free
      }),
    ];

    expect(
      computeAvailableUsagePercent(providers[3]!, "gemini-4-flash-lite", NOW).availablePercent,
    ).toBe(95);

    const ranked = rankExtractionModelCandidates({ settings, providers, now: NOW });
    expect(ranked.map((s) => `${s.instanceId}/${s.model}`)).toEqual([
      "antigravity/gemini-4-flash-lite",
      "cursor/composer-2.5",
      "claudeAgent/claude-haiku-5-5",
    ]);
  });

  it("honors a pinned extraction model first when healthy, and falls back to quota-ranked providers when exhausted", () => {
    const pinnedSettings = decodeServerSettings({
      enableContinuityMemory: true,
      continuityMemoryExtractionModelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6-luna",
      },
    });
    const providers = [
      makeProvider({
        id: "codex",
        driver: "codex",
        models: ["gpt-6-luna"],
        exhausted: true,
      }),
      makeProvider({
        id: "claudeAgent",
        driver: "claudeAgent",
        models: ["claude-haiku-5-5"],
        usedPercent: 10,
      }),
    ];

    const ranked = rankExtractionModelCandidates({
      settings: pinnedSettings,
      providers,
      now: NOW,
    });
    expect(ranked.map((s) => `${s.instanceId}/${s.model}`)).toEqual([
      "claudeAgent/claude-haiku-5-5",
    ]);
  });

  it("demotes recently failed models behind healthy providers and exposes nested Cursor SDK error details", () => {
    const settings = decodeServerSettings({ enableContinuityMemory: true });
    const providers = [
      makeProvider({
        id: "cursor",
        driver: "cursor",
        models: ["composer-2.5"],
        usedPercent: 5, // 95% free, but recently failed
      }),
      makeProvider({
        id: "claudeAgent",
        driver: "claudeAgent",
        models: ["claude-haiku-5-5"],
        usedPercent: 40, // 60% free, healthy
      }),
    ];

    const ranked = rankExtractionModelCandidates({
      settings,
      providers,
      now: NOW,
      recentlyFailedKeys: new Set(["cursor:composer-2.5"]),
    });
    expect(ranked.map((s) => `${s.instanceId}/${s.model}`)).toEqual([
      "claudeAgent/claude-haiku-5-5",
      "cursor/composer-2.5",
    ]);

    expect(
      formatTextGenerationErrorDetail({
        detail: "Cursor SDK request finished with an error.",
        cause: { code: "internal", message: "Upstream model overloaded" },
      }),
    ).toBe("Cursor SDK request finished with an error. (internal: Upstream model overloaded)");
  });
});
