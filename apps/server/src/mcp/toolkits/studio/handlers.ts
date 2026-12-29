// oxlint-disable effecttsgo/node-builtin-import -- Pure synchronous hashing needs no service.
import * as NodeCrypto from "node:crypto";

import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as LifecycleHooks from "../../../lifecycleHooks/LifecycleHooks.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import type * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as AgentStudio from "../../../studio/AgentStudio.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import type * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import type { Caller } from "../../threadAccess.ts";
import { needsOwner } from "./policy.ts";
import { type StudioInput, StudioToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const refused = (error: AgentStudio.AgentStudioError) => invalid(error.message);

const editOf = Effect.fn("StudioToolkit.edit")(function* (input: StudioInput) {
  const { feature, canvas, steps } = input;
  if (feature === undefined || steps === undefined)
    return yield* invalid("An edit needs `feature` and `steps`.");
  const studio = yield* AgentStudio.AgentStudio;
  return yield* studio.edit({ feature, canvas, steps }).pipe(Effect.mapError(refused));
});
const answerOf = (
  { feature, canvas, title, changed, problems, warnings, notes }: AgentStudio.AgentStudioEdit,
  saved: boolean,
  why?: string,
) => ({
  saved,
  ...(why === undefined ? {} : { why }),
  feature,
  ...(canvas ? { canvas } : {}),
  title,
  changed,
  problems,
  warnings,
  ...(notes.length ? { notes } : {}),
});

const look = Effect.fn("StudioToolkit.look")(function* (input: StudioInput) {
  const { action, feature, canvas, cards } = input;
  const studio = yield* AgentStudio.AgentStudio;
  if (action === "list") return yield* studio.list(feature).pipe(Effect.mapError(refused));
  if (action === "edit") return answerOf(yield* editOf(input), false, "This is a preview.");
  if (feature === undefined) return yield* invalid("To read a canvas, name its `feature`.");
  return yield* studio.read({ feature, canvas, cards }).pipe(Effect.mapError(refused));
}, Effect.scoped);

/** Work that no person started may look at a canvas and never change it. */
const assertPersonStarted = Effect.fn("StudioToolkit.assertPersonStarted")(function* ({
  scope,
  caller,
}: Caller) {
  const subagent =
    scope.thread?.subagent === true || caller?.lineage.relationshipToParent === "subagent";
  const hooks = yield* LifecycleHooks.LifecycleHooks;
  // An unanswered origin check refuses the save rather than allowing it.
  const origin =
    scope.thread === undefined
      ? undefined
      : yield* hooks
          .originOf(scope.thread.threadId)
          .pipe(
            Effect.mapError(
              ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
            ),
          );
  if (subagent || origin?.guarded === true || origin?.scheduled === true)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "Subagents, and threads that a hook, a workflow or a schedule started, can read and preview canvases, and cannot save them. Tell the owner what you suggest.",
    });
});

const question = ({ title, changed }: AgentStudio.AgentStudioEdit) =>
  [`סוכן מבקש לשמור שינוי בסטודיו. ${title}`, ...changed.map((line) => `• ${line}`)].join("\n");
/** The same steps on the same saved values. Ids of new cards are different in every call. */
const askedFor = (
  { feature, canvas, steps }: StudioInput,
  { changes }: AgentStudio.AgentStudioEdit,
) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([feature, canvas, steps, changes.map(({ base }) => base)]))
    .digest("hex");
const UNSAVED = {
  asked: "The owner is being asked.",
  declined: "The owner said no.",
  unconfirmed: "The owner has not approved it in T3 Code.",
  unavailable:
    "Only the owner can decide this one, and this client cannot ask. Tell the owner what to change in the Studio.",
};

const save = Effect.fn("StudioToolkit.save")(function* (
  input: StudioInput,
  check: Effect.Effect<
    Caller,
    OrchestratorMcpFailure,
    McpInvocationContext.McpInvocationContext | ThreadManagementService.ThreadManagementService
  >,
) {
  const maySave = Effect.tap(check, assertPersonStarted);
  const { scope } = yield* maySave;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const edit = yield* editOf(input);
  if (edit.problems.length)
    return answerOf(edit, false, "The canvas has problems, and they block saving.");
  if (!edit.changes.length)
    return answerOf(edit, false, "Nothing is different from what is saved.");
  if (!edit.allowed) return answerOf(edit, false, "This canvas cannot be saved from here.");
  if (needsOwner(edit.changes)) {
    const approval = yield* McpClientInput.askApproval({
      key: "studio-edit",
      state: askedFor(input, edit),
      message: question(edit),
    });
    if (approval !== "accepted") return answerOf(edit, false, UNSAVED[approval]);
  }
  // The turn may have ended, or the modes of the thread changed, while this waited.
  const saving = Effect.andThen(maySave, edit.save);
  const { saved, notes } = yield* (
    scope.thread === undefined ? saving : executor.withLock(scope.thread.threadId, saving)
  ).pipe(Effect.catchTags({ AgentStudioError: refused }));
  return saved
    ? answerOf({ ...edit, notes: [...edit.notes, ...notes] }, true)
    : answerOf(edit, false, notes.join(" "));
}, Effect.scoped);

export const layer = McpToolAccess.toLayer(StudioToolkit, {
  t3_studio: McpToolAccess.either(
    ({ action, save }: StudioInput) => action !== "edit" || save !== true,
    McpToolAccess.reads(look),
    McpToolAccess.writesEnvironment(save),
  ),
});
