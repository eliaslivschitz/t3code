import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  THREAD_PAGE_ACK_TOOL_NAME,
  THREAD_PAGE_READ_TOOL_NAME,
  THREAD_PAGE_TOOL_NAME,
} from "@t3tools/shared/threadPage";
import * as Effect from "effect/Effect";

import {
  extractThreadPageOutline,
  extractThreadPageSection,
  threadPageGuide,
  threadPageTemplates,
  threadPageSnippets,
} from "../../../htmlRender/threadPageAuthoring.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadPageInteractions from "../../../htmlRender/ThreadPageInteractions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertTargetWithinLimits, loadCaller, unavailable } from "../../threadAccess.ts";
import {
  HtmlPreviewToolkit,
  HtmlRenderToolkit,
  ThreadPageToolkit,
  type HtmlToolkit,
} from "./tools.ts";

const INVALID_PAGE_ERRORS = new Set([
  "HtmlRenderFileError",
  "HtmlRenderFileNotFoundError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderViewportHeightError",
  "ThreadPageEditError",
  "ThreadPageSurfaceError",
  "ThreadPageValidationError",
  "ThreadPageRevisionConflictError",
]);

const toFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "HtmlRenderLocalImagesDeniedError"
        ? "capability_denied"
        : INVALID_PAGE_ERRORS.has(error._tag)
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

// The server reads the file, and each local image the page names, for the caller, so only a thread
// that reads files without asking may pass a path or name a local image; a supervised thread
// passes the HTML and image data its provider already let it read.
const pageSource = Effect.fn("HtmlToolkit.pageSource")(function* (input: {
  readonly html?: string | undefined;
  readonly path?: string | undefined;
}) {
  const { limits } = yield* loadCaller();
  const localImages = limits.runtimeMode === "full-access";
  // Some models fill the unused html with a space and repeat the call when it is refused.
  const html = input.path !== undefined && input.html?.trim() === "" ? undefined : input.html;
  if (html !== undefined && input.path === undefined) {
    return { html, localImages };
  }
  if (input.path === undefined || html !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  if (!localImages) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Pass html instead of path: only full-access threads may pass a path.",
    });
  }
  return { path: input.path, localImages };
});

const threadPageTarget = Effect.fn("HtmlToolkit.threadPageTarget")(function* (
  threadId: ThreadId | undefined,
  toolName: string,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const own = threadId === undefined || threadId === scope.thread?.threadId;
  if (own) yield* McpInvocationContext.requireThreadScope(scope, toolName);
  const context = yield* loadCaller();
  const lineage = context.caller?.lineage;
  const overview = lineage?.sideChat && lineage.overviewSideChat;
  if (!overview && own && scope.thread) return scope.thread.threadId;
  const destination = overview ? lineage.parentThreadId : threadId;
  if (
    !destination ||
    !scope.capabilities.has("orchestration") ||
    (overview && !own && threadId !== destination)
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "The requested thread page is outside this caller's scope.",
    });
  }
  const target = yield* context.threads
    .getThreadShell(destination)
    .pipe(Effect.mapError(unavailable));
  if (target === null || target.deletedAt !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The thread was not found.",
    });
  }
  // Only the caller's own thread family: a subagent writes its parent's page, not a stranger's.
  if (
    context.caller === undefined ||
    target.lineage.rootThreadId !== context.caller.lineage.rootThreadId
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "You can only reach the page of a thread in your own thread family.",
    });
  }
  yield* assertTargetWithinLimits(context.limits, target);
  return target.id;
});

const handlers = {
  // Local-file access limits this host browser to T3-launched agents.
  html_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const { png, ...preview } = yield* htmlRender
        .preview({
          ...source,
          threadId: scope.thread?.threadId,
          width: input.width,
          appearance: input.appearance,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
  html_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "html_render");
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const reference = yield* htmlRender
        .publish({ ...source, threadId: thread.threadId, title: input.title, height: input.height })
        .pipe(Effect.mapError(toFailure));
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
  thread_page_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* threadPageTarget(input.threadId, THREAD_PAGE_TOOL_NAME);
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source =
        input.edits !== undefined && input.html === undefined && input.path === undefined
          ? {
              edits: input.edits,
              localImages: (yield* loadCaller()).limits.runtimeMode === "full-access",
            }
          : input.edits !== undefined
            ? yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Pass exactly one of html, path or edits.",
              })
            : yield* pageSource(input);
      const { attachmentId, revision, changed, diagnostics } = yield* htmlRender
        .publishThreadPage({
          ...source,
          threadId,
          validateV2: true,
          baseRevision: input.baseRevision,
        })
        .pipe(Effect.mapError(toFailure));
      const asked = yield* (yield* ThreadPageInteractions.ThreadPageInteractions).askInChat(
        threadId,
      );
      return {
        attachmentId,
        revision,
        changed,
        ...(diagnostics === undefined ? {} : { diagnostics }),
        message: [
          changed
            ? "The thread page is updated. Give the conclusion in chat; point to the page for the detail instead of repeating it."
            : "No changes detected; the thread page was left untouched.",
          asked.length === 0
            ? undefined
            : `The chat now asks the reader too: ${asked.join(", ")}. The answer arrives as a message, so don't ask again. Settle it with ${THREAD_PAGE_ACK_TOOL_NAME}, and end your turn once nothing else can go on.`,
        ]
          .filter((part) => part !== undefined)
          .join(" "),
      };
    }),
  ),
  thread_page_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* threadPageTarget(input.threadId, THREAD_PAGE_READ_TOOL_NAME);
      const htmlRender = yield* HtmlRender.HtmlRender;
      const html = yield* htmlRender.readThreadPage(threadId).pipe(Effect.mapError(toFailure));
      const authoring = {
        ...(input.template || input.components ? { guide: threadPageGuide(input.components) } : {}),
        ...(input.template ? { template: threadPageTemplates[input.template] } : {}),
        ...(input.components ? { components: threadPageSnippets(input.components) } : {}),
      };
      if (html === undefined) {
        const starterTemplate = input.template ?? "status";
        return {
          message:
            "This thread has no page source yet. Write the page with html using the v2 starter.",
          guide: threadPageGuide(input.components),
          template: threadPageTemplates[starterTemplate],
          ...(input.components ? { components: threadPageSnippets(input.components) } : {}),
        };
      }
      const revision = HtmlRender.threadPageRevision(html);
      const bytes = Buffer.byteLength(html);
      const reactions = yield* (yield* ThreadPageInteractions.ThreadPageInteractions)
        .state(threadId)
        .pipe(Effect.mapError(toFailure));
      const reactionField = reactions.items.length === 0 ? {} : { reactions };
      if (input.section !== undefined) {
        const sectionHtml = extractThreadPageSection(html, input.section);
        if (sectionHtml === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Section "${input.section}" was not found. Use view:"outline" to list available data-t3-section IDs.`,
          });
        }
        return {
          html: sectionHtml,
          revision,
          bytes: Buffer.byteLength(sectionHtml),
          ...reactionField,
          ...authoring,
        };
      }
      if (input.view === "outline") {
        return {
          revision,
          bytes,
          sections: extractThreadPageOutline(html),
          ...reactionField,
          ...authoring,
        };
      }
      return { html, revision, bytes, ...reactionField, ...authoring };
    }),
  ),
  thread_page_ack: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        scope,
        THREAD_PAGE_ACK_TOOL_NAME,
      );
      const { updated, unknown, stale } = yield* (
        (yield* ThreadPageInteractions.ThreadPageInteractions)
          // Some models fill the unused batchId with "" for an answer from the chat.
          .ack(thread.threadId, input.items, input.batchId || undefined)
          .pipe(Effect.mapError(toFailure))
      );
      return {
        updated,
        unknown,
        stale,
        message: [
          updated.length === 0 ? undefined : "The page shows it on each updated item.",
          unknown.length === 0
            ? undefined
            : `Not on the page and never reacted to, so nothing was shown: ${unknown.join(", ")}. Use the ids from the message or from data-t3-item in the page source.`,
          stale.length === 0
            ? undefined
            : `The reader has answered these again since, so they still show as waiting: ${stale.join(", ")}. Answer them under the newer batch's id, or without batchId if that answer came from the chat.`,
        ]
          .filter((part) => part !== undefined)
          .join(" "),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HtmlToolkit.tools>;

export const layerThreadPage = McpToolAccess.toLayer(ThreadPageToolkit, {
  thread_page_update: handlers.thread_page_update,
  thread_page_read: handlers.thread_page_read,
  thread_page_ack: handlers.thread_page_ack,
});

export const layerPreview = McpToolAccess.toLayer(HtmlPreviewToolkit, {
  html_preview: handlers.html_preview,
});

export const layerRender = McpToolAccess.toLayer(HtmlRenderToolkit, {
  html_render: handlers.html_render,
});
