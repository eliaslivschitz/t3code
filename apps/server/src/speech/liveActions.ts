import { mcpClientScopes, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { AuthSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LIVE_ACTION_TIMEOUT_MS } from "@t3tools/contracts/environmentHttp";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as InProcessToolbox from "../mcp/InProcessToolbox.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import { isLiveCallerShell } from "../mcp/threadAccess.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";

const MAX_OUTPUT_CHARS = 6_000;
const MAX_ERROR_CHARS = 1_000;
const MAX_DESCRIPTION_CHARS = 400;
const RUN_TIMEOUT = Duration.millis(LIVE_ACTION_TIMEOUT_MS);
const CLIENT_LABEL = "Live voice call";

/**
 * Tools a spoken call never reaches. They hand out or store credentials, change what the server
 * trusts or runs, send private data out, answer a pending approval for the user, or are
 * irreversible. Each has a human screen. The name patterns catch a secret tool added later.
 */
const DENIED_ACTIONS: ReadonlySet<string> = new Set([
  "tool_search",
  "tool_call",
  "request_secret",
  "t3_pending_request",
  "t3_mcp_server_update",
  "t3_mcp_servers_list",
  "t3_mcp_servers_read",
  "t3_mcp_tools_list",
  "t3_mcp_tool_call",
  "t3_environment_link",
  "t3_environment_unlink",
  "t3_environment_preferences_update",
  "t3_saved_prompts_update",
  "t3_attachment_prepare_upload",
  "t3_attachment_discard",
  "t3_transcribe_upload",
  "t3_hooks",
  "t3_feedback",
  "t3_image_generate",
  "t3_thread_import",
  "t3_project_delete",
  "pull_request_merge",
  "preview_evaluate",
  "android_read_private",
  "android_push_file",
]);
const DENIED_PATTERNS: ReadonlyArray<RegExp> = [
  /secret|token|credential|password|passkey|api[_-]?key|pairing|oauth|auth|whatsapp|install/iu,
];

export const isLiveActionTool = (name: string): boolean =>
  !DENIED_ACTIONS.has(name) && !DENIED_PATTERNS.some((pattern) => pattern.test(name));

/**
 * Tools that act as the thread's own agent and need its credential: a delegated child reports
 * back to that thread. They run as the thread, so they are refused while it has no live run.
 */
const THREAD_CALLER_ACTIONS: ReadonlySet<string> = new Set([
  "delegate_task",
  "task_status",
  "task_cancel",
]);

const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gu, "Bearer [redacted]"],
  [
    /(["']?(?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/giu,
    "$1[redacted]",
  ],
];

const redacted = (text: string): string =>
  REDACTIONS.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text,
  );

const bounded = (text: string, limit: number): string => {
  const clean = redacted(text).trim();
  return clean.length <= limit ? clean : `${graphemePrefix(clean, limit)}… (cut off)`;
};

export class LiveActionsThreadNotFoundError extends Schema.TaggedError<LiveActionsThreadNotFoundError>()(
  "LiveActionsThreadNotFoundError",
  {},
) {
  override get message(): string {
    return "The thread was not found.";
  }
}

export class LiveActionsUnavailableError extends Schema.TaggedError<LiveActionsUnavailableError>()(
  "LiveActionsUnavailableError",
  { cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return "Actions are unavailable right now.";
  }
}

export interface LiveActionCaller {
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlySet<AuthEnvironmentScope>;
}

export interface LiveAction {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: unknown;
}

export interface LiveActionRun {
  readonly success: boolean;
  readonly output: string;
  readonly error?: string;
}

export class LiveActions extends Context.Service<
  LiveActions,
  {
    readonly search: (input: {
      readonly threadId: ThreadId;
      readonly query: string;
      readonly caller: LiveActionCaller;
    }) => Effect.Effect<
      ReadonlyArray<LiveAction>,
      LiveActionsThreadNotFoundError | LiveActionsUnavailableError
    >;
    readonly run: (input: {
      readonly threadId: ThreadId;
      readonly action: string;
      readonly arguments: string;
      readonly caller: LiveActionCaller;
    }) => Effect.Effect<
      LiveActionRun,
      LiveActionsThreadNotFoundError | LiveActionsUnavailableError
    >;
  }
>()("t3/speech/liveActions") {}

const isInvalidParams = Schema.is(McpSchema.InvalidParams);

const failed = (error: string): LiveActionRun => ({ success: false, output: "", error });

const parseArguments = (text: string): Record<string, unknown> | undefined => {
  if (text.trim().length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return Predicate.isObject(parsed) && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const declaresThreadId = (inputSchema: unknown): boolean => {
  const properties = Predicate.isObject(inputSchema)
    ? (inputSchema as { readonly properties?: unknown }).properties
    : undefined;
  return Predicate.isObject(properties) && "threadId" in properties;
};

const textOf = (result: {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
}): string => {
  const texts = result.content.flatMap((block) =>
    Predicate.isObject(block) &&
    (block as { readonly type?: unknown }).type === "text" &&
    typeof (block as { readonly text?: unknown }).text === "string"
      ? [(block as { readonly text: string }).text]
      : [],
  );
  if (texts.length > 0) return texts.join("\n");
  if (result.structuredContent !== undefined) {
    try {
      return JSON.stringify(result.structuredContent) ?? "";
    } catch {
      return "";
    }
  }
  return result.content.length > 0
    ? "(The action returned content that cannot be read aloud.)"
    : "";
};

const mayOperate = (caller: LiveActionCaller) =>
  mcpClientScopes("auto").every((scope) => caller.scopes.has(scope));

export const make = Effect.fn("LiveActions.make")(function* (
  getThreadShell: ThreadManagement.ThreadManagementService["Service"]["getThreadShell"],
) {
  const toolbox = yield* InProcessToolbox.Registry;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry);
  const environmentId = yield* environment.getEnvironmentId;
  const policy = settings.managedPolicy;
  const ceiling = policy?.limits?.maxRuntimeMode;
  const linkedEnvironments = managedCapabilityDenial(policy, "linkedEnvironments") === undefined;

  const requireToolbox = Ref.get(toolbox).pipe(
    Effect.filterOrFail(Predicate.isNotUndefined, () => new LiveActionsUnavailableError()),
  );

  const requireThread = Effect.fn("LiveActions.requireThread")(function* (threadId: ThreadId) {
    const shell = yield* getThreadShell(threadId).pipe(
      Effect.mapError((cause) => new LiveActionsUnavailableError({ cause })),
    );
    if (shell === null || shell.deletedAt !== null) {
      return yield* new LiveActionsThreadNotFoundError();
    }
    return shell;
  });

  /**
   * The call acts as its user, never above the thread: a client with the access the caller's
   * scopes grant, narrowed to the modes the thread runs in, under the administrator's ceiling.
   */
  const clientScope = (
    caller: LiveActionCaller,
    thread: Pick<OrchestrationV2ThreadShell, "id" | "magicComposerOverride" | "projectId"> &
      McpInvocationContext.ClientModes,
  ) =>
    Effect.map(
      Effect.all([
        Clock.currentTimeMillis,
        InProcessToolbox.settingsFlags(settings, {
          projectId: thread.projectId,
          threadOverride: thread.magicComposerOverride,
        }),
      ]),
      ([issuedAt, flags]) =>
        McpInvocationContext.withRuntimeModeCeiling(
          {
            ...flags,
            environmentId,
            requestNamespace: `live-call:${caller.sessionId}:${thread.id}`,
            thread: undefined,
            client: {
              sessionId: caller.sessionId,
              label: CLIENT_LABEL,
              access: mcpClientScopes("full-access").every((scope) => caller.scopes.has(scope))
                ? "full-access"
                : "auto",
              narrowedTo: {
                runtimeMode: thread.runtimeMode,
                interactionMode: thread.interactionMode,
              },
            },
            capabilities: new Set<McpInvocationContext.McpCapability>([
              "orchestration",
              "worktree",
              "pull-requests",
            ]),
            issuedAt,
            linkedEnvironments,
          },
          ceiling,
        ),
    );

  const canActAsThread = (
    shell: OrchestrationV2ThreadShell,
    client: McpInvocationContext.McpInvocationScope,
  ) =>
    Option.isSome(registry) &&
    isLiveCallerShell(shell, shell.providerInstanceId) &&
    McpInvocationContext.clientModeCeiling(client.client).runtimeMode === shell.runtimeMode;

  // Only the three thread-owned task tools run with this short-lived credential.
  const withThreadScope = <A>(
    shell: OrchestrationV2ThreadShell,
    client: McpInvocationContext.McpInvocationScope,
    use: (scope: McpInvocationContext.McpInvocationScope) => Effect.Effect<A>,
  ) =>
    Option.match(registry, {
      onNone: () => Effect.fail(new LiveActionsUnavailableError()),
      onSome: (sessions) =>
        Effect.acquireUseRelease(
          sessions.issue({
            threadId: shell.id,
            providerInstanceId: shell.providerInstanceId,
            capabilities: client.capabilities,
          }),
          ({ config }) =>
            sessions.resolve(config.authorizationHeader.replace(/^Bearer /u, "")).pipe(
              Effect.filterOrFail(
                Predicate.isNotUndefined,
                () => new LiveActionsUnavailableError(),
              ),
              Effect.flatMap((scope) =>
                use({
                  ...client,
                  client: undefined,
                  thread: scope.thread,
                  issuedAt: scope.issuedAt,
                }),
              ),
            ),
          ({ config }) => sessions.revokeProviderSession(config.providerSessionId),
        ),
    });

  const search = Effect.fn("LiveActions.search")(function* (input: {
    readonly threadId: ThreadId;
    readonly query: string;
    readonly caller: LiveActionCaller;
  }) {
    if (!mayOperate(input.caller)) return [];
    const box = yield* requireToolbox;
    const shell = yield* requireThread(input.threadId);
    const scope = yield* clientScope(input.caller, shell);
    const visible = (yield* box.visibleTools(scope)).filter(
      (tool) => !THREAD_CALLER_ACTIONS.has(tool.name),
    );
    if (canActAsThread(shell, scope)) {
      const owned = yield* withThreadScope(shell, scope, box.visibleTools);
      visible.push(...owned.filter((tool) => THREAD_CALLER_ACTIONS.has(tool.name)));
    }
    const ranking = McpToolExposure.make(
      () => visible.filter((tool) => isLiveActionTool(tool.name)),
      () => Effect.void,
    );
    // The proxy mode ranks without listing the results to a session and bounds the schemas.
    const found = yield* ranking.search(`live-call:${input.threadId}`, input.query, {
      mode: "deferred-proxy",
    });
    return found.tools.map((tool) => ({
      name: tool.name,
      description: bounded(tool.description, MAX_DESCRIPTION_CHARS),
      ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
    }));
  });

  const run = Effect.fn("LiveActions.run")(function* (input: {
    readonly threadId: ThreadId;
    readonly action: string;
    readonly arguments: string;
    readonly caller: LiveActionCaller;
  }) {
    if (!mayOperate(input.caller)) {
      return failed("This caller may not run actions.");
    }
    if (!isLiveActionTool(input.action)) {
      return failed(`Action '${input.action}' is not available in a call.`);
    }
    const args = parseArguments(input.arguments);
    if (args === undefined) return failed("arguments must be one JSON object.");
    const box = yield* requireToolbox;
    const shell = yield* requireThread(input.threadId);
    const clientAs = yield* clientScope(input.caller, shell);
    const execute = Effect.fn("LiveActions.execute")(function* (
      scope: McpInvocationContext.McpInvocationScope,
    ) {
      const tool = (yield* box.visibleTools(scope)).find(
        (candidate) => candidate.name === input.action,
      );
      if (tool === undefined) {
        return failed(`Unknown action '${input.action}'. Search with find_t3_actions first.`);
      }
      // Like an agent omitting threadId: it means the thread the call is about.
      const withThread =
        input.action === "delegate_task"
          ? { ...args, mode: "async" }
          : args.threadId === undefined && declaresThreadId(tool.inputSchema)
            ? { ...args, threadId: input.threadId }
            : args;
      const outcome = yield* box.call(scope, input.action, withThread).pipe(
        Effect.map((result) => ({
          _tag: "result" as const,
          text: textOf(result),
          isError: result.isError === true,
        })),
        Effect.catch((error) =>
          Effect.succeed({
            _tag: "refused" as const,
            text: isInvalidParams(error)
              ? `${error.message}\nExpected inputSchema: ${bounded(JSON.stringify(tool.inputSchema) ?? "", 2_000)}`
              : "The action could not be completed.",
          }),
        ),
        Effect.timeoutOption(RUN_TIMEOUT),
      );
      if (Option.isNone(outcome))
        return failed("The action timed out. Check its status before retrying.");
      const value = outcome.value;
      if (value._tag === "refused") return failed(bounded(value.text, MAX_ERROR_CHARS));
      return value.isError
        ? failed(bounded(value.text, MAX_ERROR_CHARS))
        : ({
            success: true,
            output: bounded(value.text, MAX_OUTPUT_CHARS),
          } satisfies LiveActionRun);
    });
    if (!THREAD_CALLER_ACTIONS.has(input.action)) return yield* execute(clientAs);
    if (!isLiveCallerShell(shell, shell.providerInstanceId)) {
      return failed(
        "Delegated tasks require an active parent run. No action was taken. For a separate thread, use t3_thread_launch only if the caller requested one.",
      );
    }
    if (!canActAsThread(shell, clientAs))
      return failed("This caller cannot act as the running thread.");
    return yield* withThreadScope(shell, clientAs, execute);
  });

  return LiveActions.of({ search, run });
});

export const layer = Layer.effect(
  LiveActions,
  Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
    make(threads.getThreadShell),
  ),
);
