import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MagicComposerSettingsPatch } from "@t3tools/contracts/magicComposer";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import * as Schema from "effect/Schema";

import { command, configOf, follow, valueOf } from "./coreHandlers.ts";
import { StudioError, type OpHandlers, type TopicHandlers } from "./host.ts";
import type { StudioMagicOps, StudioMagicTopics } from "./magicProtocol.ts";
import { magicScopeOps, magicScopeTopics } from "./magicScopes.ts";

const isThere = (key: unknown) => isSecretReference(key) || key !== "";

export const magicOps: OpHandlers<StudioMagicOps> = {
  ...magicScopeOps,
  "magic.try": {
    input: Schema.Struct({
      text: Schema.String,
      threadId: Schema.optionalKey(ThreadId),
      projectId: Schema.optionalKey(ProjectId),
      settings: Schema.optionalKey(MagicComposerSettingsPatch),
    }),
    run: async (call, { text, threadId, projectId, settings }) => {
      // It would drop them, and answer by what is saved as if that was the question.
      const can = configOf(call)?.environment.capabilities;
      if (
        (settings && !can?.magicComposerDraftSettings) ||
        (settings?.questions !== undefined && !can?.magicComposerQuestions) ||
        (settings?.flow && !can?.magicComposerSteps)
      )
        throw new StudioError("outdated", "That computer cannot try unsaved settings");
      return command(call, call.host.magicComposer.assess, {
        text,
        target:
          threadId === undefined
            ? {
                kind: "new",
                ...(projectId === undefined ? {} : { projectId: ProjectId.make(projectId) }),
              }
            : { kind: "existing", threadId: ThreadId.make(threadId) },
        dryRun: true,
        rewrites: true,
        ...(settings === undefined ? {} : { settings }),
      });
    },
  },
  "magic.history": {
    input: Schema.Struct({ limit: Schema.optionalKey(Schema.Int) }),
    run: async (call, input) =>
      (await command(call, call.host.magicComposer.history, input)).entries,
  },
  "magic.backtest": {
    input: Schema.Struct({ projectId: ProjectId, limit: Schema.Int }),
    run: (call, { projectId, limit }) =>
      command(call, call.host.magicComposer.backtest, {
        projectId: ProjectId.make(projectId),
        limit,
      }),
  },
};

export const magicTopics: TopicHandlers<StudioMagicTopics> = {
  ...magicScopeTopics,
  "magic.engine": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.server.settingsValueAtom(environmentId), emit, (settings) => {
        if (!settings) return null;
        const { engine, geminiKey, jevKey } = settings.decisionEngine,
          steps = configOf({ host, environmentId })?.environment.capabilities.magicComposerSteps;
        return {
          engine,
          // The chosen engine needs its own key: the server does not fall back to the other one.
          ready: isThere(engine === "jev" ? jevKey : geminiKey),
          ...(steps ? { steps } : {}),
        };
      }),
  },
  "magic.runs": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.magicComposer.runs({ environmentId, input: {} }), emit, valueOf),
  },
};
