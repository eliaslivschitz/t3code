import type { VcsStatusResult } from "@t3tools/contracts/git";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell, ThreadStructure } from "./state/models.ts";
import { threadCloseChecks, threadWaits } from "./threadClosing.ts";

const at = (minute: number) => DateTime.makeUnsafe(`2027-01-01T10:${minute}:00.000Z`);
const row = (item: object) => ({
  visibility: "local",
  item: { startedAt: at(10), updatedAt: at(10), ...item },
});

function thread(input: {
  readonly items?: ReadonlyArray<object>;
  readonly requests?: ReadonlyArray<object>;
  readonly runs?: ReadonlyArray<object>;
  readonly guests?: ReadonlyArray<object>;
}) {
  return {
    thread: { guestShare: input.guests ? { guestName: "Dana", messages: input.guests } : null },
    runtimeRequests: input.requests ?? [],
    runs: input.runs ?? [],
    visibleTurnItems: (input.items ?? []).map(row),
  } as unknown as ThreadStructure;
}

function shell(fields: object = {}) {
  return {
    worktreePath: "/work/tree",
    pendingBackgroundTasks: [],
    runtime: null,
    source: { pendingRuntimeRequest: null },
    ...fields,
  } as unknown as EnvironmentThreadShell;
}

const git = (fields: object = {}) =>
  ({
    isRepo: true,
    refName: "feature",
    isDefaultRef: false,
    hasUpstream: false,
    hasWorkingTreeChanges: false,
    workingTree: { files: [] },
    aheadCount: 0,
    aheadOfDefaultCount: 0,
    ...fields,
  }) as unknown as VcsStatusResult;

const waits = (input: Partial<Parameters<typeof threadWaits>[0]>) =>
  threadWaits(
    { thread: thread({}), shell: shell(), children: [], pageQuestions: 0, ...input },
    mSource,
    "en",
  );

describe("threadWaits", () => {
  it("counts a page choice the chat asks too once", () => {
    const mirrored = thread({
      requests: [{ id: "thread-page:t:1", status: "pending" }],
      items: [
        {
          type: "user_input_request",
          requestId: "thread-page:t:1",
          questions: [{ id: "color", question: "Which color?" }],
        },
      ],
    });
    expect(
      waits({ thread: mirrored, pageQuestions: 3 }).map(({ text, place }) => [text, place.kind]),
    ).toEqual([
      ["Which color?", "chat"],
      ["2 open choices", "page"],
    ]);
  });

  it("leads to a card in history that is not loaded, and drops it once answered", () => {
    const asking = shell({
      source: {
        pendingRuntimeRequest: {
          id: "secret-1",
          kind: "user_input",
          createdAt: at(10),
          userOnly: true,
        },
      },
    });
    expect(waits({ shell: asking }).map((wait) => wait.place)).toEqual([
      { kind: "chat", itemId: "secret-1" },
    ]);
    const secret = { type: "secret_request", id: "secret-1", runId: "run", label: "API key" };
    const runs = [{ id: "run", status: "running", requestedAt: at(10) }];
    const loaded = (secretStatus: string) => thread({ runs, items: [{ ...secret, secretStatus }] });
    expect(waits({ shell: asking, thread: loaded("pending") }).map((w) => w.text)).toEqual([
      "API key",
    ]);
    expect(waits({ shell: asking, thread: loaded("saved") })).toEqual([]);
  });

  it("misses nothing the server still waits for, also without its card", () => {
    const approval = { id: "approval-1", kind: "command", status: "pending", createdAt: at(10) };
    expect(waits({ thread: thread({ requests: [approval] }) }).map((w) => w.kind)).toEqual([
      "approval",
    ]);
    expect(
      waits({ shell: shell({ pendingGuestMessageCount: 1 }) }).map((wait) => wait.kind),
    ).toEqual(["guest"]);
  });

  it("stops waiting on a link card the user has written past, unless the server still does", () => {
    const items = [
      { type: "link_request", id: "link-1", linkStatus: "pending", reason: "Use the VPS" },
    ];
    const card = thread({ items });
    // An idle compaction is a completed run too, and the server does not count it.
    const compacted = thread({
      items,
      runs: [{ id: "run", status: "completed", requestedAt: at(11) }],
    });
    const named = { id: "link-1", kind: "user_input", createdAt: at(10), userOnly: true };
    expect(waits({ thread: compacted })).toEqual([]);
    expect(
      waits({
        thread: compacted,
        shell: shell({ source: { pendingRuntimeRequest: named } }),
      }).map((wait) => wait.text),
    ).toEqual(["Use the VPS"]);
    expect(waits({ thread: card }).map((wait) => wait.kind)).toEqual(["link"]);
    expect(
      waits({
        thread: card,
        shell: shell({ latestUserAuthoredMessageAt: "2027-01-01T10:11:00.000Z" }),
      }),
    ).toEqual([]);
  });
});

describe("threadCloseChecks", () => {
  const close = (input: Partial<Parameters<typeof threadCloseChecks>[0]>) => {
    const { state, checks } = threadCloseChecks(
      { waits: [], pageQuestions: 0, shell: shell(), cached: false, git: git(), ...input },
      mSource,
    );
    return [state, ...checks.map((check) => check.state)];
  };

  it("says yes only when every check was made and found nothing", () => {
    expect(close({})).toEqual(["clear", "clear", "clear", "clear", "clear"]);
    expect(close({ git: null })).toEqual(["unknown", "clear", "clear", "unknown", "unknown"]);
    expect(close({ shell: shell({ worktreePath: null }) })[0]).toBe("unknown");
    expect(close({ cached: true })).toEqual(Array(5).fill("unknown"));
    expect(close({ pageQuestions: null })[0]).toBe("unknown");
    expect(close({ git: git({ aheadOfDefaultCount: undefined }) })[0]).toBe("unknown");
    expect(close({ git: git({ refName: null }) })[0]).toBe("unknown");
    expect(close({ git: git({ isDefaultRef: true }) })[0]).toBe("unknown");
    expect(close({ git: git({ isDefaultRef: true, hasUpstream: true }) })[0]).toBe("clear");
    expect(close({ git: git({ hasWorkingTreeChanges: true }) })[0]).toBe("blocked");
    expect(close({ git: git({ aheadOfDefaultCount: 2 }) })[0]).toBe("blocked");
    expect(
      close({
        shell: shell({ pendingBackgroundTasks: [{ taskId: "build", kind: "command" }] }),
      })[0],
    ).toBe("blocked");
  });
});
