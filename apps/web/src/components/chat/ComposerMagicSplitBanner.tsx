import {
  magicComposerReason,
  magicComposerSentText,
  magicRewriteNote,
} from "@t3tools/client-runtime/state/magic-composer";
import type {
  MagicComposerAssessResult,
  MagicComposerDecisionTrace,
  MagicComposerRouteSummary,
  MagicComposerRouteTask,
} from "@t3tools/contracts";
import {
  magicComposerSessionDisplay,
  type MagicComposerSessionSnapshot,
} from "@t3tools/client-runtime/state/magic-composer-session";
import { mSource, msg, plural, part, useGT } from "gt-react";
import { CircleCheckIcon, CircleHelpIcon, SplitIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { useProjects } from "../../state/entities";
import { ComposerBanner } from "./ComposerBanner";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const MAGIC_COMPOSER_ASSESS_BANNER_ID = "magic-composer-assessing";
const MAGIC_COMPOSER_ROUTE_BANNER_ID = "magic-composer-route-proposal";

function RouteTitle({
  tasks,
  auto,
  undoCountdownSeconds,
  undoAction,
}: {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly auto: boolean;
  readonly undoCountdownSeconds?: number | null | undefined;
  readonly undoAction?: "keepDraft" | "sendHere" | undefined;
}) {
  const gt = useGT();
  if (auto) {
    const keepDraft = undoAction === "keepDraft";
    return (
      <span>
        {undoCountdownSeconds === undefined || undoCountdownSeconds === null
          ? keepDraft
            ? gt`Sending soon. Undo keeps the draft in the composer.`
            : gt`Sending soon. Undo to keep it all here.`
          : keepDraft
            ? gt`Sending in ${{ seconds: undoCountdownSeconds }}s. Undo keeps the draft.`
            : gt`Sending in ${{ seconds: undoCountdownSeconds }}s`}
      </span>
    );
  }
  if (tasks.length === 0) return <span>{gt`No separate tasks to send`}</span>;
  if (tasks.length === 1 && tasks[0]?.destination._tag === "here") {
    return <span>{gt`Keep this work together?`}</span>;
  }
  if (tasks.length === 1) return <span>{gt`Send this task?`}</span>;
  return (
    <span>
      {gt`${plural(
        { count: tasks.length },
        { one: "Send this task?", other: part`Split into ${{ count: tasks.length }} tasks?` },
      )}`}
    </span>
  );
}

export function RouteTaskList({
  tasks,
}: {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
}) {
  const gt = useGT();
  const projects = useProjects();
  const projectTitle = (projectId: string) =>
    projects.find((project) => project.id === projectId)?.title ?? projectId;
  const where = (task: MagicComposerRouteTask) => {
    const destination = task.destination;
    switch (destination._tag) {
      case "here":
        return gt`Stays here`;
      case "thread":
        return gt`To "${{ title: destination.title }}"`;
      case "fork":
        return gt`Fork of this thread`;
      case "sideChat":
        return gt`Side chat of this thread`;
      case "new":
        return gt`New thread in ${{ project: projectTitle(destination.projectId) }}`;
    }
  };
  return (
    <div className="max-h-28 overflow-y-auto">
      <ul className="space-y-0.5">
        {tasks.map((task) => (
          <li key={task.id} dir="auto" className="break-words whitespace-pre-wrap">
            <span className="font-medium text-foreground">{where(task)}</span>
            <span className="text-muted-foreground"> · {task.title}</span>
            {task.workspaceStrategy ? (
              <span className="text-muted-foreground"> · {task.workspaceStrategy.type}</span>
            ) : null}
            {task.dependsOn && task.dependsOn.length > 0 ? (
              <span className="text-muted-foreground">
                {" "}
                · {gt`depends on`} {task.dependsOn.join(", ")}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RouteOptionSummary({
  summaries,
  resolve,
}: {
  readonly summaries: ReadonlyArray<MagicComposerRouteSummary>;
  readonly resolve: MessageResolver;
}) {
  const destinationCounts = new Map<string, number>();
  const modelCounts = new Map<string, { readonly label: string; count: number }>();
  for (const summary of summaries) {
    for (const destinationId of summary.destinationIds) {
      const kind =
        destinationId === "here"
          ? "here"
          : destinationId === "fork"
            ? "fork"
            : destinationId === "sideChat"
              ? "sideChat"
              : destinationId.startsWith("new:")
                ? "new"
                : destinationId.startsWith("thread:")
                  ? "thread"
                  : "other";
      destinationCounts.set(kind, (destinationCounts.get(kind) ?? 0) + 1);
    }
    for (const selection of summary.modelOptions) {
      const options = selection.options ?? [];
      const key = `${selection.instanceId}:${selection.model}:${JSON.stringify(options)}`;
      const optionText = options.map((option) => `${option.id}: ${option.value}`).join(", ");
      const label = `${selection.instanceId} / ${selection.model}${optionText ? ` (${optionText})` : ""}`;
      const existing = modelCounts.get(key);
      modelCounts.set(key, { label, count: (existing?.count ?? 0) + 1 });
    }
  }
  const destinationLabel = (kind: string) =>
    resolve(
      msg(
        kind === "here"
          ? "current thread"
          : kind === "thread"
            ? "existing threads"
            : kind === "new"
              ? "new threads"
              : kind === "fork"
                ? "forks"
                : kind === "sideChat"
                  ? "side chats"
                  : "other destinations",
      ),
    );
  return (
    <div className="space-y-0.5 text-muted-foreground">
      <p>
        {resolve(msg("Destination options"))}:{" "}
        {summaries.reduce((count, item) => count + item.destinationIds.length, 0)}{" "}
        {resolve(msg("across"))} {summaries.length} {resolve(msg("tasks"))} (
        {[...destinationCounts]
          .map(([kind, count]) => `${destinationLabel(kind)}: ${count}`)
          .join(", ")}
        )
      </p>
      {modelCounts.size > 0 ? (
        <p>
          {resolve(msg("Model options"))}:{" "}
          {[...modelCounts.values()].map(({ label, count }) => `${label} ×${count}`).join("; ")}
        </p>
      ) : null}
    </div>
  );
}

function TaskDestinationLabel({
  task,
  resolve,
}: {
  readonly task: MagicComposerRouteTask;
  readonly resolve: MessageResolver;
}) {
  const projects = useProjects();
  const projectTitle = (projectId: string) =>
    projects.find((project) => project.id === projectId)?.title ?? resolve(msg("another project"));
  switch (task.destination._tag) {
    case "here":
      return resolve(msg("This thread"));
    case "thread":
      return task.destination.title;
    case "fork":
      return (
        <>
          {resolve(msg("Fork in"))} {projectTitle(task.destination.projectId)}
        </>
      );
    case "sideChat":
      return (
        <>
          {resolve(msg("Side chat in"))} {projectTitle(task.destination.projectId)}
        </>
      );
    case "new":
      return (
        <>
          {resolve(msg("New thread in"))} {projectTitle(task.destination.projectId)}
        </>
      );
  }
}

function decisionRows(decisions: ReadonlyArray<MagicComposerDecisionTrace>) {
  const seen = new Map<string, number>();
  const rows: Array<{ readonly decision: MagicComposerDecisionTrace; readonly key: string }> = [];
  for (const decision of decisions) {
    const base = [
      decision.stage,
      decision.participant ?? "",
      decision.model ?? decision.engine ?? "",
      decision.latencyMs,
      decision.questionCount,
      decision.optionCount,
    ].join(":");
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    rows.push({ decision, key: `${base}#${count}` });
  }
  return rows;
}

function DecisionTraceDetails({
  decisions,
  resolve,
}: {
  readonly decisions: ReadonlyArray<MagicComposerDecisionTrace> | undefined;
  readonly resolve: MessageResolver;
}) {
  if (!decisions || decisions.length === 0) {
    return <p>{resolve(msg("No stage details available"))}</p>;
  }
  return (
    <ul className="space-y-1">
      {decisionRows(decisions).map(({ decision, key }) => (
        <li key={key} className="space-y-0.5">
          <p>
            {decision.stage}
            {decision.participant ? ` (${decision.participant})` : ""}
            {` · ${decision.model ?? decision.engine ?? "engine"}`}
            {` · ${decision.latencyMs} ${resolve(msg("ms"))}`}
            {` · ${decision.questionCount} ${resolve(msg("questions"))}`}
            {` · ${decision.optionCount} ${resolve(msg("options"))}`}
          </p>
          {decision.choices?.map((choice) => (
            <p key={`${choice.question}:${choice.selected}`} className="text-muted-foreground">
              {choice.question}: {choice.selected} [{choice.options.join(", ")}]
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

function deliveryStatusLabel(status: string, resolve: MessageResolver) {
  switch (status) {
    case "accepted":
      return resolve(msg("Accepted"));
    case "handed-off":
      return resolve(msg("Handed off"));
    case "sending":
      return resolve(msg("Sending"));
    case "retry":
      return resolve(msg("Retry needed"));
    case "not-sent":
      return resolve(msg("Not sent"));
    case "uncertain":
      return resolve(msg("Unknown"));
    case "refused":
      return resolve(msg("Refused"));
    default:
      return resolve(msg("Unavailable"));
  }
}

export function magicComposerAssessingBannerItem(
  onSendHere: () => void,
  onCancel: () => void,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  return {
    id: MAGIC_COMPOSER_ASSESS_BANNER_ID,
    variant: "info",
    icon: <SplitIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />,
    title: resolve(msg("Checking where this belongs…")),
    actions: (
      <div className="flex items-center gap-1">
        <Button
          size="xs"
          variant="default"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onSendHere}
        >
          {resolve(msg("Send here"))}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onCancel}
        >
          {resolve(msg("Cancel"))}
        </Button>
      </div>
    ),
  };
}

export function magicComposerRouteBannerItem(
  input: {
    readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
    readonly auto: boolean;
    readonly busy: boolean;
    readonly mixed: boolean;
    readonly prepared: boolean;
    readonly undoCountdownSeconds?: number | null | undefined;
    readonly remainingText: ReadonlyArray<string>;
    readonly assessment?: MagicComposerAssessResult | undefined;
    readonly detailsOpen?: boolean;
    readonly allowSendHere?: boolean | undefined;
    readonly undoAction?: "keepDraft" | "sendHere" | undefined;
    readonly onDetails?: () => void;
    readonly onRoute: () => void;
    readonly onSendIndependent: () => void;
    readonly onSendHere: () => void;
    readonly onUndo?: () => void;
    readonly onCancel: () => void;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const preventBlur = (event: { preventDefault: () => void }) => event.preventDefault();
  const rewrite = magicRewriteNote(input.assessment, resolve);
  return {
    id: MAGIC_COMPOSER_ROUTE_BANNER_ID,
    variant: "info",
    icon: <SplitIcon className="size-3.5 text-primary" aria-hidden="true" />,
    title: (
      <span className="flex flex-wrap items-center gap-x-1.5">
        <RouteTitle
          tasks={input.tasks}
          auto={input.auto}
          undoCountdownSeconds={input.undoCountdownSeconds}
          undoAction={input.undoAction}
        />
      </span>
    ),
    actions: (
      <div className="flex items-center gap-1">
        {!input.auto && input.prepared && input.tasks.length > 0 ? (
          <Button
            size="xs"
            variant="default"
            disabled={input.busy}
            onPointerDown={preventBlur}
            onClick={input.onRoute}
          >
            {resolve(
              msg(
                input.tasks.length === 1 && input.tasks[0]?.destination._tag === "here"
                  ? "Confirm send"
                  : input.mixed
                    ? "Send whole plan"
                    : "Send tasks",
              ),
            )}
          </Button>
        ) : null}
        {input.onDetails ? (
          <Button size="xs" variant="ghost" onPointerDown={preventBlur} onClick={input.onDetails}>
            {resolve(msg(input.detailsOpen ? "Hide details" : "Details"))}
          </Button>
        ) : null}
        {!input.auto && input.prepared && input.mixed ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={input.busy}
            onPointerDown={preventBlur}
            onClick={input.onSendIndependent}
          >
            {resolve(msg("Send independent tasks"))}
          </Button>
        ) : null}
        {input.auto ? (
          <Button
            size="xs"
            variant="default"
            disabled={input.busy}
            onPointerDown={preventBlur}
            onClick={input.onUndo ?? input.onSendHere}
          >
            {resolve(msg("Undo"))}
          </Button>
        ) : input.allowSendHere !== false ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={input.busy}
            onPointerDown={preventBlur}
            onClick={input.onSendHere}
          >
            {resolve(msg("Send here"))}
          </Button>
        ) : null}
        {input.auto ? null : (
          <Button
            size="xs"
            variant="ghost"
            disabled={input.busy}
            onPointerDown={preventBlur}
            onClick={input.onCancel}
          >
            {resolve(msg("Cancel"))}
          </Button>
        )}
      </div>
    ),
    ...(input.tasks.length > 0 || input.remainingText.length > 0 || rewrite
      ? {
          children: (
            <div className="space-y-1 text-xs">
              {input.tasks.length > 0 ? <RouteTaskList tasks={input.tasks} /> : null}
              {rewrite ? <p className="text-muted-foreground">{rewrite.label}</p> : null}
              {rewrite?.text ? (
                <p
                  dir="auto"
                  className="max-h-32 overflow-y-auto break-words whitespace-pre-wrap text-foreground"
                >
                  {rewrite.text}
                </p>
              ) : null}
              {input.remainingText.length > 0 ? (
                <p className="text-muted-foreground">
                  {resolve(msg("The dependent work stays in your draft."))}
                </p>
              ) : null}
            </div>
          ),
        }
      : {}),
  };
}

export function magicComposerStatusBannerItem(
  snapshot: MagicComposerSessionSnapshot,
  enabled: boolean,
  newDraft: boolean,
  detailsOpen: boolean,
  onToggleDetails: () => void,
  onCheckStatus: () => void,
  resolve: MessageResolver = mSource,
  showDetailsButton = true,
  undoCountdownSeconds?: number | null,
  hasAttachments = false,
  recovery?: {
    readonly onRetryAssessment: () => void;
    readonly onSendHere: () => void;
    readonly onCancel: () => void;
    readonly onRetrySendHere: () => void;
    readonly onRetryNotSent: () => void;
    readonly showActions?: boolean;
  },
  quickConfig?: ReactNode,
): ComposerBannerStackItem {
  const display = magicComposerSessionDisplay(snapshot);
  const detachedDelivery = snapshot.detachedDelivery;
  const review =
    snapshot.delivery?.review ??
    (snapshot.outcome?._tag === "review" ? snapshot.outcome : undefined) ??
    detachedDelivery?.review;
  const receipts = snapshot.delivery?.receipts ?? detachedDelivery?.receipts;
  const assessment =
    review?.assessment ??
    (snapshot.outcome?._tag === "send-here" ? snapshot.outcome.assessment : undefined) ??
    (snapshot.outcome?._tag === "retry" ? snapshot.outcome.assessment : undefined);
  const receiptByTaskId = new Map(receipts?.map((receipt) => [receipt.taskId, receipt]) ?? []);
  const shownTaskIds = new Set(review?.rawTasks?.map((task) => task.id) ?? []);
  const unshownReceiptStatuses = [
    ...new Set(
      receipts
        ?.filter((receipt) => !shownTaskIds.has(receipt.taskId))
        .map((receipt) => receipt.status) ?? [],
    ),
  ];
  const Icon =
    snapshot.status === "accepted" || snapshot.status === "handed-off"
      ? CircleCheckIcon
      : snapshot.status === "unknown" || snapshot.status === "not-sent"
        ? CircleHelpIcon
        : SplitIcon;
  const preview = snapshot.status === "idle" ? display.preview : undefined;
  const previewResult = preview?.status === "ready" ? preview.result : undefined;
  const previewTasks = previewResult?.tasks;
  const previewTaskCount = previewTasks?.length ?? 0;
  const title =
    snapshot.status === "idle"
      ? preview
        ? preview.status === "checking"
          ? resolve(msg("Magic Composer · Checking draft…"))
          : preview.status === "error"
            ? resolve(msg("Magic Composer · Preview unavailable"))
            : previewResult
              ? previewResult.disposition === "hold"
                ? resolve(msg("Magic Composer · Preview: Hold"))
                : previewTasks?.some((task) => task.destination._tag !== "here")
                  ? resolve(
                      msg`${plural(
                        { count: previewTaskCount },
                        {
                          one: "Magic Composer · Preview: 1 task",
                          other: part`Magic Composer · Preview: ${{ count: previewTaskCount }} tasks`,
                        },
                      )}`,
                    )
                  : previewTaskCount > 0
                    ? resolve(msg("Magic Composer · Preview: Stays here"))
                    : resolve(msg("Magic Composer · Preview ready"))
              : resolve(msg("Magic Composer · Preview ready"))
        : resolve(
            msg(
              enabled
                ? newDraft
                  ? "Magic Composer is on · checks on pause and send"
                  : "Magic Composer is on · checks before send"
                : "Magic Composer is off · tap the wand for this draft",
            ),
          )
      : resolve(display.label);
  const events = snapshot.events.map((event) => (
    <li
      key={`${event.stage}-${event.receivedAt}-${event.completedAt ?? ""}-${event.operation ?? ""}-${event.state}`}
    >
      {new Date(event.receivedAt).toLocaleTimeString()} ·{" "}
      {resolve(
        msg(
          event.stage === "assessment"
            ? "Assessment"
            : event.stage === "delivery"
              ? "Delivery"
              : "Send here",
        ),
      )}
      {event.elapsedMs !== undefined ? (
        <>
          {" "}
          ({event.elapsedMs} {resolve(msg("ms"))})
        </>
      ) : (
        ""
      )}
      {event.state === "failed" ? ` · ${resolve(msg("Needs attention"))}` : ""}
    </li>
  ));
  return {
    id: "magic-composer-session-status",
    variant: snapshot.status === "unknown" || snapshot.status === "not-sent" ? "warning" : "info",
    icon: <Icon className="size-3.5 text-primary" aria-hidden="true" />,
    title,
    ...(display.reason && snapshot.status !== "idle"
      ? {
          description: (
            <span className="break-words">{magicComposerReason(display.reason, resolve)}</span>
          ),
        }
      : {}),
    children: detailsOpen ? (
      <ComposerBanner.Scroll className="max-h-[min(22rem,42dvh)]">
        <div className="space-y-2 text-xs">
          {quickConfig}
          <ul className="space-y-0.5">{events}</ul>
          {assessment ? (
            <div className="space-y-1">
              {detachedDelivery ? <p>{resolve(msg("Previous action"))}</p> : null}
              {assessment.disposition || display.disposition ? (
                <p>
                  {resolve(msg("Disposition"))}: {assessment.disposition ?? display.disposition}
                </p>
              ) : null}
              {assessment.rulesRevision || display.rulesRevision ? (
                <p>
                  {resolve(msg("Rules"))}:{" "}
                  {(assessment.rulesRevision ?? display.rulesRevision)?.slice(0, 8)}
                </p>
              ) : null}
              <p>{resolve(msg("Decision stages"))}</p>
              <DecisionTraceDetails
                decisions={assessment.decisions ?? display.decisions}
                resolve={resolve}
              />
              <ul className="space-y-1">
                {review?.rawTasks?.map((task) => (
                  <li
                    key={task.id}
                    className="grid min-w-0 gap-0.5 break-words whitespace-pre-wrap"
                  >
                    <span className="font-medium text-foreground" dir="auto">
                      <TaskDestinationLabel task={task} resolve={resolve} />
                      {task.relation === "independent" ? ` · ${resolve(msg("Parallel"))}` : ""}
                      {task.workspaceStrategy ? ` · ${task.workspaceStrategy.type}` : ""}
                      {task.dependsOn && task.dependsOn.length > 0
                        ? ` · ${resolve(msg("depends on"))} ${task.dependsOn.join(", ")}`
                        : ""}
                      {receiptByTaskId.get(task.id)?.status
                        ? ` · ${deliveryStatusLabel(receiptByTaskId.get(task.id)!.status, resolve)}`
                        : ""}
                    </span>
                    <span dir="auto">{task.text ?? task.title}</span>
                    {task.modelSelection ? (
                      <span className="text-muted-foreground">
                        {task.modelSelection.instanceId} / {task.modelSelection.model}
                        {task.modelSelection.options?.length
                          ? ` · ${task.modelSelection.options.map((option) => `${option.id}: ${option.value}`).join(", ")}`
                          : ""}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              {assessment.routeSummary?.length ? (
                <RouteOptionSummary summaries={assessment.routeSummary} resolve={resolve} />
              ) : null}
              {review && !review.assessment?.prepared ? (
                <div className="space-y-1">
                  <p>
                    {resolve(msg("This result is not ready to send."))}
                    {review.assessment?.reason
                      ? ` ${magicComposerReason(review.assessment.reason, resolve)}`
                      : ""}
                  </p>
                  <p className="max-h-32 overflow-auto break-words whitespace-pre-wrap">
                    {magicComposerSentText(review)}
                  </p>
                </div>
              ) : null}
              {!review && display.detachedSendReceipt ? (
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {resolve(msg("Previous direct send"))} · {resolve(msg("This thread"))} ·{" "}
                    {deliveryStatusLabel(display.detachedSendReceipt.status, resolve)}
                  </p>
                  <p>
                    {new Date(display.detachedSendReceipt.receivedAt).toLocaleTimeString()}
                    {display.elapsedMs !== undefined ? (
                      <>
                        {" "}
                        ({display.elapsedMs} {resolve(msg("ms"))})
                      </>
                    ) : (
                      ""
                    )}
                  </p>
                  {display.disposition ? (
                    <p>
                      {resolve(msg("Disposition"))}: {display.disposition}
                    </p>
                  ) : null}
                  {display.rulesRevision ? (
                    <p>
                      {resolve(msg("Rules"))}: {display.rulesRevision.slice(0, 8)}
                    </p>
                  ) : null}
                  {display.decisions.length ? (
                    <DecisionTraceDetails decisions={display.decisions} resolve={resolve} />
                  ) : null}
                  {display.reason ? (
                    <p>
                      {resolve(msg("Reason"))}: {magicComposerReason(display.reason, resolve)}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {snapshot.status === "idle" && preview ? (
            preview.status === "checking" ? (
              <p>{resolve(msg("Checking how Magic Composer would handle this draft…"))}</p>
            ) : preview.status === "error" ? (
              <div className="space-y-1">
                <p>{resolve(msg("Live preview unavailable."))}</p>
                {preview.error ? (
                  <p className="break-words text-muted-foreground">{preview.error}</p>
                ) : null}
              </div>
            ) : previewResult ? (
              <div className="space-y-1">
                <p className="font-medium text-foreground">
                  {resolve(msg("Live preview: nothing has been sent yet"))}
                </p>
                {previewResult.disposition ? (
                  <p>
                    {resolve(msg("Disposition"))}: {previewResult.disposition}
                  </p>
                ) : null}
                {previewResult.reason ? (
                  <p>
                    {resolve(msg("Reason"))}: {magicComposerReason(previewResult.reason, resolve)}
                  </p>
                ) : null}
                {previewResult.confidence !== undefined ? (
                  <p>
                    {resolve(msg("Confidence"))}: {Math.round(previewResult.confidence * 100)}%
                  </p>
                ) : null}
                <p className="text-muted-foreground tabular-nums">
                  {Math.round(previewResult.latencyMs)} {resolve(msg("ms"))}
                  {previewResult.rulesRevision
                    ? ` · ${previewResult.rulesRevision.slice(0, 8)}`
                    : ""}
                </p>
                {previewResult.decisions && previewResult.decisions.length > 0 ? (
                  <>
                    <p>{resolve(msg("Decision stages"))}</p>
                    <DecisionTraceDetails decisions={previewResult.decisions} resolve={resolve} />
                  </>
                ) : null}
                {previewResult.tasks && previewResult.tasks.length > 0 ? (
                  <RouteTaskList tasks={previewResult.tasks} />
                ) : null}
              </div>
            ) : null
          ) : null}
          {snapshot.status === "idle" && !assessment && !preview ? (
            <ul className="space-y-0.5">
              <li>
                {resolve(
                  msg(
                    enabled
                      ? "Start typing to preview how Magic Composer would route this draft."
                      : "Magic Composer is off for this draft. Tap the wand to use it once.",
                  ),
                )}
              </li>
              {hasAttachments ? (
                <li>
                  {resolve(msg("Attachments stay here; Magic Composer only checks the text."))}
                </li>
              ) : null}
            </ul>
          ) : null}
          {unshownReceiptStatuses.length > 0 ? (
            <p>
              {resolve(msg("Other delivery statuses"))}:{" "}
              {unshownReceiptStatuses
                .map((status) => deliveryStatusLabel(status, resolve))
                .join(" · ")}
            </p>
          ) : null}
          {receipts?.some((receipt) => receipt.status === "accepted") ? (
            <p>
              {resolve(
                msg("Accepted means the message was handed off; the run may still be in progress."),
              )}
            </p>
          ) : null}
          {display.remainingText.length > 0 ? (
            <p>
              {resolve(msg("Held in draft"))}: {display.remainingText.join(" · ")}
            </p>
          ) : null}
          {display.detachedRemainingText.length > 0 ? (
            <p className="break-words whitespace-pre-wrap">
              {resolve(msg("Held from the previous action"))}:{" "}
              {display.detachedRemainingText.join("")}
            </p>
          ) : null}
        </div>
      </ComposerBanner.Scroll>
    ) : undefined,
    actions: (
      <div className="flex items-center gap-1">
        {recovery?.showActions !== false && display.actions.retryAssessment ? (
          <Button size="xs" variant="default" onClick={recovery?.onRetryAssessment}>
            {resolve(msg("Retry check"))}
          </Button>
        ) : null}
        {recovery?.showActions !== false && display.actions.sendHere ? (
          <Button size="xs" variant="default" onClick={recovery?.onSendHere}>
            {resolve(msg("Send here"))}
          </Button>
        ) : null}
        {recovery?.showActions !== false && display.actions.cancel ? (
          <Button size="xs" variant="ghost" onClick={recovery?.onCancel}>
            {resolve(msg("Cancel"))}
          </Button>
        ) : null}
        {recovery?.showActions !== false && display.actions.retrySendHere ? (
          <Button size="xs" variant="default" onClick={recovery?.onRetrySendHere}>
            {resolve(msg("Retry send"))}
          </Button>
        ) : null}
        {recovery?.showActions !== false && display.actions.retryNotSent ? (
          <Button size="xs" variant="default" onClick={recovery?.onRetryNotSent}>
            {resolve(msg("Retry unsent"))}
          </Button>
        ) : null}
        {recovery?.showActions !== false && display.actions.refreshStatus ? (
          <Button size="xs" variant="ghost" onClick={onCheckStatus}>
            {resolve(msg("Check status"))}
          </Button>
        ) : null}
        {showDetailsButton ? (
          <Button size="xs" variant="ghost" onClick={onToggleDetails} aria-expanded={detailsOpen}>
            {resolve(msg(detailsOpen ? "Hide details" : "Details"))}
          </Button>
        ) : null}
      </div>
    ),
  };
}
