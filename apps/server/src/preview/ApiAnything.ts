// oxlint-disable effecttsgo/node-builtin-import -- Loads optional api-anything/host module dynamically at runtime.
import {
  normalizeSharedChromeOrigin,
  type ApiActionCallInput,
  type ApiActionCallResult,
  type ApiActionDescriptor,
  type ApiActionTrust,
  type ApiPendingApproval,
  type ApiResolveApprovalInput,
} from "@t3tools/contracts/sharedChrome";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as ServerConfig from "../config.ts";
import * as SharedChrome from "./SharedChrome.ts";

const VERIFIED_OPS_FILE = "verified-ops.json";
const APPROVAL_TTL_MS = 5 * 60_000;
const MAX_PENDING_APPROVALS = 32;
const VerifiedOpsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeVerifiedOps = Schema.decodeUnknownSync(VerifiedOpsJson);
const encodeVerifiedOps = Schema.encodeSync(VerifiedOpsJson);

const opKey = (site: string, op: string) => `${site}\u0000${op}`;

export interface ApiAnythingHostSite {
  readonly name: string;
  readonly hosts: ReadonlyArray<string>;
  readonly operations: ReadonlyArray<{
    readonly name: string;
    readonly readOnly: boolean;
    readonly description?: string;
    readonly pages: ReadonlyArray<string>;
  }>;
}

export type ApiAnythingPlan =
  | {
      readonly ok: true;
      readonly site: string;
      readonly op: string;
      readonly readOnly: boolean;
      readonly signedIn: boolean;
      readonly tier: number;
      readonly maxTier: number;
      readonly args: Record<string, unknown>;
      readonly request: {
        readonly method: string;
        readonly url: string;
      };
      readonly fingerprint: string;
    }
  | {
      readonly ok: false;
      readonly result: {
        readonly ok: boolean;
        readonly error?: string;
        readonly reason?: string;
      };
    };

export interface ApiAnythingHostAdapter {
  readonly hostSites: () => ReadonlyArray<ApiAnythingHostSite>;
  readonly planCall: (
    site: string,
    op: string,
    args?: Record<string, unknown>,
    opts?: { readonly maxTier?: 1 | 2 | 3 },
  ) => ApiAnythingPlan;
  readonly callPlanned: (
    plan: Extract<ApiAnythingPlan, { readonly ok: true }>,
    opts?: {
      readonly allowWrites?: boolean;
      readonly maxTier?: 1 | 2 | 3;
      readonly timeoutMs?: number;
      readonly fetchImpl?: typeof globalThis.fetch;
    },
  ) => Promise<{
    readonly ok: boolean;
    readonly data?: unknown;
    readonly error?: string;
    readonly code?: string;
  }>;
}

const requireFromHere = NodeModule.createRequire(import.meta.url);

const defaultLoadHost = (homeDir: string): ApiAnythingHostAdapter | null => {
  // Isolate api-anything state inside this server's stateDir so dev runs never touch ~/.api-anything.
  if (!process.env.API_ANYTHING_HOME) process.env.API_ANYTHING_HOME = homeDir;
  const override = process.env.T3CODE_API_ANYTHING_ENTRY?.trim();
  const candidates = override ? [override] : ["api-anything/host"];
  for (const candidate of candidates) {
    try {
      const loaded = requireFromHere(candidate) as Partial<ApiAnythingHostAdapter>;
      if (
        typeof loaded.hostSites === "function" &&
        typeof loaded.planCall === "function" &&
        typeof loaded.callPlanned === "function"
      ) {
        return loaded as ApiAnythingHostAdapter;
      }
    } catch {
      // Optional dependency not installed on this host.
    }
  }
  return null;
};

export const ApiAnythingHostProvider = Context.Reference<
  (homeDir: string) => ApiAnythingHostAdapter | null
>("t3/preview/ApiAnything/HostProvider", {
  defaultValue: () => defaultLoadHost,
});

const originOfUrl = (raw: string | undefined): string | null => {
  if (!raw) return null;
  try {
    return normalizeSharedChromeOrigin(new URL(raw).origin);
  } catch {
    return null;
  }
};

const cookieMatchesPath = (cookiePath: string, requestPath: string) => {
  if (cookiePath === "" || cookiePath === "/") return true;
  return (
    requestPath === cookiePath ||
    requestPath.startsWith(cookiePath.endsWith("/") ? cookiePath : `${cookiePath}/`)
  );
};

const buildCookieFetch = (
  approvedOrigin: string,
  cookies: ReadonlyArray<SharedChrome.SharedChromeCookie>,
  baseFetch: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch => {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return baseFetch(input, init);
    }
    // Never forward cookies to a different origin than the one approved.
    if (parsed.origin !== approvedOrigin) {
      return baseFetch(input, init);
    }
    const headerValue = cookies
      .filter((cookie) => cookieMatchesPath(cookie.path, parsed.pathname))
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
    if (headerValue.length === 0) return baseFetch(input, init);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (!headers.has("cookie")) headers.set("cookie", headerValue);
    return baseFetch(input, { ...init, headers });
  };
};

const loadVerifiedOps = (fs: FileSystem.FileSystem, filePath: string) =>
  fs.readFileString(filePath).pipe(
    Effect.map((raw) => {
      try {
        return new Set(decodeVerifiedOps(raw));
      } catch {
        return new Set<string>();
      }
    }),
    Effect.orElseSucceed(() => new Set<string>()),
  );

export class ApiAnything extends Context.Service<
  ApiAnything,
  {
    readonly list: Effect.Effect<ReadonlyArray<ApiActionDescriptor>>;
    readonly call: (input: ApiActionCallInput) => Effect.Effect<ApiActionCallResult>;
    /** Human-only RPCs: agents cannot self-approve write operations. */
    readonly pendingApprovals: Effect.Effect<ReadonlyArray<ApiPendingApproval>>;
    readonly resolveApproval: (
      input: ApiResolveApprovalInput,
    ) => Effect.Effect<ReadonlyArray<ApiPendingApproval>>;
  }
>()("t3/preview/ApiAnything") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const sharedChrome = yield* SharedChrome.SharedChrome;
  const loadHost = yield* ApiAnythingHostProvider;
  const baseDir = NodePath.join(config.stateDir, "api-anything");
  const verifiedFile = NodePath.join(baseDir, VERIFIED_OPS_FILE);
  const verifiedOps = yield* loadVerifiedOps(fs, verifiedFile);
  const pending = new Map<string, ApiPendingApproval & { readonly expiresAt: number }>();
  const approved = new Map<string, number>();

  const pruneApprovals = (nowMs: number) => {
    for (const [fp, entry] of pending) {
      if (entry.expiresAt <= nowMs) pending.delete(fp);
    }
    for (const [fp, expiresAt] of approved) {
      if (expiresAt <= nowMs) approved.delete(fp);
    }
  };

  const listPending = (nowMs: number): ReadonlyArray<ApiPendingApproval> => {
    pruneApprovals(nowMs);
    return [...pending.values()].map(({ site, op, fingerprint, preview }) => ({
      site,
      op,
      fingerprint,
      preview,
    }));
  };

  let cachedHost: ApiAnythingHostAdapter | null | undefined;
  const getHost = () => {
    if (cachedHost === undefined) cachedHost = loadHost(baseDir);
    return cachedHost;
  };

  const persistVerified = () =>
    fs.makeDirectory(baseDir, { recursive: true }).pipe(
      Effect.andThen(
        writeFileStringAtomically({
          filePath: verifiedFile,
          contents: encodeVerifiedOps([...verifiedOps].sort()),
        }),
      ),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.ignore,
    );

  const trustOf = (site: string, op: string): ApiActionTrust =>
    verifiedOps.has(opKey(site, op)) ? "verified" : "observed";

  const list = Effect.sync(() => {
    const host = getHost();
    if (host === null) return [];
    const out: Array<ApiActionDescriptor> = [];
    for (const site of host.hostSites()) {
      const fallbackOrigin = site.hosts[0] === undefined ? "" : `https://${site.hosts[0]}`;
      for (const op of site.operations) {
        const origin = originOfUrl(op.pages[0]) ?? fallbackOrigin;
        out.push({
          site: site.name,
          op: op.name,
          origin,
          readOnly: op.readOnly,
          trust: trustOf(site.name, op.name),
          ...(op.description === undefined ? {} : { description: op.description }),
        });
      }
    }
    return out;
  }).pipe(Effect.withSpan("ApiAnything.list"));

  const call = Effect.fn("ApiAnything.call")(function* (
    input: ApiActionCallInput,
  ): Effect.fn.Return<ApiActionCallResult> {
    const host = getHost();
    if (host === null) {
      return {
        status: "fallback-browser",
        reason: "unavailable",
        message: "api-anything is not installed on this host. Use preview_* browser tools instead.",
      };
    }

    // Cap at tier 1 (HTTP only) so background calls never launch a duplicate browser.
    const plan = host.planCall(input.site, input.op, input.args, { maxTier: 1 });
    if (!plan.ok) {
      const text = `${plan.result.error ?? ""} ${plan.result.reason ?? ""}`.toLowerCase();
      const reason = text.includes("tier") ? "tier-exceeded" : "not-found";
      return {
        status: "fallback-browser",
        reason,
        message:
          reason === "tier-exceeded"
            ? "This action requires a real browser tab. Use preview_* on Shared Chrome."
            : "No learned background operation matched. Use preview_* on Shared Chrome.",
      };
    }

    const nowMs = yield* Clock.currentTimeMillis;
    pruneApprovals(nowMs);
    const hasHumanApproval = !plan.readOnly && approved.delete(plan.fingerprint);
    if (!plan.readOnly && !hasHumanApproval) {
      if (pending.size >= MAX_PENDING_APPROVALS && !pending.has(plan.fingerprint)) {
        const oldest = pending.keys().next().value;
        if (oldest !== undefined) pending.delete(oldest);
      }
      pending.set(plan.fingerprint, {
        site: plan.site,
        op: plan.op,
        fingerprint: plan.fingerprint,
        preview: {
          method: plan.request.method,
          url: plan.request.url,
        },
        expiresAt: nowMs + APPROVAL_TTL_MS,
      });
      return {
        status: "needs-approval",
        site: plan.site,
        op: plan.op,
        fingerprint: plan.fingerprint,
        preview: {
          method: plan.request.method,
          url: plan.request.url,
        },
      };
    }

    const targetOrigin = originOfUrl(plan.request.url);
    if (targetOrigin === null) {
      return {
        status: "fallback-browser",
        reason: "call-failed",
        message: "The operation target URL is not a valid http(s) origin.",
      };
    }

    const cookiesResult = yield* sharedChrome.cookiesForOrigin(targetOrigin).pipe(
      Effect.map((cookies) => ({ _tag: "ok" as const, cookies })),
      Effect.catchTags({
        SharedChromeError: (error) => Effect.succeed({ _tag: "err" as const, error }),
      }),
    );
    if (cookiesResult._tag === "err") {
      const reason =
        cookiesResult.error.reason === "origin-not-approved"
          ? "origin-not-approved"
          : cookiesResult.error.reason === "disconnected"
            ? "chrome-disconnected"
            : "call-failed";
      return {
        status: "fallback-browser",
        reason,
        message: cookiesResult.error.message,
      };
    }

    const fetchImpl = buildCookieFetch(targetOrigin, cookiesResult.cookies);
    const result = yield* Effect.promise(async () => {
      try {
        return await host.callPlanned(plan, {
          allowWrites: !plan.readOnly && hasHumanApproval,
          maxTier: 1,
          timeoutMs: 15_000,
          fetchImpl,
        });
      } catch {
        return {
          ok: false,
          data: undefined,
          error: "Background request failed.",
          code: "call-failed",
        };
      }
    });

    if (!result.ok) {
      const code = (result.code ?? "").toLowerCase();
      const reason =
        code.includes("auth") || code.includes("401") ? "auth-required" : "call-failed";
      return {
        status: "fallback-browser",
        reason,
        message:
          reason === "auth-required"
            ? "Sign in again via Shared Chrome, then retry."
            : "Background action failed. Fall back to preview_* browser tools.",
      };
    }

    if (plan.readOnly && !verifiedOps.has(opKey(plan.site, plan.op))) {
      verifiedOps.add(opKey(plan.site, plan.op));
      yield* persistVerified();
    }

    return {
      status: "ok",
      site: plan.site,
      op: plan.op,
      trust: trustOf(plan.site, plan.op),
      data: result.data,
    };
  });

  const pendingApprovals = Clock.currentTimeMillis.pipe(Effect.map(listPending));

  const resolveApproval = Effect.fn("ApiAnything.resolveApproval")(function* (
    input: ApiResolveApprovalInput,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    pruneApprovals(nowMs);
    const entry = pending.get(input.fingerprint);
    if (entry !== undefined) {
      pending.delete(input.fingerprint);
      if (input.approve) approved.set(input.fingerprint, nowMs + APPROVAL_TTL_MS);
      else approved.delete(input.fingerprint);
    } else if (!input.approve) {
      approved.delete(input.fingerprint);
    }
    return listPending(nowMs);
  });

  return ApiAnything.of({
    list,
    call,
    pendingApprovals,
    resolveApproval,
  });
});

export const layer = Layer.effect(ApiAnything, make);
