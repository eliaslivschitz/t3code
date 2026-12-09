import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { IsoDateTime, ProjectId, ThreadId, WorkItemId } from "./baseSchemas.ts";
import { CLIENT_GUARDED_RPC_SCOPES } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";
import {
  WORK_ITEM_NOTES_MAX_LENGTH,
  WORK_ITEM_TITLE_MAX_LENGTH,
  WorkItemChildrenCount,
  WorkItemClientCreationSource,
  WorkItemCreateInput,
  WorkItemDeleteInput,
  WorkItemDeleteResult,
  WorkItemDetail,
  WorkItemError,
  WorkItemFeedEvent,
  WorkItemGetInput,
  WorkItemGetResult,
  WorkItemHome,
  WorkItemHomeError,
  WorkItemIdConflictError,
  WorkItemMutationResult,
  WorkItemNotFoundError,
  WorkItemNotes,
  WorkItemOperationError,
  WorkItemOrigin,
  WorkItemParentCycleError,
  WorkItemPlacement,
  WorkItemRevision,
  WorkItemRevisionConflictError,
  WorkItemStatus,
  WorkItemSubscribeInput,
  WorkItemSubscribeScope,
  WorkItemSummary,
  WorkItemTitle,
  WorkItemUpdateInput,
  matchesWorkItemScope,
} from "./workItem.ts";

const decodeSummary = Schema.decodeUnknownSync(WorkItemSummary);
const encodeSummary = Schema.encodeUnknownSync(WorkItemSummary);
const decodeDetail = Schema.decodeUnknownSync(WorkItemDetail);
const decodeFeedEvent = Schema.decodeUnknownSync(WorkItemFeedEvent);
const decodeCreateInput = Schema.decodeUnknownSync(WorkItemCreateInput);
const decodeUpdateInput = Schema.decodeUnknownSync(WorkItemUpdateInput);
const decodeDeleteInput = Schema.decodeUnknownSync(WorkItemDeleteInput);
const decodeDeleteResult = Schema.decodeUnknownSync(WorkItemDeleteResult);
const decodeGetInput = Schema.decodeUnknownSync(WorkItemGetInput);
const decodeGetResult = Schema.decodeUnknownSync(WorkItemGetResult);
const decodeMutationResult = Schema.decodeUnknownSync(WorkItemMutationResult);
const decodeSubscribeInput = Schema.decodeUnknownSync(WorkItemSubscribeInput);
const decodeScope = Schema.decodeUnknownSync(WorkItemSubscribeScope);
const decodePlacement = Schema.decodeUnknownSync(WorkItemPlacement);
const decodeHome = Schema.decodeUnknownSync(WorkItemHome);
const decodeOrigin = Schema.decodeUnknownSync(WorkItemOrigin);
const decodeChildrenCount = Schema.decodeUnknownSync(WorkItemChildrenCount);
const decodeStatus = Schema.decodeUnknownSync(WorkItemStatus);
const decodeTitle = Schema.decodeUnknownSync(WorkItemTitle);
const decodeNotes = Schema.decodeUnknownSync(WorkItemNotes);
const decodeRevision = Schema.decodeUnknownSync(WorkItemRevision);
const decodeClientCreationSource = Schema.decodeUnknownSync(WorkItemClientCreationSource);
const decodeError = Schema.decodeUnknownSync(WorkItemError);
const encodeError = Schema.encodeUnknownSync(WorkItemError);

const sampleSummary = {
  id: WorkItemId.make("wi:1"),
  title: "Ship Phase 1A",
  status: "todo" as const,
  home: { _tag: "project" as const, projectId: ProjectId.make("project:1") },
  resolvedProjectId: ProjectId.make("project:1"),
  parentId: null,
  sortKey: "n",
  origin: {
    createdBy: "user" as const,
    creationSource: "web" as const,
    threadId: null,
  },
  children: { total: 2, closed: 1 },
  revision: 1,
  createdAt: IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  completedAt: null,
  activeThreadId: null,
  review: null,
};

describe("workItem contracts", () => {
  it("round-trips summaries, details, inputs, scopes, homes, and placements", () => {
    expect(encodeSummary(decodeSummary(sampleSummary))).toEqual(sampleSummary);
    const { activeThreadId: _activeThreadId, review: _review, ...legacySummary } = sampleSummary;
    expect(decodeSummary(legacySummary)).toEqual(sampleSummary);
    expect(decodeDetail({ ...legacySummary, notes: "" }).verifications).toEqual([]);
    expect(decodeDetail({ ...sampleSummary, notes: "Body" }).notes).toBe("Body");
    expect(decodeStatus("in_progress")).toBe("in_progress");
    expect(decodeHome({ _tag: "environment" })).toEqual({ _tag: "environment" });
    expect(decodeHome({ _tag: "thread", threadId: ThreadId.make("thread:1") })).toEqual({
      _tag: "thread",
      threadId: ThreadId.make("thread:1"),
    });
    expect(decodeOrigin(sampleSummary.origin)).toEqual(sampleSummary.origin);
    expect(decodeChildrenCount({ total: 0, closed: 0 })).toEqual({ total: 0, closed: 0 });
    expect(decodeScope({ _tag: "all" })).toEqual({ _tag: "all" });
    expect(decodeSubscribeInput({ scope: { _tag: "thread", threadId: "thread:1" } })).toEqual({
      scope: { _tag: "thread", threadId: ThreadId.make("thread:1") },
    });
    expect(decodePlacement({ _tag: "between", prevId: "wi:a", nextId: null })).toEqual({
      _tag: "between",
      prevId: WorkItemId.make("wi:a"),
      nextId: null,
    });
    expect(decodeCreateInput({ title: "  Trimmed  " }).title).toBe("Trimmed");
    expect(decodeUpdateInput({ id: "wi:1", status: "done", expectedRevision: 1 })).toMatchObject({
      id: WorkItemId.make("wi:1"),
      status: "done",
      expectedRevision: 1,
    });
    expect(decodeGetInput({ id: "wi:1" })).toEqual({ id: WorkItemId.make("wi:1") });
    expect(decodeGetResult({ item: { ...sampleSummary, notes: "" } }).item.id).toBe(
      sampleSummary.id,
    );
    expect(decodeMutationResult({ item: { ...sampleSummary, notes: "" } }).item.id).toBe(
      sampleSummary.id,
    );
    expect(decodeDeleteInput({ id: "wi:1" })).toEqual({ id: WorkItemId.make("wi:1") });
    expect(
      decodeDeleteResult({ removedIds: ["wi:1"], removedItems: [{ ...sampleSummary, notes: "" }] }),
    ).toEqual({
      removedIds: [WorkItemId.make("wi:1")],
      removedItems: [{ ...sampleSummary, notes: "", verifications: [] }],
    });
  });

  it("enforces title/notes bounds and drops unrecognized future feed items gracefully", () => {
    expect(() => decodeTitle("   ")).toThrow();
    expect(() => decodeTitle("\u0000hello")).toThrow();
    expect(() => decodeTitle("line1\nline2")).toThrow();
    expect(() => decodeTitle("\u200B\uFEFF")).toThrow();
    expect(() => decodeTitle("\u3164")).toThrow();
    expect(() => decodeTitle("\u2800")).toThrow();
    expect(() => decodeTitle("\u0301\u0301")).toThrow();
    expect(() => decodeTitle("\u202Egnp.exe")).toThrow();
    expect(() => decodeTitle("\u2066override")).toThrow();
    expect(decodeTitle("שָׁלוֹם 🚀")).toBe("שָׁלוֹם 🚀");
    expect(() => decodeTitle("a".repeat(WORK_ITEM_TITLE_MAX_LENGTH + 1))).toThrow();
    expect(() => decodeTitle("\u00AD")).toThrow();
    expect(() => decodeTitle("\u180E")).toThrow();
    expect(() => decodeTitle("line\u2028break")).toThrow();
    expect(() => decodeTitle("para\u2029break")).toThrow();
    expect(decodeTitle("a".repeat(WORK_ITEM_TITLE_MAX_LENGTH))).toHaveLength(
      WORK_ITEM_TITLE_MAX_LENGTH,
    );
    expect(decodeNotes("")).toBe("");
    expect(() => decodeNotes("x".repeat(WORK_ITEM_NOTES_MAX_LENGTH + 1))).toThrow();
    expect(decodeRevision(1)).toBe(1);
    expect(() => decodeRevision(0)).toThrow();
    expect(decodeClientCreationSource("mobile")).toBe("mobile");
    expect(() => decodeClientCreationSource("mcp")).toThrow();

    // WS WorkItemCreateInput strips arbitrary client-forged origin fields.
    const decodedCreate = decodeCreateInput({
      title: "User task",
      creationSource: "mobile",
      origin: { createdBy: "agent", creationSource: "mcp", threadId: "thread:forged" },
    });
    expect(decodedCreate).toEqual({ title: "User task", creationSource: "mobile" });
    expect("origin" in decodedCreate).toBe(false);

    const snapshot = decodeFeedEvent({
      _tag: "snapshot",
      items: [sampleSummary, { id: "wi:future", status: "future_status" }],
      truncated: true,
      totalCount: 1200,
    });
    expect(snapshot).toEqual({
      _tag: "snapshot",
      items: [sampleSummary],
      truncated: true,
      totalCount: 1200,
    });
  });

  it("round-trips tagged errors and registers write RPC scopes", () => {
    const errors = [
      new WorkItemNotFoundError({ id: WorkItemId.make("wi:missing") }),
      new WorkItemParentCycleError({
        id: WorkItemId.make("wi:a"),
        parentId: WorkItemId.make("wi:b"),
      }),
      new WorkItemHomeError({
        reason: "scratch_project_not_allowed",
        projectId: ProjectId.make("project:scratch"),
      }),
      new WorkItemRevisionConflictError({
        id: WorkItemId.make("wi:a"),
        expectedRevision: 1,
        actualRevision: 2,
      }),
      new WorkItemIdConflictError({
        id: WorkItemId.make("wi:dup"),
      }),
      new WorkItemOperationError({
        operation: "create",
        id: WorkItemId.make("wi:a"),
        cause: new Error("boom"),
      }),
    ];
    for (const error of errors) {
      expect(error.message.length).toBeGreaterThan(0);
      expect(decodeError(encodeError(error))._tag).toBe(error._tag);
    }
    expect(errors[0]?.message).toBe("Task not found.");
    expect(errors[1]?.message).toContain("can't be moved under its own subtask");
    expect(errors[2]?.message).toContain("can't be saved in No project (Scratch)");
    expect(errors[3]?.message).toContain("Read it again, then retry");
    expect(errors[4]?.message).toContain("already uses this id");

    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.workItemsCreate]).toBeDefined();
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.workItemsUpdate]).toBeDefined();
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.workItemsDelete]).toBeDefined();
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.workItemsRestore]).toBeDefined();
  });

  it("matches thread and all subscription scopes by home or origin thread", () => {
    const threadA = ThreadId.make("thread:a");
    const threadB = ThreadId.make("thread:b");
    const scope = { _tag: "thread" as const, threadId: threadA };

    const ownedByA = {
      home: { _tag: "thread" as const, threadId: threadA },
      origin: sampleSummary.origin,
    };
    const createdByA = {
      home: { _tag: "environment" as const },
      origin: {
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
        threadId: threadA,
      },
    };
    const unrelated = {
      home: { _tag: "thread" as const, threadId: threadB },
      origin: sampleSummary.origin,
    };

    expect(matchesWorkItemScope(ownedByA, scope)).toBe(true);
    expect(matchesWorkItemScope(createdByA, scope)).toBe(true);
    expect(matchesWorkItemScope(unrelated, scope)).toBe(false);
    expect(matchesWorkItemScope(unrelated, { _tag: "all" })).toBe(true);
  });
});
