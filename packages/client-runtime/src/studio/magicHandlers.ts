import {
  isSecretReference,
  MagicComposerSettingsPatch,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { command, configOf, follow, valueOf } from "./coreHandlers.ts";
import { StudioError, type OpHandlers, type TopicHandlers } from "./host.ts";
import type { StudioMagicOps, StudioMagicTopics } from "./magicProtocol.ts";

const isThere = (key: unknown) => isSecretReference(key) || key !== "";

export const magicOps: OpHandlers<StudioMagicOps> = {
  "magic.try": {
    input: Schema.Struct({
      text: Schema.String,
      threadId: Schema.optionalKey(ThreadId),
      projectId: Schema.optionalKey(ProjectId),
      settings: Schema.optionalKey(MagicComposerSettingsPatch),
    }),
    run: async (call, { text, threadId, projectId, settings }) => {
      // It would drop them, and answer by what is saved as if that was the question.
      if (settings && !configOf(call)?.environment.capabilities.magicComposerDraftSettings)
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
  "magic.engine": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.server.settingsValueAtom(environmentId), emit, (settings) => {
        if (!settings) return null;
        const { engine, geminiKey, jevKey } = settings.decisionEngine;
        // The chosen engine needs its own key: the server does not fall back to the other one.
        return { engine, ready: isThere(engine === "jev" ? jevKey : geminiKey) };
      }),
  },
  "magic.runs": {
    input: Schema.Null,
    watch: ({ host, environmentId }, _input, emit) =>
      follow(host, host.magicComposer.runs({ environmentId, input: {} }), emit, valueOf),
  },
};
