import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ThreadPageAckStatus, ThreadPageState } from "@t3tools/contracts/threadPage";
import {
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_LAYOUT_GUIDE,
  HTML_RENDER_MAX_FIT_HEIGHT,
  HTML_RENDER_MAX_HEIGHT,
  HTML_RENDER_MAX_TITLE_LENGTH,
  HTML_RENDER_MIN_HEIGHT,
  HTML_RENDER_THEME_GUIDE,
  HTML_RENDER_TOOL_NAME,
} from "@t3tools/shared/htmlRender";
import {
  THREAD_PAGE_ACK_TOOL_NAME,
  THREAD_PAGE_ITEMS_GUIDE,
  THREAD_PAGE_READ_TOOL_NAME,
  THREAD_PAGE_SCRIPTS_ELEMENT_ID,
  THREAD_PAGE_TOOL_NAME,
} from "@t3tools/shared/threadPage";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import {
  threadPageComponentNames,
  threadPageTemplateNames,
} from "../../../htmlRender/threadPageAuthoring.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadPageInteractions from "../../../htmlRender/ThreadPageInteractions.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Html = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512_000));

const HtmlPath = Schema.String.annotate({
  description: "Absolute path to a full HTML document, not a fragment.",
});

const PAGE_RULES = [
  "Self-contained: inline <style> and <script>. Local images as absolute paths are inlined in full-access threads, and mp4 clips up to 10 MB in a src. Remote URLs load as-is.",
  "Relative paths do not load; embed fonts and other local files as data: URIs.",
  "Let content set height: vh, vb, vmax and their s/d/l variants are rejected; height:100% on html/body loops.",
].join(" ");

export const HtmlPreviewTool = Tool.make("html_preview", {
  description: `Check HTML before html_render. Returns PNG, contentHeight, and console output. ${PAGE_RULES} Theme and layout rules are in html_render.`,
  parameters: Schema.Struct({
    path: Schema.optional(HtmlPath),
    html: Schema.optional(Html),
    width: Schema.optional(
      Schema.Int.annotate({
        description: `CSS pixels, 240 to 1600. Default ${HTML_RENDER_COLUMN_WIDTH}. Use about 390 for phones.`,
      }),
    ),
    appearance: Schema.optional(
      Schema.Literals(["dark", "light"]).annotate({
        description: "Override viewer mode.",
      }),
    ),
  }),
  success: Schema.Struct({
    width: Schema.Int,
    contentHeight: Schema.Int,
    capturedHeight: Schema.Int,
    overflowX: Schema.Int,
    htmlBytes: Schema.Int,
    consoleMessages: Schema.Array(
      Schema.Struct({
        level: Schema.Literals(["log", "info", "warning", "error"]),
        text: Schema.String,
      }),
    ),
    missingImages: Schema.optional(Schema.Array(Schema.String)),
    diagnostics: Schema.optional(Schema.Array(Schema.String)),
    screenshot: Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Preview HTML")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// This affects only the caller's thread, not its workspace, so read-only sandboxes and plan mode may use it.
const HtmlRenderTool = Tool.make(HTML_RENDER_TOOL_NAME, {
  description: `Show a finished HTML page (chart, diagram, mockup) inline in this thread, above your final reply. Do not announce or restate the page. Frame fits height to ${HTML_RENDER_MAX_FIT_HEIGHT}px. On mobile, content past the given height scrolls. ${HTML_RENDER_LAYOUT_GUIDE} ${HTML_RENDER_THEME_GUIDE}`,
  parameters: Schema.Struct({
    path: Schema.optional(HtmlPath),
    html: Schema.optional(Html),
    title: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(HTML_RENDER_MAX_TITLE_LENGTH),
    ),
    height: Schema.Int.annotate({
      description: `Frame height in CSS pixels, ${HTML_RENDER_MIN_HEIGHT} to ${HTML_RENDER_MAX_HEIGHT}. Use the contentHeight from html_preview.`,
    }),
  }),
  success: Schema.Struct({
    htmlRender: Schema.Struct({
      attachmentId: Schema.String,
      title: Schema.String,
      height: Schema.Number,
      heights: Schema.optional(Schema.Array(Schema.Tuple([Schema.Int, Schema.Int]))),
    }),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Render HTML")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PageThreadId = ThreadId.annotate({
  description: "The thread whose page this is. Default: yours.",
});

const PageEdit = Schema.Struct({
  oldText: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "Exact text of the page source; must occur exactly once.",
  }),
  newText: Schema.String.check(Schema.isMaxLength(512_000)),
});

// Like html_render, this changes only a thread's page, so read-only sandboxes and plan mode may use it.
const ThreadPageTool = Tool.make(THREAD_PAGE_TOOL_NAME, {
  description: `Write this thread's persistent HTML page. Call ${THREAD_PAGE_READ_TOOL_NAME} first. New pages must use <!--t3-page:v2--> in <head> with <main class="t3-page" data-mode="document|hub|app"> and be checked with html_preview at 390px dark and 760px light (overflowX=0). Lead visual-first with outcome + one evidence-backed visual and next action; cite units/sources for metrics and never invent numbers. Pass html or path to replace, or edits (with baseRevision from read) for targeted updates. Runnable commands go in <script type="application/json" id="${THREAD_PAGE_SCRIPTS_ELEMENT_ID}">[{"name":"Dev","command":"vp run dev"}]</script>. Subagents pass the parent threadId. ${THREAD_PAGE_ITEMS_GUIDE} ${PAGE_RULES} ${HTML_RENDER_THEME_GUIDE}`,
  parameters: Schema.Struct({
    path: Schema.optional(HtmlPath),
    html: Schema.optional(Html),
    edits: Schema.optional(
      Schema.Array(PageEdit).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    ),
    baseRevision: Schema.optional(Schema.String),
    threadId: Schema.optional(PageThreadId),
  }),
  success: Schema.Struct({
    attachmentId: Schema.String,
    revision: Schema.String,
    changed: Schema.Boolean,
    diagnostics: Schema.optional(Schema.Array(Schema.String)),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Update thread page")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ThreadPageReadTool = Tool.make(THREAD_PAGE_READ_TOOL_NAME, {
  description: `Read this thread's page HTML, revision, and reader reactions/answers. Use view:"outline" or section on large pages. When no page exists (or when template is set), returns the v2 authoring guide and starter (status, review, comparison, plan, debug, media, hub, app). Request optional components by name (matrix, table, comparison, timeline, flow, callout, metrics, bars, chart, decision, tabs, collection, thread-list, media, gallery, workspace, controls, surface, etc.).`,
  parameters: Schema.Struct({
    threadId: Schema.optional(PageThreadId),
    view: Schema.optional(Schema.Literals(["full", "outline"])),
    section: Schema.optional(Schema.String),
    components: Schema.optional(
      Schema.Array(Schema.Literals(threadPageComponentNames)).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(threadPageComponentNames.length),
      ),
    ),
    template: Schema.optional(Schema.Literals(threadPageTemplateNames)),
  }),
  success: Schema.Struct({
    components: Schema.optional(
      Schema.Array(
        Schema.Struct({ name: Schema.Literals(threadPageComponentNames), html: Schema.String }),
      ),
    ),
    guide: Schema.optional(Schema.String),
    template: Schema.optional(Schema.String),
    html: Schema.optional(Schema.String),
    revision: Schema.optional(Schema.String),
    bytes: Schema.optional(Schema.Int),
    sections: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          heading: Schema.String,
          bytes: Schema.Int,
        }),
      ),
    ),
    reactions: Schema.optional(ThreadPageState),
    message: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlRender.HtmlRender,
    ThreadPageInteractions.ThreadPageInteractions,
  ],
})
  .annotate(Tool.Title, "Read thread page")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// Changes only what the page shows on an item, so read-only sandboxes and plan mode may use it.
const ThreadPageAckTool = Tool.make(THREAD_PAGE_ACK_TOOL_NAME, {
  description: `Answer the reader on this thread's page, item by item. A message with a "[Thread page · batch …]" record lists what the reader chose, pressed, wrote or said on the page. Call this for each listed item when you take it up and again when it is settled; the status and your note appear on that item at once, without reloading the page. It changes nothing else, so do the work itself with your other tools.`,
  parameters: Schema.Struct({
    batchId: Schema.optional(
      Schema.String.check(Schema.isMaxLength(64)).annotate({
        description:
          "The batch id from the message you are answering. With it, an item the reader has since sent a newer batch about keeps waiting for that one.",
      }),
    ),
    items: Schema.Array(
      Schema.Struct({
        itemId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)).annotate({
          description: 'The item\'s id as the message gives it; "page" for the page as a whole.',
        }),
        status: ThreadPageAckStatus,
        note: Schema.optional(
          Schema.String.check(Schema.isMaxLength(240)).annotate({
            description:
              "One short line the reader sees on the item, in their language: what you did, or why not.",
          }),
        ),
        clearPatches: Schema.optional(
          Schema.Boolean.annotate({
            description:
              "Remove the page concierge's visual changes to this item, for example after you rewrote it.",
          }),
        ),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  }),
  success: Schema.Struct({
    updated: Schema.Array(Schema.String),
    unknown: Schema.Array(Schema.String),
    stale: Schema.Array(Schema.String),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadPageInteractions.ThreadPageInteractions,
  ],
})
  .annotate(Tool.Title, "Answer thread page reactions")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const HtmlPreviewToolkit = Toolkit.make(HtmlPreviewTool);

export const ThreadPageToolkit = Toolkit.make(
  ThreadPageTool,
  ThreadPageReadTool,
  ThreadPageAckTool,
);

export const HtmlRenderToolkit = Toolkit.make(HtmlRenderTool);

export const HtmlToolkit = Toolkit.make(
  HtmlPreviewTool,
  HtmlRenderTool,
  ThreadPageTool,
  ThreadPageReadTool,
  ThreadPageAckTool,
);
