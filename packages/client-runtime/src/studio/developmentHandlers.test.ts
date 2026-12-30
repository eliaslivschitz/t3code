import { DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE as pipeline } from "@t3tools/contracts/adaptiveDevelopment";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DecisionEngineDecideInput } from "@t3tools/contracts/decisionEngine";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { it, expect } from "vite-plus/test";
import { developmentOps } from "./developmentHandlers.ts";
import type { StudioHost } from "./host.ts";

const decodeRequest = Schema.decodeUnknownSync(DecisionEngineDecideInput);

it("asks only about available development routes, replaying revisions and stopping for missing evidence", async () => {
  const requests: DecisionEngineDecideInput[] = [];
  let choice = "revise";
  const registry = AtomRegistry.make();
  const call = {
    environmentId: EnvironmentId.make("test"),
    signal: new AbortController().signal,
    host: {
      registry,
      server: {
        decideDecisionEngine: {
          label: "trial",
          run: (_: unknown, { input }: { input: unknown }) =>
            Effect.sync(() => {
              requests.push(decodeRequest(input));
              return {
                engine: "gemini",
                model: "test",
                ms: 15,
                answers: {
                  route: {
                    type: "choice",
                    choice,
                    confidence: 0.85,
                    probabilities: { [choice]: 0.85 },
                  },
                },
              };
            }),
        },
      },
    } as unknown as StudioHost,
  };
  const ask = (...outcomes: ("next" | "revise")[]) =>
    developmentOps["development.decide"].run(call, {
      pipeline,
      prompt: "Check the new plan",
      outcomes,
    });
  try {
    await expect(ask("next", "next")).resolves.toMatchObject({
      choice: "revise",
      next: { id: "plan" },
      model: "test",
      confidence: 0.85,
    });
    expect(requests[0]!.questions.route).toMatchObject({
      criteria: { revise: expect.any(String) },
    });
    await expect(ask()).rejects.toThrow(/available route/);
    expect(requests[1]!.questions.route).not.toHaveProperty("criteria.revise");
    choice = "evidence";
    await expect(ask("next", "next", "revise")).resolves.toMatchObject({
      choice: "evidence",
      next: null,
    });
    expect(JSON.parse(requests[2]!.state!)).toMatchObject({
      current: "plan",
      goal: "Check the new plan",
      history: [{ step: "plan" }, { step: "work" }, { step: "review", outcome: "revise" }],
    });
    choice = "next";
    await expect(ask("next", "next", "next")).resolves.toMatchObject({
      choice: "next",
      next: null,
    });
    await expect(ask("revise")).rejects.toThrow(/no such route/);
    expect(requests).toHaveLength(4);
  } finally {
    registry.dispose();
  }
});
