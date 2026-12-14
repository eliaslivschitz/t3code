import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type MagicComposerModelRecommendation,
  type ModelSelection,
  type ServerConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { magicAssessRequest, magicPickOptions } from "./magicPicks.ts";
import type { ModelOption } from "./modelOptions.ts";

const environmentId = EnvironmentId.make("env-1");
const text = "Refactor the settings screen so the toggles share one row component";

describe("magicAssessRequest", () => {
  it("asks only when Magic Composer is on for that kind of composer", () => {
    const newThreadsOnly = { ...DEFAULT_MAGIC_COMPOSER_SETTINGS, newThreadEnabled: true };
    const existing = { kind: "existing", threadId: ThreadId.make("thread-1") } as const;
    const draft = { kind: "new", projectId: ProjectId.make("project-1") } as const;

    expect(
      magicAssessRequest({ environmentId, text, target: existing, settings: newThreadsOnly }),
    ).toBeNull();
    expect(
      magicAssessRequest({ environmentId, text, target: draft, settings: newThreadsOnly })?.input,
    ).toEqual({ text, target: { kind: "new", projectId: "project-1" } });
    // Short replies never reach the Decision Engine.
    expect(
      magicAssessRequest({ environmentId, text: "ok", target: draft, settings: newThreadsOnly }),
    ).toBeNull();
    // The server ranks nothing for a draft without a project.
    expect(
      magicAssessRequest({
        environmentId,
        text,
        target: { kind: "new", projectId: null },
        settings: newThreadsOnly,
      }),
    ).toBeNull();
  });
});

describe("magicPickOptions", () => {
  const option = (instanceId: string, model: string) =>
    ({
      key: `${instanceId}:${model}`,
      selection: { instanceId, model },
    }) as unknown as ModelOption;
  const config = {
    providers: [
      {
        instanceId: "claude",
        models: [{ slug: "claude-opus-4-7", aliases: ["opus"] }],
      },
    ],
  } as unknown as ServerConfig;
  const recommend = (instanceId: string, model: string): MagicComposerModelRecommendation => ({
    modelSelection: { instanceId, model } as ModelSelection,
    probability: 0.5,
  });

  it("maps the ranking onto the offered rows, skipping models the picker does not list", () => {
    const opus = option("claude", "claude-opus-4-7");
    const codex = option("codex", "gpt-5.5");
    const picks = magicPickOptions(
      config,
      [codex, opus],
      [
        recommend("claude", "opus"),
        recommend("cursor", "composer-2"),
        recommend("claude", "claude-opus-4-7"),
        recommend("codex", "gpt-5.5"),
      ],
    );
    expect(picks).toEqual([opus, codex]);
  });
});
