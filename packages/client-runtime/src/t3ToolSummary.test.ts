import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput, compactT3McpToolOutput } from "@t3tools/shared/toolOutput";
import { describe, expect, it } from "vite-plus/test";

import {
  summarizeT3ToolCalls,
  t3ToolOutcomeLabel,
  type T3ToolSummaryCall,
} from "./t3ToolSummary.ts";
import { t3ToolSentence } from "./work-log/t3ToolSentences.ts";

function completed(input: unknown, output?: unknown): T3ToolSummaryCall {
  return { input, output, outcome: "completed" };
}

describe("summarizeT3ToolCalls", () => {
  it("reads provider result envelopes without treating JSON in the message as result data", () => {
    const result = { messageId: "message-1", threadId: "actual-thread" };
    const json = JSON.stringify(result);
    const outputs = [
      result,
      { structuredContent: result },
      [{ type: "text", text: json }],
      { content: [{ text: { text: json } }], isError: false },
      json,
    ];
    const calls = outputs.map((output) =>
      completed(
        {
          toolName: "t3_thread_send",
          args: { threadId: "input-thread", message: '{"threadId":"fake"}' },
        },
        output,
      ),
    );
    expect(summarizeT3ToolCalls("thread-send", calls).label).toBe("Sent 1 message to 1 thread");
    expect(
      summarizeT3ToolCalls("thread-send", [
        completed({ toolName: "t3_thread_send", args: { threadId: "input-thread" } }),
        completed({ threadId: "input-thread" }),
      ]).label,
    ).toBe("Sent 2 messages to 1 thread");
  });

  it("counts the pull requests batch link and unlink calls changed", () => {
    const urls = ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/1", "not-a-pr"];
    const links = completed({ urls }, { linkedCount: 1 });
    expect(summarizeT3ToolCalls("link-pr", [links, completed({ number: 3 })]).label).toBe(
      "Linked 2 pull requests",
    );
    expect(summarizeT3ToolCalls("link-pr", [completed({ urls }, {})]).label).toBe(
      "Linked pull requests",
    );
    const batch = completed({ states: ["merged"] }, { unlinkedCount: 2 });
    expect(summarizeT3ToolCalls("unlink-pr", [batch, completed({ number: 3 })]).label).toBe(
      "Unlinked 3 pull requests",
    );
    const uncounted = completed({ states: ["merged"] }, { isError: false });
    expect(summarizeT3ToolCalls("unlink-pr", [uncounted]).label).toBe("Unlinked pull requests");
  });

  it("tells opened and merged pull requests from found ones and auto-merges", () => {
    const create = (created: boolean) => completed({ title: "t" }, { number: 1, created });
    expect(summarizeT3ToolCalls("create-pr", [create(true)]).label).toBe("Opened 1 pull request");
    expect(summarizeT3ToolCalls("create-pr", [create(false)]).label).toBe(
      "Found 1 open pull request",
    );
    expect(summarizeT3ToolCalls("create-pr", [create(true), create(false)]).label).toBe(
      "Opened 1 pull request, found 1 open",
    );
    const merge = (auto: boolean, state: string) => completed({ auto }, { number: 1, state });
    expect(summarizeT3ToolCalls("merge-pr", [merge(false, "merged")]).label).toBe(
      "Merged 1 pull request",
    );
    expect(summarizeT3ToolCalls("merge-pr", [merge(false, "open")]).label).toBe(
      "Queued 1 pull request to merge",
    );
    expect(summarizeT3ToolCalls("merge-pr", [merge(true, "open")]).label).toBe(
      "Queued 1 pull request to merge",
    );
    expect(
      summarizeT3ToolCalls("merge-pr", [merge(true, "merged"), merge(true, "open")]).label,
    ).toBe("Merged 1 pull request, queued 1");
    expect(summarizeT3ToolCalls("review-pr", [completed({ verdict: "approve" }, {})]).label).toBe(
      "Reviewed 1 pull request",
    );
  });

  it("counts the checks a CI rerun restarted, and the ones the host refused", () => {
    const rerun = (...outcomes: boolean[]) =>
      completed(
        {},
        { checks: outcomes.map((outcome, index) => ({ name: `c${index}`, rerun: outcome })) },
      );
    expect(summarizeT3ToolCalls("ci-rerun", [rerun(true, true)])).toEqual({
      label: "Re-ran 2 checks",
      failedCount: 0,
    });
    expect(summarizeT3ToolCalls("ci-rerun", [rerun(true, false)])).toEqual({
      label: "Re-ran 1 check, 1 refused",
      failedCount: 1,
    });
    expect(summarizeT3ToolCalls("ci-rerun", [rerun(false)])).toEqual({
      label: "Could not re-run 1 check",
      failedCount: 1,
    });
    expect(summarizeT3ToolCalls("ci-rerun", [rerun()]).label).toBe(
      "Found no failed checks to re-run",
    );
  });

  it("preserves pull request summary outcomes after MCP tool output compaction", () => {
    const createExisting = completed(
      { title: "t" },
      compactT3McpToolOutput("t3-code.pull_request_create", {
        number: 1,
        repository: "o/r",
        url: "https://github.com/o/r/pull/1",
        created: false,
      }),
    );
    expect(summarizeT3ToolCalls("create-pr", [createExisting]).label).toBe(
      "Found 1 open pull request",
    );

    const mergeQueued = completed(
      { auto: false },
      compactT3McpToolOutput("t3-code.pull_request_merge", { number: 1, state: "open" }),
    );
    const mergeLanded = completed(
      { auto: true },
      compactT3McpToolOutput("t3-code.pull_request_merge", { number: 2, state: "merged" }),
    );
    expect(summarizeT3ToolCalls("merge-pr", [mergeQueued]).label).toBe(
      "Queued 1 pull request to merge",
    );
    expect(summarizeT3ToolCalls("merge-pr", [mergeLanded]).label).toBe("Merged 1 pull request");

    const guidesMixed = completed(
      {},
      compactT3McpToolOutput("t3-code.write_pull_request_guides", {
        guides: [
          { number: 1, outcome: "started", detail: null },
          { number: 2, outcome: "failed", detail: "Guides disabled" },
        ],
      }),
    );
    expect(summarizeT3ToolCalls("write-pr-guides", [guidesMixed])).toEqual({
      label: "Started 1 review guide, 1 failed",
      failedCount: 1,
    });

    const rerunMixed = completed(
      {},
      compactT3McpToolOutput("t3-code.ci_rerun", {
        checks: [
          { name: "test", rerun: true, detail: null },
          { name: "external", rerun: false, detail: "Cannot rerun" },
        ],
      }),
    );
    const rerunEmpty = completed({}, compactT3McpToolOutput("t3-code.ci_rerun", { checks: [] }));
    expect(summarizeT3ToolCalls("ci-rerun", [rerunMixed])).toEqual({
      label: "Re-ran 1 check, 1 refused",
      failedCount: 1,
    });
    expect(summarizeT3ToolCalls("ci-rerun", [rerunEmpty]).label).toBe(
      "Found no failed checks to re-run",
    );
  });

  it("excludes failed and unfinished sends even if the provider reports completed", () => {
    const calls: T3ToolSummaryCall[] = [
      completed({ threadId: "success" }, { messageId: "ok", threadId: "success" }),
      completed(
        { threadId: "failed" },
        { isError: true, structuredContent: { threadId: "failed" } },
      ),
      completed({ threadId: "failed" }, [
        { type: "text", text: JSON.stringify({ _tag: "OrchestratorMcpFailure" }) },
      ]),
      { input: { threadId: "cancelled" }, output: undefined, outcome: "unfinished" },
    ];
    expect(summarizeT3ToolCalls("thread-send", calls)).toEqual({
      label: "Sent 1 message to 1 thread",
      failedCount: 2,
    });
    expect(summarizeT3ToolCalls("thread-send", [calls[1]!])).toEqual({
      label: "Tried to send 1 message to 1 thread",
      failedCount: 1,
    });
  });

  it("does not confuse a child's failure or wait timeout with failure of the orchestration call", () => {
    const failedChild = { taskId: "task-1", status: "failed", summary: "command not found" };
    expect(
      summarizeT3ToolCalls("delegate", [completed({}, failedChild), completed({}, failedChild)]),
    ).toEqual({
      label: "Delegated 1 task",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls(
        "task-status",
        Array.from({ length: 4 }, () => completed({ taskId: "task-1" }, failedChild)),
      ).label,
    ).toBe("Checked task status 4 times");
    expect(
      summarizeT3ToolCalls("thread-wait", [
        completed({ threadId: "thread-1" }, { threadId: "thread-1", timedOut: true }),
      ]),
    ).toEqual({
      label: "Waited on 1 thread",
      failedCount: 0,
    });
  });

  it("summarizes task reads, creates, and updates by task entity with translated sentences and titled rows", () => {
    expect(
      summarizeT3ToolCalls("work-item-read", [completed({ action: "list" }, { items: [] })]),
    ).toEqual({
      label: "Checked tasks",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls("work-item-read", [
        completed({ action: "list" }, { items: [] }),
        completed({ action: "read", id: "wi:1" }, { item: { id: "wi:1" } }),
      ]),
    ).toEqual({
      label: "Checked tasks 2 times",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls("work-item-create", [
        completed(
          { action: "create", title: "Fix login" },
          { item: { id: "wi:1", title: "Fix login" } },
        ),
        completed(
          { action: "create", title: "Add test" },
          { item: { id: "wi:2", title: "Add test" } },
        ),
      ]),
    ).toEqual({
      label: "Created 2 tasks",
      failedCount: 0,
    });
    // Multiple edits to the same task count as 1 distinct task.
    expect(
      summarizeT3ToolCalls("work-item-update", [
        completed(
          { action: "update", id: "wi:1", title: "A" },
          { item: { id: "wi:1", title: "A" } },
        ),
        completed(
          { action: "update", id: "wi:1", status: "done" },
          { item: { id: "wi:1", title: "A" } },
        ),
      ]),
    ).toEqual({
      label: "Updated 1 task",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls("work-item-create", [
        { input: { action: "create" }, output: undefined, outcome: "failed" },
      ]),
    ).toEqual({
      label: "Tried to create 1 task",
      failedCount: 1,
    });

    // Completed single rows and group headers survive real server wire compaction (even with long notes).
    const longNotes = "x".repeat(25_000);
    const wireCreateA = compactDynamicToolOutput(
      {
        structuredContent: {
          item: { id: "wi:c1", title: "Add unit test", status: "todo", notes: longNotes },
        },
      },
      "mcp__t3-code__t3_work_items",
    );
    const wireCreateB = compactDynamicToolOutput(
      {
        structuredContent: {
          item: { id: "wi:c2", title: "Add unit test", status: "todo", notes: longNotes },
        },
      },
      "mcp__t3-code__t3_work_items",
    );
    // Two creates with the same title under different parents still count as 2 tasks after wire compaction.
    expect(
      summarizeT3ToolCalls("work-item-create", [
        completed({ action: "create", title: "Add unit test" }, wireCreateA),
        completed({ action: "create", title: "Add unit test" }, wireCreateB),
      ]),
    ).toEqual({
      label: "Created 2 tasks",
      failedCount: 0,
    });

    const wireDone = compactDynamicToolOutput(
      {
        structuredContent: {
          item: {
            id: "wi:1",
            title: "Fix login redirect loop",
            status: "done",
            notes: longNotes,
          },
        },
      },
      "mcp__t3-code__t3_work_items",
    );
    const wireDone2 = compactDynamicToolOutput(
      {
        structuredContent: {
          item: { id: "wi:2", title: "Verify signatures", status: "done", notes: "" },
        },
      },
      "t3_work_items",
    );
    const wireCanceled = compactDynamicToolOutput(
      {
        structuredContent: {
          item: { id: "wi:3", title: "Drop legacy flag", status: "canceled", notes: "" },
        },
      },
      "t3_work_items",
    );
    const wireStarted = compactDynamicToolOutput(
      {
        structuredContent: {
          item: { id: "wi:4", title: "Audit API keys", status: "in_progress", notes: "" },
        },
      },
      "t3_work_items",
    );

    expect(wireDone).toEqual({
      item: { id: "wi:1", title: "Fix login redirect loop", status: "done" },
    });
    expect(
      t3ToolOutcomeLabel(
        "work-item-create",
        completed({ action: "create", title: "Add unit test" }, wireCreateA),
      ),
    ).toBe("Created task “Add unit test”");
    expect(
      t3ToolOutcomeLabel(
        "work-item-complete",
        completed({ action: "update", id: "wi:1", status: "done" }, wireDone),
      ),
    ).toBe("Marked “Fix login redirect loop” done");
    expect(
      t3ToolOutcomeLabel(
        "work-item-cancel",
        completed({ action: "update", id: "wi:3", status: "canceled" }, wireCanceled),
      ),
    ).toBe("Canceled task “Drop legacy flag”");
    expect(
      t3ToolOutcomeLabel(
        "work-item-update",
        completed({ action: "update", id: "wi:4", status: "in_progress" }, wireStarted),
      ),
    ).toBe("Started task “Audit API keys”");
    expect(
      summarizeT3ToolCalls("work-item-complete", [
        completed({ action: "update", id: "wi:1", status: "done" }, wireDone),
        completed({ action: "update", id: "wi:2", status: "done" }, wireDone2),
      ]),
    ).toEqual({
      label: "Completed 2 tasks",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls("work-item-cancel", [
        completed({ action: "update", id: "wi:3", status: "canceled" }, wireCanceled),
      ]),
    ).toEqual({
      label: "Canceled 1 task",
      failedCount: 0,
    });

    // Submit outcomes and create duplicates survive wire compaction and name the outcome.
    const wireSubmit = (verdict: string) =>
      compactDynamicToolOutput(
        {
          structuredContent: {
            item: { id: "wi:5", title: "Ship export", status: "in_progress" },
            verdict,
            gap: "partial",
            next: "Finish what is missing.",
          },
        },
        "t3_work_items",
      );
    expect(wireSubmit("rejected")).toEqual({
      item: { id: "wi:5", title: "Ship export", status: "in_progress" },
      verdict: "rejected",
    });
    expect(resolveT3McpToolDefinition("t3_work_items", { action: "submit" })?.summaryAction).toBe(
      "work-item-submit",
    );
    const submitCall = (verdict: string) =>
      completed({ action: "submit", id: "wi:5" }, wireSubmit(verdict));
    expect(t3ToolOutcomeLabel("work-item-submit", submitCall("accepted"))).toBe(
      "Completed “Ship export”",
    );
    expect(t3ToolOutcomeLabel("work-item-submit", submitCall("rejected"))).toBe(
      "“Ship export” not accepted yet",
    );
    expect(t3ToolOutcomeLabel("work-item-submit", submitCall("needs_owner"))).toBe(
      "“Ship export” waiting for your confirmation",
    );
    expect(summarizeT3ToolCalls("work-item-submit", [submitCall("accepted")]).label).toBe(
      "Submitted 1 task",
    );
    const wireDuplicate = compactDynamicToolOutput(
      {
        structuredContent: {
          item: { id: "wi:6", title: "Fix login", status: "todo" },
          duplicateOf: "wi:6",
        },
      },
      "t3_work_items",
    );
    expect(
      t3ToolOutcomeLabel(
        "work-item-create",
        completed({ action: "create", title: "Login is broken" }, wireDuplicate),
      ),
    ).toBe("Found existing task “Fix login”");

    // Every t3_work_items action has a translated entry in T3_TOOL_SENTENCES.
    for (const action of [undefined, "list", "read", "create", "update", "submit"] as const) {
      const def = resolveT3McpToolDefinition(
        "t3_work_items",
        action === undefined ? undefined : { action },
      );
      expect(def).not.toBeNull();
      expect(t3ToolSentence(def!.labels), String(action)).toBeDefined();
    }
  });
});
