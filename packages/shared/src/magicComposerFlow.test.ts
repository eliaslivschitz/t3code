import { DEFAULT_MAGIC_COMPOSER_SETTINGS } from "@t3tools/contracts/magicComposer";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";

import {
  MAGIC_COMPOSER_SPLIT,
  magicComposerFlow,
  magicComposerRules,
  type MagicComposerWayRules,
} from "./magicComposerFlow.ts";

const HAIKU = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-5-5" };
const settings: ReadonlyArray<Partial<MagicComposerWayRules>> = [
  {},
  { pipeline: ["agent"], agentModelSelection: HAIKU, useMemory: false, instructions: "Be quick." },
  { pipeline: ["engine", "agent", "engine"], agentModelSelection: HAIKU, onNoDecision: "hold" },
  { onNoDecision: "continue", onDependency: "together", autoConfidence: 0.5 },
  { onNoDecision: "hold", requireConfirmation: true, systemProjectIds: ["a"] },
  { skipShortFollowUpWords: 6 },
  { skipShortFollowUpWords: 6, onNoDecision: "hold", requireConfirmation: true },
  {
    pipeline: ["engine", "agent"],
    questions: [
      {
        _tag: "choice",
        id: "bug",
        before: 1,
        ask: "Is this a bug?",
        answers: [
          { text: "yes", effect: { _tag: "tell", text: "Bugs never stay here." } },
          { text: "no", effect: { _tag: "nothing" } },
        ],
        sure: 0.8,
        unsure: "continue",
      },
      MAGIC_COMPOSER_SPLIT,
    ],
  },
];

it("gives the rules back that made a way", () => {
  for (const some of settings) {
    const flow = magicComposerFlow({ ...DEFAULT_MAGIC_COMPOSER_SETTINGS, ...some });
    const read = magicComposerRules(flow);
    assert.isDefined(read);
    // The rules can say the same in other words, so what counts is the way they make.
    assert.isDefined(magicComposerRules(magicComposerFlow(read!.rules)));
    for (const [rule, value] of Object.entries(some)) {
      if (rule === "questions") continue;
      assert.deepStrictEqual(read!.rules[rule as keyof MagicComposerWayRules], value);
    }
    assert.deepStrictEqual(
      read!.rules.questions?.map(({ id }) => id),
      some.questions?.toSorted((a, b) => (a.before ?? 9) - (b.before ?? 9)).map(({ id }) => id) ??
        (some.pipeline?.[0] === "agent" ? [] : ["split"]),
    );
  }
});

it("gives nothing for a way that says more than rules can", () => {
  const flow = magicComposerFlow(DEFAULT_MAGIC_COMPOSER_SETTINGS);
  const unsure = { from: "gate", out: "unsure", to: "stay", in: "in" };
  const stay = { id: "stay", type: "stay", params: {} };
  assert.isUndefined(
    magicComposerRules({ nodes: [...flow.nodes, stay], wires: [...flow.wires, unsure] }),
  );
  const cheap = flow.nodes.map((node) =>
    node.type === "engine" ? { ...node, params: { picks: "where" } } : node,
  );
  assert.isUndefined(magicComposerRules({ ...flow, nodes: cheap }));
});
