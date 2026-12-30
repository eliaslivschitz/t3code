import { expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  MessageId,
  RunId,
} from "@t3tools/contracts/baseSchemas";
import { LiveCallError } from "@t3tools/contracts/speech";
import { assistantInbox } from "@t3tools/shared/assistantInbox";
import {
  assistantRequest,
  formatProjectAssistantMessage,
  requestAssistant,
  resolveAssistantThread,
  resolveProjectDevAssistant,
  takeAssistantRequest,
} from "./assistantCall.ts";
import * as DateTime from "effect/DateTime";
import {
  buildGeminiLiveSetupMessage,
  createGeminiLiveProtocolSession,
  encodePcm16Base64,
  liveCaptureRate,
  type GeminiLiveSocketConstructor,
  type LiveCallEvent,
  type LiveCallOptions,
} from "./geminiLive.ts";
import { buildOpenAIRealtimeSetup } from "./openaiRealtime.ts";
import { createLiveScreenActions } from "./liveScreenActions.ts";
import { createLiveItemControls } from "./liveItemControls.ts";
import {
  liveThreadItemActions,
  setThreadFolds,
  shownThreadItems,
  type LiveThreadItem,
} from "./liveThreadItems.ts";
import { foldAssistantHistory, type ThreadFeedEntry } from "../work-log/threadFeed.ts";
import { INITIAL_RUN_FOLDS } from "../work-log/runFolds.ts";
import { liveToolArgument } from "./liveToolArguments.ts";
import { defaultLivePreferences } from "./geminiLiveHistory.ts";
import {
  liveThreadNote,
  liveThreadState,
  type LiveThreadFeed,
  type LiveThreadProjection,
  type LiveThreadState,
} from "./liveThreadFeed.ts";
import type { LiveCallFailure } from "./liveCallFailure.ts";
import type { LiveRunReceipt } from "./liveRunResult.ts";
import { createLiveCaptionsStore, liveCaptionStatus } from "./liveCaptions.ts";
import { matchLiveThread, searchLiveThreads } from "./liveControl.ts";

it("keeps assistant calls in the bound inbox after a rename or when a namesake is visible", () => {
  const project = {
    environmentId: EnvironmentId.make(assistantInbox.environmentId),
    id: ProjectId.make(assistantInbox.projectId),
    title: "assistant",
    archivedAt: null,
  };
  const inbox = {
    environmentId: project.environmentId,
    id: ThreadId.make(assistantInbox.threadId),
    projectId: project.id,
    title: "Renamed",
    archivedAt: null,
  };
  const other = { ...inbox, id: ThreadId.make("other"), title: "T3 Assistant" };
  expect(resolveAssistantThread([other, inbox], [project])).toBe(inbox);
  expect(resolveAssistantThread([other], [project])).toBeNull();
  const remote = { ...project, environmentId: EnvironmentId.make("remote") };
  const namesake = { ...other, environmentId: remote.environmentId };
  expect(
    resolveAssistantThread([namesake], [remote, { ...project, id: ProjectId.make("other") }]),
  ).toBeNull();
  expect(resolveAssistantThread([namesake], [remote])).toBe(namesake);
  expect(
    resolveAssistantThread([inbox], [{ ...project, archivedAt: "2026-01-01T00:00:00Z" }]),
  ).toBeNull();
});

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  readonly sent: string[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  json(index: number) {
    return JSON.parse(this.sent.at(index)!);
  }
}

const idle: LiveThreadState = {
  status: "idle",
  runId: null,
  userMessageId: null,
  runningFor: null,
  step: null,
  waitingFor: null,
  waitingId: null,
  reply: null,
  queued: 0,
};

function fakeFeed(initial: LiveThreadState) {
  let state = initial;
  let listener: ((next: LiveThreadState) => void) | undefined;
  const feed: LiveThreadFeed = {
    read: () => state,
    rows: () => ["user: hello"],
    queue: () => [],
    subscribe: (next) => {
      listener = next;
    },
  };
  return {
    feed,
    push(next: LiveThreadState) {
      state = next;
      listener?.(next);
    },
  };
}

function call(live: LiveCallOptions & { readonly now?: () => number } = {}) {
  FakeSocket.all = [];
  const events: LiveCallEvent[] = [];
  const onReady = vi.fn();
  const onClose = vi.fn<(failure: LiveCallFailure | null) => void>();
  const session = createGeminiLiveProtocolSession({
    visibleThread: ["user: hello"],
    allowThreadSearch: true,
    ...live,
    onEvent: (event) => events.push(event),
    token: "first",
    onReady,
    onAudioPcm16: () => {},
    onInterrupted: () => {},
    onClose,
    WebSocket: FakeSocket as unknown as GeminiLiveSocketConstructor,
  });
  const socket = FakeSocket.all[0]!;
  socket.open();
  socket.receive(live.provider === "openai" ? { type: "session.updated" } : { setupComplete: {} });
  return { session, socket, events, onReady, onClose };
}

const toolCall = (id: string, name: string, args: Record<string, string> = {}) => ({
  toolCall: { functionCalls: [{ id, name, args }] },
});

const loud = new Int16Array(640).fill(8_000);
const quiet = new Int16Array(640);

const at = DateTime.makeUnsafe("2026-12-08T10:00:00.000Z");
const run = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "run-1",
  ordinal: 1,
  userMessageId: "message-1",
  status,
  startedAt: at,
  ...extra,
});

it("describes the latest run, its step, what it waits for and its finished reply", () => {
  const projection = (status: string, more: Partial<LiveThreadProjection> = {}) =>
    ({
      runs: [run("completed", { id: "run-0", ordinal: 0 }), run(status)],
      messages: [
        {
          role: "assistant",
          text: "Build passed, 2 tests failed.",
          streaming: false,
          runId: "run-1",
        },
      ],
      turnItems: [
        { runId: "run-1", type: "file_change", fileName: "src/a.ts", status: "completed" },
        { runId: "run-1", type: "command_execution", input: "vp test\n--watch", status: "running" },
      ],
      runtimeRequests: [],
      ...more,
    }) as unknown as LiveThreadProjection;
  const running = liveThreadState(projection("running"), DateTime.toEpochMillis(at) + 42_000);
  expect(running).toMatchObject({
    status: "running",
    runId: "run-1",
    runningFor: 42,
    step: "Ran vp test",
    reply: null,
  });
  expect(liveThreadState(projection("completed"))).toMatchObject({
    status: "completed",
    runningFor: null,
    reply: "Build passed, 2 tests failed.",
  });
  const waiting = liveThreadState(
    projection("waiting", {
      turnItems: [
        {
          runId: "run-1",
          type: "approval_request",
          requestId: "req",
          prompt: "Allow rm -rf dist?",
        },
      ],
      runtimeRequests: [{ id: "req", status: "pending", kind: "command" }],
    } as unknown as Partial<LiveThreadProjection>),
  );
  expect(waiting.waitingFor).toBe("Allow rm -rf dist?");
  expect(liveThreadState(null)).toEqual(idle);
});

it("speaks a run's end and a new wait once, and stays quiet for starts and steps", () => {
  const running = { ...idle, status: "running" as const, runId: "r", step: "Ran a" };
  expect(liveThreadNote(idle, running)).toBeNull();
  expect(liveThreadNote(running, { ...running, step: "Ran b" })).toBeNull();
  const done = { ...running, status: "completed" as const, reply: "Done." };
  expect(liveThreadNote(running, done)).toEqual({
    kind: "ended",
    text: 'T3 thread update: the agent\'s run completed. Its reply: "Done."',
  });
  expect(liveThreadNote(done, done)).toBeNull();
  const waiting = { ...running, waitingFor: "file-change", waitingId: "req" };
  expect(liveThreadNote(running, waiting)?.kind).toBe("waiting");
  // The approval's own text arriving later is the same request, not a second announcement.
  expect(liveThreadNote(waiting, { ...waiting, waitingFor: "Changed files" })).toBeNull();
});

it("tells the call when a run started elsewhere ends, once, after the caller stops talking", () => {
  const thread = fakeFeed({ ...idle, status: "running", runId: "r", userMessageId: "m" });
  const { socket, events } = call({ threadFeed: thread.feed });
  const before = socket.sent.length;
  thread.push({ ...idle, status: "running", runId: "r", userMessageId: "m", step: "Ran x" });
  expect(socket.sent).toHaveLength(before);
  const done = {
    ...idle,
    status: "completed" as const,
    runId: "r",
    userMessageId: "m",
    reply: "ok",
  };
  thread.push(done);
  thread.push({ ...done });
  expect(socket.sent).toHaveLength(before + 1);
  expect(socket.json(-1).realtimeInput.text).toContain("run completed");
  expect(events.filter((e) => e.type === "action" && e.action === "update")).toHaveLength(1);
  expect(events.filter((e) => e.type === "thread").at(-1)).toMatchObject({ state: done });
});

it("does not announce the end of a run the call sent itself; its receipt reports it", async () => {
  const thread = fakeFeed(idle);
  const receipt: LiveRunReceipt = Object.assign(() => {}, { messageId: "mine" });
  const { socket } = call({ threadFeed: thread.feed, onSendMessage: async () => receipt });
  socket.receive(toolCall("send", "send_thread_message", { text: "run the tests" }));
  await Promise.resolve();
  await Promise.resolve();
  const before = socket.sent.length;
  thread.push({ ...idle, status: "completed", runId: "r", userMessageId: "mine" });
  expect(socket.sent).toHaveLength(before);
});

it("does not let a thread update start work before the caller speaks", () => {
  const send = vi.fn(async () => {});
  const thread = fakeFeed(idle);
  const { socket } = call({ threadFeed: thread.feed, onSendMessage: send });
  thread.push({ ...idle, status: "completed", runId: "r", reply: "Want me to run the tests?" });
  socket.receive(toolCall("eager", "send_thread_message", { text: "run the tests" }));
  expect(send).not.toHaveBeenCalled();
  expect(socket.json(-1).toolResponse.functionResponses[0].response.success).toBe(false);
  socket.receive({ serverContent: { inputTranscription: { text: "yes, run them" } } });
  socket.receive(toolCall("asked", "send_thread_message", { text: "run the tests" }));
  expect(send).toHaveBeenCalledOnce();
});

it("removes a queued message from the queue without sending the agent anything", async () => {
  const send = vi.fn(async () => {});
  const remove = vi.fn(async () => {});
  const queue = {
    list: () => [
      { id: "q1", text: "first" },
      { id: "q2", text: "second" },
    ],
    remove,
    edit: vi.fn(async () => {}),
  };
  const { socket, events } = call({ onSendMessage: send, queue });
  socket.receive(toolCall("list", "list_queue"));
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toMatchObject({
    success: true,
    queue: [{ id: "q1" }, { id: "q2" }],
  });
  socket.receive(toolCall("drop", "remove_queued_message", { id: "q2" }));
  await Promise.resolve();
  expect(remove).toHaveBeenCalledWith("q2");
  expect(send).not.toHaveBeenCalled();
  expect(socket.json(-1).toolResponse.functionResponses[0]).toMatchObject({
    id: "drop",
    response: { success: true },
  });
  expect(events).toContainEqual({ type: "action", action: "queue", state: "done" });
});

it("edits a queued message and reports a queue change that failed", async () => {
  const send = vi.fn(async () => {});
  const edit = vi.fn(async () => {});
  const queue = {
    list: () => [{ id: "q1", text: "first" }],
    remove: vi.fn(async () => {
      throw new Error("That message is not in the queue.");
    }),
    edit,
  };
  const { socket } = call({ onSendMessage: send, queue });
  socket.receive(toolCall("edit", "edit_queued_message", { id: "q1", text: "better" }));
  await Promise.resolve();
  expect(edit).toHaveBeenCalledWith("q1", "better");
  socket.receive(toolCall("gone", "remove_queued_message", { id: "q9" }));
  await Promise.resolve();
  await Promise.resolve();
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toMatchObject({
    success: false,
    error: "That message is no longer queued. Call list_queue again.",
  });
  expect(send).not.toHaveBeenCalled();
});

it("controls only the discovered foreground thread, even when a second screen has the same ids", async () => {
  const screens = createLiveScreenActions();
  const control = screens.control("one");
  const pinned = screens.control("one", "thread");
  const run = vi.fn();
  const actions = () => [{ id: "show_side_chats", description: "Open side chats", run }];
  screens.mount({ environmentId: "two", threadId: "thread", actions });
  const leave = screens.mount({ environmentId: "one", threadId: "thread", actions });
  expect(pinned.list()).toHaveLength(1);
  expect(control.list()).toHaveLength(1);
  leave();
  screens.mount({ environmentId: "one", threadId: "other", actions });
  await expect(control.run("show_side_chats", undefined)).rejects.toThrow("list_ui_actions");
  expect(pinned.list()).toEqual([]);
  expect(run).not.toHaveBeenCalled();
  control.list();
  await control.run("show_side_chats", undefined);
  expect(run).toHaveBeenCalledOnce();
});

it("routes voice to a single current control and leaves destructive confirmation to the user", async () => {
  const screens = createLiveScreenActions();
  const items = createLiveItemControls();
  const remove = vi.fn();
  const confirm = vi.fn(() => ({ onConfirm: remove }));
  const press = () => {
    confirm();
  };
  const item = { target: "side_chat:x", label: "Twin", action: "request_delete_side_chat", press };
  let allowed = true;
  const unmount = items.mount(() => [item]);
  const other = vi.fn();
  items.mount(() => [{ ...item, target: "side_chat:y", press: other }]);
  screens.mount({
    environmentId: "one",
    threadId: "t",
    actions: () => (allowed ? items.actions() : []),
  });
  const ui = screens.control("one", "t");
  expect(ui.list().map((action) => action.id)).toEqual(["list_item_controls", item.action]);
  expect(JSON.parse(String(await ui.run("list_item_controls", undefined))).items).toHaveLength(2);
  await expect(ui.run(item.action, "Twin")).rejects.toThrow();
  await expect(ui.run(item.action, item.target)).resolves.toContain("unverified");
  expect(confirm).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  allowed = false;
  await expect(ui.run(item.action, item.target)).rejects.toThrow();
  allowed = true;
  const duplicate = items.mount(() => [item]);
  await expect(ui.run(item.action, item.target)).rejects.toThrow();
  duplicate();
  unmount();
  await expect(ui.run(item.action, item.target)).rejects.toThrow();
  expect(confirm).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
});

it("shares through the mounted sheet and stops offering a fork when the provider withdraws it", async () => {
  const items = createLiveItemControls();
  const share = vi.fn();
  const fork = vi.fn();
  const message = { target: "message:1", label: "reply" };
  let canFork = true;
  items.mount(() => [
    { ...message, action: "open_response_share_sheet", press: share },
    ...(canFork ? [{ ...message, action: "fork_from_response", press: fork }] : []),
  ]);
  const screens = createLiveScreenActions();
  screens.mount({ environmentId: "one", threadId: "t", actions: items.actions });
  const ui = screens.control("one", "t");
  const send = vi.fn();
  const { socket } = call({ uiActions: ui, onSendMessage: send });
  socket.receive(toolCall("list", "list_ui_actions"));
  socket.receive(
    toolCall("share", "run_ui_action", {
      action: "open_response_share_sheet",
      value: message.target,
    }),
  );
  await Promise.resolve();
  expect(share).toHaveBeenCalledOnce();
  canFork = false;
  await expect(ui.run("fork_from_response", message.target)).rejects.toThrow();
  expect(fork).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("reads committed Lite disclosures and keeps the caller's choices when an answer is streaming", async () => {
  const threadId = ThreadId.make("demo");
  const runId = RunId.make("r");
  const entries: ThreadFeedEntry[] = (["user", "assistant"] as const).map((role, index) => ({
    type: "message",
    id: role,
    createdAt: "2026-12-29T10:00:00Z",
    message: {
      id: MessageId.make(role),
      role,
      runId,
      sourceThreadId: threadId,
      visibility: "local",
      text: role,
      attachments: [],
      streaming: index === 1,
      createdBy: role === "user" ? "user" : "agent",
      createdAt: "2026-12-29T10:00:00Z",
      updatedAt: "2026-12-29T10:00:00Z",
    },
  }));
  let state = {
    runFolds: INITIAL_RUN_FOLDS,
    questionChoices: new Map<MessageId, boolean>(),
    revealedMessageId: null,
    expandedWorkGroups: {},
    expandedWorkRows: {},
  };
  const read = () =>
    shownThreadItems(
      foldAssistantHistory(entries, state.questionChoices, null),
      state.expandedWorkRows,
      new Map(),
    );
  const actions = liveThreadItemActions(
    read,
    async (folds, open) => {
      state = setThreadFolds(state, folds, open);
    },
    vi.fn(),
  );
  expect(read().map((item) => item.id)).toEqual(["message:user", "message:assistant"]);
  await actions.find((action) => action.id === "collapse_all")!.run();
  expect(read().map((item) => item.id)).toEqual(["message:user"]);
  await actions.find((action) => action.id === "expand_item")!.run("message:user");
  expect(read()).toHaveLength(2);
  const stale = liveThreadItemActions(read, async () => {}, vi.fn());
  await expect(
    stale.find((action) => action.id === "collapse_item")!.run("message:user"),
  ).rejects.toThrow("Check list_thread_items");
});

it("folds the loaded conversation and nested work without sending a message", async () => {
  const screens = createLiveScreenActions();
  const first = MessageId.make("first");
  const last = MessageId.make("last");
  const work = RunId.make("work");
  let state = {
    runFolds: INITIAL_RUN_FOLDS,
    questionChoices: new Map([
      [first, true],
      [last, true],
    ]),
    revealedMessageId: null,
    expandedWorkGroups: {},
    expandedWorkRows: {},
  };
  const items = (): LiveThreadItem[] => [
    ...[first, last].map((key) => ({
      id: key,
      label: key,
      messageId: key,
      fold: { kind: "question" as const, key, open: state.questionChoices.get(key)! },
    })),
    ...(state.questionChoices.get(first)
      ? [
          {
            id: work,
            label: "Work",
            fold: {
              kind: "work" as const,
              key: work,
              open: state.runFolds.expandedRunIds.has(work),
            },
          },
        ]
      : []),
  ];
  const jump = vi.fn();
  screens.mount({
    environmentId: "env",
    threadId: "thread",
    actions: () =>
      liveThreadItemActions(
        items,
        async (folds, open) => {
          state = setThreadFolds(state, folds, open);
        },
        jump,
      ),
  });
  const uiActions = screens.control("env", "thread");
  const send = vi.fn(async () => {});
  const { socket } = call({ onSendMessage: send, uiActions });
  socket.receive(toolCall("show", "list_ui_actions"));
  socket.receive(toolCall("fold", "run_ui_action", { action: "collapse_all" }));
  await flush();
  expect(response(socket)).toMatchObject({ success: true });
  expect(items().map((item) => item.fold?.open)).toEqual([false, false]);
  await uiActions.run("expand_item", first);
  expect(items().map((item) => item.fold?.open)).toEqual([true, false, false]);
  await uiActions.run("collapse_item", first);
  await uiActions.run("expand_all", undefined);
  expect(items().map((item) => item.fold?.open)).toEqual([true, true, true]);
  await uiActions.run("jump_to_message", last);
  expect(jump).toHaveBeenCalledWith(last);
  await expect(uiActions.run("collapse_item", "stale")).rejects.toThrow("unavailable");
  expect(send).not.toHaveBeenCalled();
});

it("operates the screen through the client's own actions and sends the agent nothing", async () => {
  const send = vi.fn(async () => {});
  const run = vi.fn(async () => "Opened settings.");
  const uiActions = {
    list: () => [{ id: "open_settings", description: "Open settings" }],
    run,
  };
  const { socket } = call({ onSendMessage: send, uiActions });
  socket.receive(toolCall("what", "list_ui_actions"));
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toMatchObject({
    success: true,
    actions: [{ id: "open_settings" }],
  });
  socket.receive(toolCall("go", "run_ui_action", { action: "open_settings" }));
  await Promise.resolve();
  await Promise.resolve();
  expect(run).toHaveBeenCalledWith("open_settings", undefined);
  expect(send).not.toHaveBeenCalled();
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toMatchObject({
    success: true,
    note: "Opened settings.",
  });
});

const response = (socket: FakeSocket) => socket.json(-1).toolResponse.functionResponses[0].response;
const flush = async () => {
  for (let turn = 0; turn < 4; turn++) await Promise.resolve();
};

function fullQueue(initial = ["q1", "q2", "q3"]) {
  let ids = initial;
  const queue = {
    list: () => ids.map((id) => ({ id, text: "text " + id })),
    remove: vi.fn(async (id: string) => {
      ids = ids.filter((candidate) => candidate !== id);
    }),
    edit: vi.fn(async () => {}),
    reorder: vi.fn(async () => {}),
    promote: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
  };
  return { queue, drop: (id: string) => (ids = ids.filter((candidate) => candidate !== id)) };
}

it("lists the queue in delivery order with 1-based positions", () => {
  const { queue } = fullQueue();
  const { socket } = call({ queue });
  socket.receive(toolCall("list", "list_queue"));
  expect(response(socket)).toMatchObject({
    success: true,
    queue: [
      { position: 1, id: "q1" },
      { position: 2, id: "q2" },
      { position: 3, id: "q3" },
    ],
  });
});

it("fails a queue change whose id vanished after the list, and removes and sends nothing", async () => {
  const send = vi.fn(async () => {});
  const { queue, drop } = fullQueue();
  const { socket } = call({ onSendMessage: send, queue });
  socket.receive(toolCall("list", "list_queue"));
  drop("q2");
  for (const [id, name, args] of [
    ["rm", "remove_queued_message", { id: "q2" }],
    ["ed", "edit_queued_message", { id: "q2", text: "x" }],
    ["re", "reorder_queued_message", { id: "q1", before_id: "q2" }],
    ["pr", "promote_queued_message", { id: "q2" }],
    ["rs", "resume_queue", { id: "q2" }],
  ] as const) {
    socket.receive(toolCall(id, name, args));
    await flush();
    expect(response(socket)).toMatchObject({
      success: false,
      error: expect.stringContaining("no longer queued"),
    });
  }
  expect(queue.remove).not.toHaveBeenCalled();
  expect(queue.edit).not.toHaveBeenCalled();
  expect(queue.reorder).not.toHaveBeenCalled();
  expect(queue.promote).not.toHaveBeenCalled();
  expect(queue.resume).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("reorders, promotes and resumes by id without sending the agent a message", async () => {
  const send = vi.fn(async () => {});
  const { queue } = fullQueue();
  const { socket, events } = call({ onSendMessage: send, queue });
  socket.receive(toolCall("a", "reorder_queued_message", { id: "q3", before_id: "q1" }));
  await flush();
  expect(queue.reorder).toHaveBeenCalledWith("q3", "q1");
  expect(response(socket)).toMatchObject({ success: true });
  socket.receive(toolCall("b", "reorder_queued_message", { id: "q1" }));
  await flush();
  expect(queue.reorder).toHaveBeenLastCalledWith("q1", null);
  socket.receive(toolCall("c", "promote_queued_message", { id: "q2" }));
  await flush();
  expect(queue.promote).toHaveBeenCalledWith("q2");
  socket.receive(toolCall("d", "resume_queue"));
  await flush();
  expect(queue.resume).toHaveBeenCalledWith(undefined);
  expect(send).not.toHaveBeenCalled();
  expect(
    events.filter((e) => e.type === "action" && e.action === "queue" && e.state === "done"),
  ).toHaveLength(4);
});

it("reports a queue operation the client cannot do instead of pretending", async () => {
  const { queue } = fullQueue();
  const { reorder: _reorder, ...partial } = queue;
  const { socket } = call({ onSendMessage: vi.fn(async () => {}), queue: partial });
  socket.receive(toolCall("a", "reorder_queued_message", { id: "q1" }));
  await flush();
  expect(response(socket)).toMatchObject({ success: false });
});

it("searches T3 agent actions as a lookup and bounds the answer", async () => {
  const send = vi.fn(async () => {});
  const search = vi.fn(async () => ({
    actions: Array.from({ length: 14 }, (_, index) => ({
      name: "action_" + index,
      description: "d".repeat(900),
      inputSchema: { type: "object", big: "s".repeat(3_000) },
    })),
  }));
  const { socket, events } = call({ onSendMessage: send, agentActions: { search, run: vi.fn() } });
  socket.receive(toolCall("find", "find_t3_actions", { query: " list threads " }));
  await flush();
  expect(search).toHaveBeenCalledWith("list threads");
  const found = response(socket);
  expect(found.success).toBe(true);
  expect(found.actions).toHaveLength(10);
  expect(found.actions[0].description).toHaveLength(400);
  expect(JSON.stringify(found.actions).length).toBeLessThanOrEqual(10_000);
  expect(send).not.toHaveBeenCalled();
  expect(events).toContainEqual({ type: "action", action: "agent", state: "done" });
});

it("passes a failed agent action search on as an error", async () => {
  const { socket, events } = call({
    onSendMessage: vi.fn(async () => {}),
    agentActions: { search: vi.fn(async () => Promise.reject(new Error("boom"))), run: vi.fn() },
  });
  socket.receive(toolCall("find", "find_t3_actions", { query: "threads" }));
  await flush();
  expect(response(socket)).toMatchObject({ success: false });
  expect(events).toContainEqual({ type: "action", action: "agent", state: "failed" });
});

it("runs a found T3 action with its JSON arguments, bounded, and sends the agent nothing", async () => {
  const send = vi.fn(async () => {});
  const run = vi.fn(async () => ({ success: true, output: "x".repeat(9_000) }));
  const onAssistantAction = vi.fn();
  const { socket } = call({
    onAssistantAction,
    onSendMessage: send,
    agentActions: { search: vi.fn(), run },
  });
  socket.receive(
    toolCall("go", "run_t3_action", { action: "t3_thread_list", arguments: '{"limit":"5"}' }),
  );
  await flush();
  expect(onAssistantAction).toHaveBeenCalledWith("t3_thread_list", undefined, expect.any(String));
  expect(run).toHaveBeenCalledWith("t3_thread_list", '{"limit":"5"}');
  expect(response(socket)).toMatchObject({ success: true });
  expect(response(socket).note).toHaveLength(4_000);
  expect(send).not.toHaveBeenCalled();
});

it("never reports success for a T3 action that failed or had bad arguments", async () => {
  const run = vi.fn(async () => ({ success: false, output: "", error: "No permission." }));
  const onAssistantAction = vi.fn();
  const { socket } = call({
    onAssistantAction,
    onSendMessage: vi.fn(async () => {}),
    agentActions: { search: vi.fn(), run },
  });
  socket.receive(toolCall("a", "run_t3_action", { action: "t3_thread_update", arguments: "{}" }));
  await flush();
  expect(response(socket)).toMatchObject({ success: false, error: "No permission." });
  expect(onAssistantAction).not.toHaveBeenCalled();
  socket.receive(toolCall("b", "run_t3_action", { action: "t3_thread_update", arguments: "[1]" }));
  await flush();
  socket.receive(
    toolCall("c", "run_t3_action", { action: "t3_thread_update", arguments: "{oops" }),
  );
  await flush();
  expect(run).toHaveBeenCalledOnce();
  expect(response(socket)).toMatchObject({ success: false });
});

it("reports a timed-out T3 action once even if success arrives late", async () => {
  vi.useFakeTimers();
  try {
    const pending = Promise.withResolvers<{ success: boolean; output: string }>();
    const { socket, events } = call({
      onSendMessage: vi.fn(async () => {}),
      agentActions: { search: vi.fn(), run: vi.fn(() => pending.promise) },
    });
    socket.receive(
      toolCall("slow", "run_t3_action", { action: "t3_thread_list", arguments: "{}" }),
    );
    await vi.advanceTimersByTimeAsync(21_000);
    expect(response(socket)).toMatchObject({
      success: false,
      error: expect.stringContaining("did not confirm"),
    });
    pending.resolve({ success: true, output: "late" });
    await flush();
    expect(events).not.toContainEqual({ type: "action", action: "agent", state: "done" });
  } finally {
    vi.useRealTimers();
  }
});

it("blocks every acting tool right after a T3 update note, but not lookups", async () => {
  const thread = fakeFeed(idle);
  const { queue } = fullQueue();
  const run = vi.fn(async () => ({ success: true, output: "ok" }));
  const search = vi.fn(async () => ({ actions: [] }));
  const { socket } = call({
    threadFeed: thread.feed,
    onSendMessage: vi.fn(async () => {}),
    queue,
    agentActions: { search, run },
  });
  thread.push({ ...idle, status: "completed", runId: "r", reply: "Done." });
  for (const [name, args] of [
    ["remove_queued_message", { id: "q1" }],
    ["reorder_queued_message", { id: "q1" }],
    ["promote_queued_message", { id: "q1" }],
    ["resume_queue", {}],
    ["run_t3_action", { action: "t3_thread_list", arguments: "{}" }],
  ] as const) {
    socket.receive(toolCall(name, name, args));
    expect(response(socket)).toMatchObject({ success: false });
  }
  expect(queue.remove).not.toHaveBeenCalled();
  expect(queue.promote).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  socket.receive(toolCall("find", "find_t3_actions", { query: "threads" }));
  await flush();
  expect(search).toHaveBeenCalled();
  expect(response(socket)).toMatchObject({ success: true });
});

it("flattens the new tools' arguments the same on both providers", () => {
  expect(liveToolArgument("reorder_queued_message", { id: " q1 ", before_id: "", n: 3 })).toBe(
    '{"id":"q1","before_id":""}',
  );
  expect(liveToolArgument("resume_queue", {})).toBe("");
  expect(liveToolArgument("promote_queued_message", { id: "q2" })).toBe('{"id":"q2"}');
  expect(liveToolArgument("find_t3_actions", { query: "pull requests" })).toBe(
    '{"query":"pull requests"}',
  );
  const options = { allowThreadSearch: true, onSendMessage: async () => {} };
  const setup = buildOpenAIRealtimeSetup(options, buildGeminiLiveSetupMessage(options).setup);
  const tools = setup.session.tools as Array<{
    name: string;
    parameters: { required: string[]; properties: Record<string, { type: string }> };
  }>;
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  expect(Object.keys(byName.get("reorder_queued_message")!.parameters.properties)).toEqual([
    "id",
    "before_id",
  ]);
  expect(byName.get("reorder_queued_message")!.parameters.required).toEqual(["id"]);
  expect(byName.get("resume_queue")!.parameters.required).toEqual([]);
  expect(byName.get("promote_queued_message")!.parameters.properties.id).toEqual({
    type: "string",
  });
  expect(byName.has("run_t3_action")).toBe(true);
});

it("answers a status question from the live state and sends nothing to the agent", () => {
  const send = vi.fn(async () => {});
  const thread = fakeFeed({ ...idle, status: "running", runId: "r", step: "Ran vp test" });
  const { socket } = call({ threadFeed: thread.feed, onSendMessage: send });
  socket.receive(toolCall("look", "read_thread"));
  expect(socket.json(-1).toolResponse.functionResponses[0]).toMatchObject({
    id: "look",
    response: { success: true, agentNow: { status: "running", step: "Ran vp test" } },
  });
  expect(send).not.toHaveBeenCalled();
});

it("reads the latest rows when no live state is available", () => {
  const rows = ["assistant: Next, verify the cobalt badge on staging."];
  const { socket } = call({ visibleThread: rows, readVisibleThread: () => rows });
  socket.receive(toolCall("look", "read_thread"));
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toEqual({
    success: true,
    agentNow: null,
    recent: rows,
  });
});

it("asks the server about the thread instead of searching rows on the phone", async () => {
  const rows = ["user: hello"];
  const askThread = vi.fn(async (question: string) => `heard ${question}`);
  const { socket } = call({ visibleThread: rows, readVisibleThread: () => rows, askThread });
  rows.push("assistant: The cobalt badge test failed on staging");
  socket.receive(toolCall("find", "ask_thread", { question: "מה עם cobalt badge" }));
  await vi.waitFor(() => {
    expect(socket.json(-1).toolResponse.functionResponses[0].response).toEqual({
      success: true,
      answer: "heard מה עם cobalt badge",
    });
  });
  expect(askThread).toHaveBeenCalledExactlyOnceWith("מה עם cobalt badge");
  expect(socket.json(-1).toolResponse.functionResponses[0].response.answer).not.toContain(
    "cobalt badge test",
  );
});

it("does not announce the end of a run the call stopped itself", async () => {
  const running = { ...idle, status: "running" as const, runId: "r" };
  const thread = fakeFeed(running);
  const { socket } = call({ threadFeed: thread.feed, onStopThread: async () => {} });
  socket.receive(toolCall("halt", "stop_thread"));
  await Promise.resolve();
  await Promise.resolve();
  const before = socket.sent.length;
  thread.push({ ...running, status: "interrupted" });
  expect(socket.sent).toHaveLength(before);
});

it("stops the agent only through stop_thread, and says so when stopping is unavailable", async () => {
  const stop = vi.fn(async () => {});
  const { socket, events } = call({ onStopThread: stop });
  socket.receive(toolCall("halt", "stop_thread"));
  await Promise.resolve();
  await Promise.resolve();
  expect(stop).toHaveBeenCalledOnce();
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toEqual({
    success: true,
    status: "stop_requested",
  });
  expect(events).toContainEqual({ type: "action", action: "stop", state: "done" });
  const bare = call();
  bare.socket.receive(toolCall("halt", "stop_thread"));
  expect(bare.socket.json(-1).toolResponse.functionResponses[0].response.success).toBe(false);
});

// Google cuts every socket after ten minutes, and has done so without its goAway warning.
it.each(["Google's warning", "nine minutes"])(
  "resumes a Gemini call on a fresh token after %s without repeating handled tools",
  async (cause) => {
    let time = 100_000;
    const send = vi.fn(async () => {});
    const stop = vi.fn(async () => {});
    const token = Promise.withResolvers<{ token: string }>();
    const { session, socket, onReady, onClose, events } = call({
      now: () => time,
      onSendMessage: send,
      onStopThread: stop,
      mintToken: () => token.promise,
    });
    socket.receive({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } });
    time += 9 * 60_000 - 1_000;
    session.sendAudioPcm16(quiet);
    socket.receive(toolCall("halt", "stop_thread"));
    socket.receive(toolCall("once", "send_thread_message", { text: "build it" }));
    if (cause === "nine minutes") {
      time += 1_000;
      session.sendAudioPcm16(quiet);
    } else socket.receive({ goAway: { timeLeft: "10s" } });
    // The model is mid-turn, so the rotation waits for it to finish.
    expect(events).not.toContainEqual({ type: "connection", state: "reconnecting" });
    socket.receive({ serverContent: { turnComplete: true } });
    expect(events).toContainEqual({ type: "connection", state: "reconnecting" });
    token.resolve({ token: "second" });
    await token.promise;
    const next = FakeSocket.all[1]!;
    expect(next.url).toContain("access_token=second");
    next.open();
    expect(next.json(0).setup.sessionResumption).toEqual({ handle: "h1" });
    next.receive({ setupComplete: {} });
    next.receive(toolCall("once", "send_thread_message", { text: "build it" }));
    next.receive(toolCall("again", "send_thread_message", { text: "build it" }));
    next.receive(toolCall("halt again", "stop_thread"));
    await Promise.resolve();
    await Promise.resolve();
    expect(send).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    // The resumed session asked again, so it hears the first call's answer for both ids.
    const answered = next.sent
      .map((raw) => JSON.parse(raw).toolResponse?.functionResponses[0])
      .filter(Boolean);
    expect(answered).toMatchObject([
      { id: "once", response: { success: true } },
      { id: "again", response: { success: true } },
      { id: "halt again", response: { success: true } },
    ]);
    expect(onReady).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(events).toContainEqual({ type: "connection", state: "live" });
  },
);

it("keeps a status answer it could not deliver for the session that resumes and asks again", async () => {
  const onRecord = vi.fn();
  const thread = fakeFeed({ ...idle, status: "running", runId: "r" });
  const { session, socket } = call({
    threadFeed: thread.feed,
    mintToken: async () => ({ token: "second" }),
    onRecord,
  });
  socket.receive({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } });
  socket.readyState = 2;
  socket.receive(toolCall("look", "read_thread"));
  socket.onclose?.({ code: 1011 });
  await Promise.resolve();
  await Promise.resolve();
  const next = FakeSocket.all[1]!;
  next.open();
  next.receive({ setupComplete: {} });
  next.receive(toolCall("look", "read_thread"));
  expect(next.json(-1).toolResponse.functionResponses[0]).toMatchObject({
    id: "look",
    response: { success: true, agentNow: { status: "running" } },
  });
  session.close();
  expect(onRecord.mock.calls[0]?.[0].threadSearch.attempts).toMatchObject([
    { matches: 1, error: "response_failed" },
  ]);
});

it("ends a dropped call it has no way to reconnect", () => {
  const { socket, onClose } = call();
  socket.onclose?.({ code: 1006 });
  expect(onClose).toHaveBeenCalledExactlyOnceWith("disconnected");
});

it.each(["gemini", "openai"] as const)(
  "carries a dropped %s call on in a new session, with what was said and what nobody answered",
  async (provider) => {
    const onRecord = vi.fn();
    let time = 100_000;
    const openai = provider === "openai";
    const rate = liveCaptureRate({ provider });
    const quiet = new Int16Array(rate * 0.04);
    const loud = new Int16Array(rate * 0.04).fill(9_000);
    const { session, socket, onClose, onReady } = call({
      provider,
      now: () => time,
      mintToken: async () => ({ token: "second" }),
      onRecord,
    });
    const speak = (pcm: Int16Array, frames: number) => {
      for (let i = 0; i < frames; i++) {
        time += 40;
        session.sendAudioPcm16(pcm, rate);
      }
    };
    if (openai) {
      socket.receive({ type: "input_audio_buffer.committed", item_id: "a" });
      socket.receive({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "a",
        transcript: "I am flying to France.",
      });
      socket.receive({ type: "response.output_audio_transcript.delta", delta: "Sounds great." });
    } else {
      // Google holds a session whose line just died, so the handle must go unused.
      socket.receive({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } });
      socket.receive({
        serverContent: {
          inputTranscription: { text: "I am flying to France." },
          outputTranscription: { text: "Sounds great." },
          turnComplete: true,
        },
      });
    }
    speak(quiet, 50);
    speak(loud, 10);
    socket.onclose?.({ code: 1006 });
    speak(loud, 10);
    speak(quiet, 30);
    await Promise.resolve();
    const next = FakeSocket.all[1]!;
    next.open();
    expect(next.sent[0]).toContain("do not greet the caller again");
    expect(next.sent[0]).toContain("I am flying to France.");
    next.receive(openai ? { type: "session.updated" } : { setupComplete: {} });
    const heard = next.sent.slice(1).map((sent) => JSON.parse(sent));
    const audio = heard.filter((sent) => sent.realtimeInput?.audio ?? sent.audio);
    // All 20 loud frames, the half second before them and the silence after them.
    expect(audio.length).toBeGreaterThanOrEqual(60);
    expect(audio.length).toBeLessThan(70);
    const sent = audio.map((frame) => frame.realtimeInput?.audio.data ?? frame.audio);
    expect(sent.filter((data) => data === encodePcm16Base64(loud))).toHaveLength(20);
    if (!openai) expect(heard.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } });
    expect(onReady).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    session.close();
    expect(onRecord.mock.calls[0]?.[0]).toMatchObject({
      failed: false,
      drops: [{ code: 1006 }],
      transcript: [
        { speaker: "user", text: expect.stringContaining("France") },
        { speaker: "model", text: "Sounds great." },
      ],
    });
  },
);

it("sends a message once when the line dies before T3 confirms it and the caller asks again", async () => {
  let time = 100_000;
  const receipt = Promise.withResolvers<void>();
  const send = vi.fn(() => receipt.promise);
  const { session, socket } = call({
    now: () => time,
    onSendMessage: send,
    mintToken: async () => ({ token: "second" }),
  });
  socket.receive(toolCall("work", "send_thread_message", { text: "run the tests" }));
  socket.onclose?.({ code: 1006 });
  await Promise.resolve();
  const next = FakeSocket.all[1]!;
  next.open();
  expect(next.json(0).setup.systemInstruction.parts.at(-1).text).toContain("run the tests");
  next.receive({ setupComplete: {} });
  for (let i = 0; i < 25; i++) {
    time += 40;
    session.sendAudioPcm16(loud);
  }
  next.receive(toolCall("again", "send_thread_message", { text: "run the tests" }));
  receipt.resolve();
  await receipt.promise;
  await Promise.resolve();
  expect(send).toHaveBeenCalledOnce();
  expect(next.json(-1).toolResponse.functionResponses[0]).toMatchObject({
    id: "again",
    response: { success: true },
  });
});

it("ends a call nobody speaks in, though not while the agent still works", () => {
  let time = 100_000;
  const working = { ...idle, status: "running" as const, runId: "r" };
  const thread = fakeFeed(working);
  const { session, onClose } = call({ now: () => time, threadFeed: thread.feed });
  const silence = (minutes: number) => {
    for (let i = 0; i < minutes; i++) {
      time += 60_000;
      session.sendAudioPcm16(quiet);
    }
  };
  silence(40);
  thread.push({ ...working, status: "completed", reply: "Done." });
  silence(15);
  expect(onClose).not.toHaveBeenCalled();
  silence(1);
  expect(onClose).toHaveBeenCalledExactlyOnceWith("quiet");
});

it("tells Gemini when the caller stops talking, once, after the chosen pause", () => {
  let time = 100_000;
  const { session, socket } = call({
    now: () => time,
    preferences: { ...defaultLivePreferences, patience: "balanced" },
  });
  const speak = (pcm: Int16Array, ms: number) => {
    for (let i = 0; i < ms / 40; i++) {
      time += 40;
      session.sendAudioPcm16(pcm);
    }
  };
  const ends = () => socket.sent.filter((sent) => sent.includes("audioStreamEnd")).length;
  speak(quiet, 2_000);
  speak(loud, 80);
  speak(quiet, 2_000);
  expect(ends()).toBe(0);
  speak(loud, 600);
  speak(quiet, 600);
  speak(loud, 600);
  speak(quiet, 840);
  expect(ends()).toBe(0);
  speak(quiet, 2_000);
  expect(ends()).toBe(1);
});

it("stops looking for a connection when only another key can help", async () => {
  const { socket, onClose } = call({
    mintToken: () =>
      Promise.reject(
        new LiveCallError({ provider: "gemini", reason: "rejected-key", cause: "HTTP 401" }),
      ),
  });
  socket.onclose?.({ code: 1006 });
  await Promise.resolve();
  await Promise.resolve();
  expect(onClose).toHaveBeenCalledExactlyOnceWith("rejected-key");
});

it("shows the caller's words and the reply as captions while they arrive", () => {
  const { socket, events } = call();
  socket.receive({ serverContent: { inputTranscription: { text: "what is it " } } });
  socket.receive({ serverContent: { inputTranscription: { text: "doing?" } } });
  socket.receive({ serverContent: { outputTranscription: { text: "Running tests." } } });
  expect(events.filter((e) => e.type === "caption")).toEqual([
    { type: "caption", speaker: "user", text: "what is it" },
    { type: "caption", speaker: "user", text: "what is it doing?" },
    { type: "caption", speaker: "model", text: "Running tests." },
  ]);
});

it("waits through thinking pauses unless the caller picks quick turn-taking", () => {
  const setup = (patience: "quick" | "balanced" | "patient") =>
    buildGeminiLiveSetupMessage({ preferences: { ...defaultLivePreferences, patience } }).setup;
  expect(setup("balanced")).toMatchObject({
    realtimeInputConfig: {
      automaticActivityDetection: {
        endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
        silenceDurationMs: 900,
      },
    },
  });
  expect(setup("patient")).toMatchObject({
    realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 1600 } },
  });
  expect(setup("quick")).not.toHaveProperty("realtimeInputConfig");
  const openai = (patience: "quick" | "balanced" | "patient", language = "") => {
    const options = {
      provider: "openai" as const,
      preferences: { ...defaultLivePreferences, patience, language },
    };
    return buildOpenAIRealtimeSetup(options, buildGeminiLiveSetupMessage(options).setup).session
      .audio.input.turn_detection;
  };
  expect(openai("quick")).toEqual({ type: "server_vad", interrupt_response: true });
  expect(openai("balanced")).toEqual({
    type: "semantic_vad",
    eagerness: "auto",
    interrupt_response: true,
  });
  expect(openai("patient")).toMatchObject({ type: "semantic_vad", eagerness: "low" });
  expect(openai("balanced", "he-IL")).toEqual({
    type: "server_vad",
    silence_duration_ms: 1300,
    interrupt_response: true,
  });
  expect(openai("patient", "he-IL")).toMatchObject({ type: "semantic_vad", eagerness: "low" });
});

it("keeps the call's last action through the reply and clears it when the caller speaks again", () => {
  const captions = createLiveCaptionsStore();
  captions.apply({ type: "caption", speaker: "user", text: "what is it doing?" });
  captions.apply({ type: "action", action: "read", state: "done" });
  captions.apply({ type: "caption", speaker: "model", text: "It finished." });
  expect(liveCaptionStatus(captions.get())).toEqual({ kind: "checked" });
  captions.apply({ type: "caption", speaker: "user", text: "thanks" });
  expect(liveCaptionStatus(captions.get())).toBeNull();
});

it("resolves project development assistant threads, falls back for scratch/global, and attaches source context", async () => {
  const env = EnvironmentId.make("env-1");
  const devProjectId = ProjectId.make("proj-dev");
  const scratchProjectId = ProjectId.make("proj-scratch");
  const devThreadId = ThreadId.make("thread-dev-assistant");
  const openThreadId = ThreadId.make("thread-open");

  const globalProject = {
    environmentId: EnvironmentId.make(assistantInbox.environmentId),
    id: ProjectId.make(assistantInbox.projectId),
    title: "assistant",
    archivedAt: null,
    devAssistantThreadId: null,
  };
  const globalInbox = {
    environmentId: globalProject.environmentId,
    id: ThreadId.make(assistantInbox.threadId),
    projectId: globalProject.id,
    title: "T3 Assistant",
    archivedAt: null,
  };
  const devProject = {
    environmentId: env,
    id: devProjectId,
    title: "Web App",
    workspaceRoot: "/repo/webapp",
    archivedAt: null,
    devAssistantThreadId: null as ThreadId | null,
  };
  const scratchProject = {
    environmentId: env,
    id: scratchProjectId,
    title: "No project",
    workspaceRoot: "/scratch",
    archivedAt: null,
    devAssistantThreadId: null,
  };
  const devThread = {
    environmentId: env,
    id: devThreadId,
    projectId: devProjectId,
    title: "Development Assistant · Web App",
    archivedAt: null,
  };

  expect(
    resolveProjectDevAssistant([globalInbox], [globalProject, devProject], {
      environmentId: env,
      projectId: devProjectId,
    }),
  ).toEqual({ kind: "create-project", project: devProject });

  const boundProject = { ...devProject, devAssistantThreadId: devThreadId };
  expect(
    resolveProjectDevAssistant([globalInbox, devThread], [globalProject, boundProject], {
      environmentId: env,
      projectId: devProjectId,
    }),
  ).toEqual({ kind: "project", project: boundProject, thread: devThread });

  expect(
    resolveProjectDevAssistant(
      [globalInbox],
      [globalProject, scratchProject],
      { environmentId: env, projectId: scratchProjectId },
      "/scratch",
    ),
  ).toEqual({ kind: "global", thread: globalInbox });

  const source = {
    environmentId: env,
    projectId: devProjectId,
    projectTitle: "Web App",
    threadId: openThreadId,
    threadTitle: "Fix login [v2]",
  };
  const formatted = formatProjectAssistantMessage("Add retry button", source, devThreadId);
  expect(formatted).toBe(
    `[From thread: Fix login [v2\\]](t3-thread://v2/${env}/${openThreadId})\n\nAdd retry button`,
  );
  expect(formatProjectAssistantMessage(formatted, source, devThreadId)).toBe(formatted);
  expect(formatProjectAssistantMessage("Direct", source, openThreadId)).toBe("Direct");

  const sent: string[] = [];
  requestAssistant(
    { environmentId: env, id: devThreadId },
    () => ({ screen: "thread", projects: [boundProject], threads: [] }),
    { projectTitle: "Web App", sourceThread: source },
  );
  const req = assistantRequest.get();
  expect(req).not.toBeNull();
  const taken = takeAssistantRequest(req!, env, {
    threadId: devThreadId,
    thread: devThread.title,
    onSendMessage: async (text) => {
      sent.push(text);
    },
    uiActions: { list: () => [], run: async () => "ok" },
  });
  expect(taken?.assistantProject).toEqual({ projectTitle: "Web App", sourceThread: source });
  await taken?.onSendMessage?.("Check the tests");
  expect(sent).toEqual([
    `[From thread: Fix login [v2\\]](t3-thread://v2/${env}/${openThreadId})\n\nCheck the tests`,
  ]);
  const setup = buildGeminiLiveSetupMessage({
    ...taken,
    visibleThread: ["assistant: Ready"],
  }).setup;
  const instructionText = setup.systemInstruction?.parts.map((part) => part.text).join("\n") ?? "";
  expect(instructionText).toContain('Development Assistant for project "Web App"');
  expect(instructionText).toContain("explicitly asks to send a message to the open thread");
  expect(instructionText).toContain(openThreadId);
});

it("wires thread-search assistant calls with silent search instructions, thread search, and assistant-thread handoff", async () => {
  const env = EnvironmentId.make("env-search");
  const projectA = ProjectId.make("proj-a");
  const projectB = ProjectId.make("proj-b");
  const assistantId = ThreadId.make("thread-assistant");
  const epkThreadId = ThreadId.make("thread-epk");
  const epkOtherId = ThreadId.make("thread-epk-other");
  const archivedId = ThreadId.make("thread-archived");
  const projects = [
    { environmentId: env, id: projectA, title: "t3code", archivedAt: null },
    { environmentId: env, id: projectB, title: "Boring-UI", archivedAt: null },
  ];
  const threads = [
    {
      environmentId: env,
      id: assistantId,
      projectId: projectA,
      title: "T3 Assistant",
      archivedAt: null,
      settledAt: null,
      updatedAt: "2026-12-29T12:00:00.000Z",
    },
    {
      environmentId: env,
      id: epkThreadId,
      projectId: projectA,
      title: "קיצור זמני בניית EPK",
      archivedAt: null,
      settledAt: null,
      updatedAt: "2026-12-29T11:00:00.000Z",
      group: { id: "g1", name: "EPK Speed" },
    },
    {
      environmentId: env,
      id: epkOtherId,
      projectId: projectB,
      title: "EPK deploy notes",
      archivedAt: null,
      settledAt: "2026-12-28T10:00:00.000Z",
      updatedAt: "2026-12-28T10:00:00.000Z",
    },
    {
      environmentId: env,
      id: archivedId,
      projectId: projectA,
      title: "Archived EPK",
      archivedAt: "2026-12-20T10:00:00.000Z",
      settledAt: null,
      updatedAt: "2026-12-20T10:00:00.000Z",
    },
  ];

  expect(matchLiveThread(threads, epkThreadId)).toEqual(threads[1]);
  expect(matchLiveThread(threads, "EPK")).toBe("many");
  expect(
    searchLiveThreads(threads, projects, "Boring-UI deploy", { excludeThreadId: assistantId }),
  ).toEqual([
    {
      id: epkOtherId,
      title: "EPK deploy notes",
      project: "Boring-UI",
      settled: true,
    },
  ]);

  let openedAssistant = false;
  requestAssistant(
    { environmentId: env, id: assistantId },
    () => ({ screen: "Home/threads", projects, threads }),
    undefined,
    "thread-search",
  );
  const req = assistantRequest.get();
  expect(req).not.toBeNull();
  const taken = takeAssistantRequest(req!, env, {
    threadId: assistantId,
    thread: "T3 Assistant",
    onSendMessage: async () => {},
    onOpenAssistantThread: () => {
      openedAssistant = true;
    },
    uiActions: { list: () => [], run: async () => "ok" },
  });
  expect(taken?.assistantIntent).toBe("thread-search");
  expect(taken?.uiActions?.list().map((action) => action.id)).toEqual(
    expect.arrayContaining(["read_workspace", "search_threads", "open_assistant_thread"]),
  );

  const foundJson = await taken?.uiActions?.run("search_threads", "EPK Speed");
  expect(JSON.parse(String(foundJson))).toEqual([
    {
      id: epkThreadId,
      title: "קיצור זמני בניית EPK",
      project: "t3code",
      group: "EPK Speed",
    },
  ]);

  const openedReceipt = await taken?.uiActions?.run("open_assistant_thread", undefined);
  expect(openedAssistant).toBe(true);
  expect(openedReceipt).toBe("Opened the Assistant thread.");

  const setup = buildGeminiLiveSetupMessage({
    ...taken,
    visibleThread: ["assistant: Ready"],
  }).setup;
  const instructionText = setup.systemInstruction?.parts.map((part) => part.text).join("\n") ?? "";
  expect(instructionText).toContain("holding the thread list's Search button");
  expect(instructionText).toContain("Stay completely silent until the caller speaks");
  expect(instructionText).toContain("open_assistant_thread");
  expect(instructionText).toContain('"intent":"thread-search"');
});
