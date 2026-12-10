import type { OrchestrationProjectShell, ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isT3CodeRepository, planBbImport } from "./bbImport.ts";

const provider = (instanceId: string, driver: string, slugs: string[]) =>
  ({
    instanceId,
    driver,
    models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  }) as unknown as ServerProvider;

const project = (id: string, canonicalKey: string | null) =>
  ({
    id,
    title: id,
    workspaceRoot: `/repo/${id}`,
    repositoryIdentity: canonicalKey === null ? null : { canonicalKey },
    defaultModelSelection: null,
  }) as unknown as OrchestrationProjectShell;

const providers = [
  provider("codex", "codex", ["gpt-6.2-sol"]),
  provider("claudeAgent", "claudeAgent", ["claude-opus-5-5"]),
];
const projects = [project("clinic", null), project("t3", "github.com/pingdotgg/t3code")];

describe("planBbImport", () => {
  it("maps BB rotation rows to T3 provider instances and keeps the notes", () => {
    const plan = planBbImport({
      store: {
        preferences: {
          generalInstructions: " Route the next action. ",
          projectInstructions: "bb+ owns the Android client.",
          modelInstructions: "",
        },
        scope: { reasoningLevels: ["low", "high", "bogus"] },
        rotation: [
          {
            providerId: "codex",
            model: "gpt-6.2-sol",
            note: "Go-to coder.",
            reasoningLevel: "low",
          },
          {
            providerId: "codex",
            model: "gpt-6.2-sol",
            note: "Duplicate.",
            reasoningLevel: "medium",
          },
          {
            providerId: "claude-code",
            model: "claude-opus-5-5",
            note: "Planning.",
            reasoningLevel: "high",
          },
          {
            providerId: "acp-grok",
            model: "grok-4.7",
            note: "Not installed.",
            reasoningLevel: "low",
          },
        ],
      },
      providers,
      projects,
      currentSystemProjectIds: [],
    });

    expect(plan.patch.modelRotation).toEqual([
      { instanceId: "codex", model: "gpt-6.2-sol", note: "Go-to coder.", effort: "low" },
      { instanceId: "claudeAgent", model: "claude-opus-5-5", note: "Planning.", effort: "high" },
    ]);
    expect(plan.skipped).toEqual(["acp-grok/grok-4.7"]);
    expect(plan.patch.instructions).toBe("Route the next action.");
    expect(plan.patch.projectInstructions).toBe("bb+ owns the Android client.");
    expect(plan.patch).not.toHaveProperty("modelInstructions");
    expect(plan.patch.allowedEfforts).toEqual(["low", "high"]);
    expect(plan.patch.systemProjectIds).toEqual(["t3"]);
  });

  it("leaves a system project the user already chose alone", () => {
    const plan = planBbImport({
      store: { preferences: undefined, scope: undefined, rotation: undefined },
      providers,
      projects,
      currentSystemProjectIds: ["clinic"],
    });
    expect(plan.patch).toEqual({});
    expect(plan.systemProject).toBe(false);
  });
});

describe("isT3CodeRepository", () => {
  it("recognizes T3 Code and forks of it by repository name", () => {
    expect(
      isT3CodeRepository({ repositoryIdentity: { canonicalKey: "github.com/pingdotgg/t3code" } }),
    ).toBe(true);
    expect(
      isT3CodeRepository({ repositoryIdentity: { canonicalKey: "github.com/someone/t3code" } }),
    ).toBe(true);
    expect(
      isT3CodeRepository({ repositoryIdentity: { canonicalKey: "github.com/someone/clinic" } }),
    ).toBe(false);
    expect(isT3CodeRepository({ repositoryIdentity: null })).toBe(false);
  });
});
