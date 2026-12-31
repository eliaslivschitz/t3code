import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  assistantTopicAssessment,
  assistantTopicSuggested,
  compactionBlocksSteering,
  composerRunsDraftLocally,
} from "./composerDispatch.ts";

it("keeps one assistant question intact and accepts only a single local topic recommendation", () => {
  const threadId = ThreadId.make("assistant");
  const environmentId = EnvironmentId.make("local");
  const text = "Investigate a regression and explain the cause";
  const settings = { instructions: "Keep context" };
  expect(assistantTopicAssessment(threadId, "/clear", settings)).toBeNull();
  expect(
    assistantTopicAssessment(threadId, text, { ...settings, allowedDestinations: ["here"] }),
  ).toBeNull();
  expect(assistantTopicAssessment(threadId, text, settings)).toMatchObject({
    dryRun: true,
    target: { kind: "existing", threadId },
    text,
    settings: {
      allowedDestinations: ["here", "sideChat"],
      instructions: expect.stringContaining(settings.instructions),
    },
  });
  const task = {
    id: "topic",
    title: "Regression",
    text,
    confidence: 1,
    destination: { _tag: "sideChat" as const, projectId: ProjectId.make("project") },
  };
  const result = { outcome: "propose" as const, segments: [], tasks: [task], latencyMs: 1 };
  expect(assistantTopicSuggested(result, environmentId)).toBe(true);
  expect(assistantTopicSuggested({ ...result, disposition: "hold" }, environmentId)).toBe(false);
  expect(assistantTopicSuggested({ ...result, tasks: [task, task] }, environmentId)).toBe(false);
  expect(
    assistantTopicSuggested(
      { ...result, tasks: [{ ...task, environmentId: EnvironmentId.make("remote") }] },
      environmentId,
    ),
  ).toBe(false);
  expect(
    assistantTopicSuggested(
      { ...result, tasks: [{ ...task, destination: { _tag: "here" } }] },
      environmentId,
    ),
  ).toBe(false);
});

it("blocks steering for explicit compaction, and for automatic compaction unless the provider takes steers then", () => {
  const during = (
    text: string | undefined,
    attachments: ReadonlyArray<unknown> = [],
    steersDuringCompaction = true,
  ) =>
    compactionBlocksSteering({
      compactCommandIsActive: false,
      compactionRunning: true,
      steersDuringCompaction,
      run: { userMessageId: "user" },
      messages: [
        ...(text === undefined ? [] : [{ id: "user", text, attachments }]),
        { id: "later", text: "/compact" },
      ],
    });

  for (const text of ["/compact", "  /COMPACT  ", "/compact keep the debugging notes"]) {
    expect(during(text)).toBe(true);
  }
  for (const text of ["Read the code", "/compactify", "please /compact", undefined]) {
    expect(during(text)).toBe(false);
  }
  expect(during("/compact", [{}])).toBe(false);
  expect(during("Read the code", [], false)).toBe(true);

  expect(
    compactionBlocksSteering({
      compactCommandIsActive: true,
      compactionRunning: false,
      steersDuringCompaction: true,
      run: undefined,
      messages: undefined,
    }),
  ).toBe(true);
  expect(
    compactionBlocksSteering({
      compactCommandIsActive: false,
      compactionRunning: false,
      steersDuringCompaction: false,
      run: { userMessageId: "user" },
      messages: [{ id: "user", text: "/compact" }],
    }),
  ).toBe(false);
});

it("treats only the commands the composer runs itself as local", () => {
  const none = {
    holdsOnlyText: true,
    sideChat: false,
    usageLimits: false,
    codexFeedback: false,
    freshSession: false,
    fork: false,
  };
  const all = {
    ...none,
    sideChat: true,
    usageLimits: true,
    codexFeedback: true,
    freshSession: true,
    fork: true,
  };
  for (const text of ["/btw why?", "/usage-limits", "/feedback slow", "/clear", "/fork"]) {
    expect(composerRunsDraftLocally({ ...all, text })).toBe(true);
    expect(composerRunsDraftLocally({ ...none, text })).toBe(false);
  }
  expect(composerRunsDraftLocally({ ...all, text: "fix the bug" })).toBe(false);
  expect(composerRunsDraftLocally({ ...all, holdsOnlyText: false, text: "/clear" })).toBe(false);
  expect(composerRunsDraftLocally({ ...all, holdsOnlyText: false, text: "/side why?" })).toBe(true);
});
