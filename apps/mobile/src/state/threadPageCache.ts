import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { isAssetAttachmentNotFoundFailure } from "@t3tools/client-runtime/state/attachments";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  MAX_THREAD_PAGE_CACHE_BYTES,
  createThreadPageSyncScheduler,
  selectEvictedThreadPages,
  threadPageWorkMoved,
  type ThreadPageCacheEntry,
  type ThreadPageCacheMeta,
  type ThreadPageSyncOutcome,
  type ThreadPageSyncThread,
} from "@t3tools/client-runtime/thread-page-cache";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ThreadPageState } from "@t3tools/contracts/threadPage";
import { parseThreadPageScripts, threadPageAttachmentId } from "@t3tools/shared/threadPage";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { fetch } from "expo/fetch";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { environmentCatalog } from "../connection/catalog";
import { subscribeAndroidThreadSync } from "../lib/native/android-control";
import { runtime } from "../lib/runtime";
import {
  clearAllThreadPageFiles,
  clearEnvironmentThreadPageFiles,
  deleteThreadPageFile,
  readThreadPageFile,
  threadPageFileExists,
  writeThreadPageFile,
} from "../lib/threadPageFiles";
import * as MobileDatabase from "../persistence/mobile-database";
import { assetEnvironment } from "./assets";
import { appAtomRegistry } from "./atom-registry";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { environmentShell } from "./shell";
import { forgetThreadPageView } from "./threadPageViewState";

const CACHE_KIND = "thread-page" as const;
const CACHE_SCHEMA_VERSION = 1;
const MAX_IN_MEMORY_HTML = 12;

const metaByKey = new Map<string, ThreadPageCacheMeta>();
const htmlByKey = new Map<string, string>();
const listenersByKey = new Map<string, Set<() => void>>();
const snapshotByKey = new Map<string, ThreadPageCacheEntry | null>();
const loadedKeys = new Set<string>();
const loadPromises = new Map<string, Promise<ThreadPageCacheEntry | null>>();
let catalogLoaded = false;
let catalogLoadPromise: Promise<void> | null = null;
let syncVersion = 0;

const runDatabase = <A, E>(
  use: (database: MobileDatabase.MobileDatabase["Service"]) => Effect.Effect<A, E>,
) => runtime.runPromise(MobileDatabase.MobileDatabase.pipe(Effect.flatMap(use)));

function rememberHtml(key: string, html: string) {
  htmlByKey.delete(key);
  htmlByKey.set(key, html);
  while (htmlByKey.size > MAX_IN_MEMORY_HTML) {
    const oldest = htmlByKey.keys().next().value;
    if (oldest === undefined) break;
    htmlByKey.delete(oldest);
    if (!listenersByKey.has(oldest)) {
      snapshotByKey.delete(oldest);
      loadedKeys.delete(oldest);
    }
  }
}

function notify(key: string) {
  const meta = metaByKey.get(key) ?? null;
  const html = htmlByKey.get(key) ?? null;
  snapshotByKey.set(key, meta === null ? null : { meta, html });
  const listeners = listenersByKey.get(key);
  if (listeners) for (const listener of listeners) listener();
}

function parseMeta(raw: string): ThreadPageCacheMeta | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ThreadPageCacheMeta>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.environmentId !== "string" ||
      typeof parsed.threadId !== "string" ||
      typeof parsed.fileRevision !== "string" ||
      typeof parsed.threadStamp !== "string" ||
      typeof parsed.sizeBytes !== "number" ||
      typeof parsed.missing !== "boolean" ||
      !Array.isArray(parsed.scripts) ||
      typeof parsed.checkedAt !== "number" ||
      typeof parsed.updatedAt !== "number"
    ) {
      return null;
    }
    return parsed as ThreadPageCacheMeta;
  } catch {
    return null;
  }
}

async function saveMeta(meta: ThreadPageCacheMeta): Promise<void> {
  const key = scopedThreadKey({ environmentId: meta.environmentId, threadId: meta.threadId });
  metaByKey.set(key, meta);
  notify(key);
  await runDatabase((database) =>
    database.saveCache(
      meta.environmentId,
      CACHE_KIND,
      meta.threadId,
      CACHE_SCHEMA_VERSION,
      JSON.stringify(meta),
    ),
  ).catch(() => undefined);
}

async function removeEntry(ref: ScopedThreadRef): Promise<void> {
  const key = scopedThreadKey(ref);
  metaByKey.delete(key);
  htmlByKey.delete(key);
  loadedKeys.delete(key);
  void deleteThreadPageFile(ref);
  notify(key);
  await runDatabase((database) =>
    database.removeCache(ref.environmentId, CACHE_KIND, ref.threadId),
  ).catch(() => undefined);
}

async function evictIfNeeded(): Promise<void> {
  const evicted = selectEvictedThreadPages([...metaByKey.values()]);
  for (const ref of evicted) {
    await removeEntry(ref);
  }
}

async function ensureCatalogLoaded(): Promise<void> {
  if (catalogLoaded) return;
  if (catalogLoadPromise !== null) return catalogLoadPromise;
  catalogLoadPromise = runDatabase((database) => database.listCache(CACHE_KIND))
    .then((rows) => {
      for (const raw of rows) {
        const meta = parseMeta(raw);
        if (meta === null) continue;
        const ref: ScopedThreadRef = { environmentId: meta.environmentId, threadId: meta.threadId };
        const key = scopedThreadKey(ref);
        if (!metaByKey.has(key)) {
          metaByKey.set(key, meta);
          scheduler.setInitialStamp(ref, meta.threadStamp);
          for (const listener of listenersByKey.get(key) ?? []) listener();
        }
      }
      catalogLoaded = true;
    })
    .catch(() => {
      catalogLoaded = true;
    })
    .finally(() => {
      catalogLoadPromise = null;
    });
  return catalogLoadPromise;
}

async function loadEntryFromDisk(ref: ScopedThreadRef): Promise<ThreadPageCacheEntry | null> {
  const key = scopedThreadKey(ref);
  const existingHtml = htmlByKey.get(key);
  const existingMeta = metaByKey.get(key);
  if (existingMeta && (existingMeta.missing || existingHtml !== undefined)) {
    loadedKeys.add(key);
    const entry: ThreadPageCacheEntry = { meta: existingMeta, html: existingHtml ?? null };
    snapshotByKey.set(key, entry);
    return entry;
  }
  const inFlight = loadPromises.get(key);
  if (inFlight !== undefined) return inFlight;

  const task = (async () => {
    let meta = metaByKey.get(key) ?? null;
    if (meta === null) {
      const raw = await runDatabase((database) =>
        database.loadCache(ref.environmentId, CACHE_KIND, ref.threadId),
      ).catch(() => Option.none<string>());
      if (Option.isSome(raw)) meta = parseMeta(raw.value);
      if (meta !== null && !metaByKey.has(key)) metaByKey.set(key, meta);
    }
    if (meta === null) {
      loadedKeys.add(key);
      snapshotByKey.set(key, null);
      return null;
    }
    const html = meta.missing ? null : await readThreadPageFile(ref);
    if (html !== null) rememberHtml(key, html);
    loadedKeys.add(key);
    notify(key);
    return { meta, html };
  })().finally(() => {
    loadPromises.delete(key);
  });
  loadPromises.set(key, task);
  return task;
}

function getSnapshot(key: string): ThreadPageCacheEntry | null {
  return snapshotByKey.get(key) ?? null;
}

function subscribe(key: string, listener: () => void): () => void {
  let set = listenersByKey.get(key);
  if (set === undefined) {
    set = new Set();
    listenersByKey.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listenersByKey.delete(key);
      if (!htmlByKey.has(key)) {
        snapshotByKey.delete(key);
        loadedKeys.delete(key);
      }
    }
  };
}

function toSyncThread(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
): ThreadPageSyncThread {
  return {
    environmentId,
    threadId: thread.id,
    updatedAtMs: DateTime.toEpochMillis(thread.updatedAt),
    status: thread.status,
    latestRunId: thread.latestRunId,
    latestRunCompletedAt:
      thread.latestRunCompletedAt !== undefined && thread.latestRunCompletedAt !== null
        ? DateTime.formatIso(thread.latestRunCompletedAt)
        : null,
    pendingBackgroundTasks: thread.pendingBackgroundTasks?.length ?? 0,
    runningSubagentCount: thread.runningSubagentCount ?? 0,
    hasPendingRequest: thread.pendingRuntimeRequest !== null,
    opensOnPage: thread.opensOnPage === true,
    archived: thread.archivedAt !== null,
    deleted: thread.deletedAt !== null,
  };
}

async function fetchThreadPageState(ref: ScopedThreadRef): Promise<ThreadPageState | undefined> {
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.threadPageState,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
    { reportFailure: false, reportDefect: false },
  ).catch(() => null);
  return result?._tag === "Success" ? result.value : undefined;
}

const scheduler = createThreadPageSyncScheduler({
  onDeleted: (ref) => {
    void removeEntry(ref);
    void forgetThreadPageView(ref);
  },
  syncOne: async (ref, stamp, { force }): Promise<ThreadPageSyncOutcome> => {
    const startVersion = syncVersion;
    const attachmentId = threadPageAttachmentId(ref.threadId);
    if (attachmentId === null) return "missing";
    const connection = appAtomRegistry.get(
      environmentSession.preparedConnectionValueAtom(ref.environmentId),
    );
    if (connection._tag === "None") return "retry";

    const key = scopedThreadKey(ref);
    await ensureCatalogLoaded();
    const existing: ThreadPageCacheMeta | null =
      metaByKey.get(key) ?? (await loadEntryFromDisk(ref))?.meta ?? null;

    const resource = {
      _tag: "attachment" as const,
      attachmentId,
      fileName: "thread-page.html",
      mimeType: "text/html",
      disposition: "inline" as const,
    };
    const atom = assetEnvironment.createUrl({
      environmentId: ref.environmentId,
      input: { resource },
    });
    const minted = await executeAtomQuery(appAtomRegistry, atom, {
      label: atom.label?.[0] ?? "thread page url",
      refresh: true,
      reportFailure: false,
    }).catch(() => null);

    if (minted === null) return "retry";
    if (syncVersion !== startVersion) return "unchanged";

    const now = Date.now();
    if (minted._tag === "Failure") {
      const error = squashAtomCommandFailure(minted);
      if (isAssetAttachmentNotFoundFailure(error)) {
        htmlByKey.delete(key);
        void deleteThreadPageFile(ref);
        await saveMeta({
          environmentId: ref.environmentId,
          threadId: ref.threadId,
          fileRevision: "",
          threadStamp: stamp,
          sizeBytes: 0,
          missing: true,
          scripts: [],
          checkedAt: now,
          updatedAt: now,
        });
        void evictIfNeeded();
        return "missing";
      }
      return "retry";
    }

    const url = resolveAssetUrl(connection.value.httpBaseUrl, minted.value.relativeUrl);
    if (url === null) return "retry";
    const fileRevision = minted.value.fileRevision ?? "";

    const hasSameRevision =
      existing !== null &&
      !existing.missing &&
      fileRevision !== "" &&
      existing.fileRevision === fileRevision &&
      (await threadPageFileExists(ref));

    if (hasSameRevision && existing !== null) {
      const nextState =
        force || existing.state === undefined || threadPageWorkMoved(existing.threadStamp, stamp)
          ? ((await fetchThreadPageState(ref)) ?? existing.state)
          : existing.state;
      if (syncVersion !== startVersion) return "unchanged";
      await saveMeta({
        ...existing,
        threadStamp: stamp,
        state: nextState,
        checkedAt: now,
      });
      return "unchanged";
    }

    const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } }).catch(
      () => null,
    );
    if (syncVersion !== startVersion) return "unchanged";
    if (response === null) return "retry";
    if (response.status === 404) {
      htmlByKey.delete(key);
      void deleteThreadPageFile(ref);
      await saveMeta({
        environmentId: ref.environmentId,
        threadId: ref.threadId,
        fileRevision: "",
        threadStamp: stamp,
        sizeBytes: 0,
        missing: true,
        scripts: [],
        checkedAt: now,
        updatedAt: now,
      });
      void evictIfNeeded();
      return "missing";
    }
    if (!response.ok) return "retry";

    const html = await response.text().catch(() => null);
    if (html === null || html.length === 0) return "retry";
    if (syncVersion !== startVersion) return "unchanged";

    const sizeBytes = new TextEncoder().encode(html).byteLength;
    if (sizeBytes > MAX_THREAD_PAGE_CACHE_BYTES) return "unchanged";

    const effectiveRevision = fileRevision || `${sizeBytes}:${response.headers.get("etag") ?? now}`;
    const scripts = parseThreadPageScripts(html);
    try {
      await writeThreadPageFile(ref, html);
    } catch {
      return "retry";
    }
    if (syncVersion !== startVersion) {
      void deleteThreadPageFile(ref);
      return "unchanged";
    }
    rememberHtml(key, html);

    const state =
      (await fetchThreadPageState(ref)) ??
      (existing !== null && !existing.missing ? existing.state : undefined);
    if (syncVersion !== startVersion) return "unchanged";
    await saveMeta({
      environmentId: ref.environmentId,
      threadId: ref.threadId,
      fileRevision: effectiveRevision,
      threadStamp: stamp,
      sizeBytes,
      missing: false,
      scripts,
      state,
      checkedAt: now,
      updatedAt: now,
    });
    void evictIfNeeded();
    return "synced";
  },
});

export function requestThreadPageSync(
  ref: ScopedThreadRef,
  options?: { readonly force?: boolean; readonly stamp?: string },
): void {
  scheduler.request(ref, options);
}

/** Preloads a cached thread page's HTML into memory before the reader opens it. */
export function warmCachedThreadPage(ref: ScopedThreadRef): void {
  void loadEntryFromDisk(ref);
}

/** Persists the latest interactive state revision received while viewing a thread page. */
export function saveCachedThreadPageState(ref: ScopedThreadRef, state: ThreadPageState): void {
  const key = scopedThreadKey(ref);
  const existing = metaByKey.get(key);
  if (existing === undefined || existing.missing) return;
  if (existing.state?.revision === state.revision) return;
  void saveMeta({ ...existing, state, checkedAt: Date.now() });
}

export function useCachedThreadPage(ref: ScopedThreadRef | null): {
  readonly entry: ThreadPageCacheEntry | null;
  readonly loaded: boolean;
} {
  const key = ref === null ? null : scopedThreadKey(ref);
  const entry = useSyncExternalStore(
    (listener) => (key === null ? () => {} : subscribe(key, listener)),
    () => (key === null ? null : getSnapshot(key)),
  );
  const envId = ref?.environmentId ?? null;
  const tId = ref?.threadId ?? null;
  const [loadedKey, setLoadedKey] = useState<string | null>(
    key !== null && loadedKeys.has(key) ? key : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the cached thread page metadata and HTML file from device storage when opening a thread page
  useEffect(() => {
    if (envId === null || tId === null || key === null || loadedKeys.has(key)) return;
    let cancelled = false;
    void loadEntryFromDisk({ environmentId: envId, threadId: tId }).then(() => {
      if (!cancelled) setLoadedKey(key);
    });
    return () => {
      cancelled = true;
    };
  }, [key, envId, tId]);

  return {
    entry,
    loaded: key !== null && (loadedKeys.has(key) || loadedKey === key),
  };
}

/** The state the device last had of a page, without loading the page itself. */
export function useCachedThreadPageState(ref: ScopedThreadRef): ThreadPageState | undefined {
  const key = scopedThreadKey(ref);
  return useSyncExternalStore(
    (listener) => subscribe(key, listener),
    () => metaByKey.get(key)?.state,
  );
}

export function clearThreadPageCacheMemory(environmentId?: EnvironmentId): void {
  syncVersion += 1;
  if (environmentId === undefined) {
    metaByKey.clear();
    htmlByKey.clear();
    loadedKeys.clear();
    snapshotByKey.clear();
    scheduler.clear();
    void clearAllThreadPageFiles();
    for (const listeners of listenersByKey.values()) {
      for (const listener of listeners) listener();
    }
    return;
  }
  for (const [key, meta] of metaByKey.entries()) {
    if (meta.environmentId !== environmentId) continue;
    metaByKey.delete(key);
    htmlByKey.delete(key);
    loadedKeys.delete(key);
    snapshotByKey.delete(key);
    const listeners = listenersByKey.get(key);
    if (listeners) for (const listener of listeners) listener();
  }
  scheduler.removeEnvironment(environmentId);
  void clearEnvironmentThreadPageFiles(environmentId);
}

/**
 * Keeps every enabled environment's thread pages synced onto the device alongside its threads,
 * running while the app is open or while Android background thread sync holds the environment.
 */
export function installThreadPageSync(
  runsInBackground: (environmentId: EnvironmentId) => boolean,
): () => void {
  const shellSubscriptions = new Map<EnvironmentId, () => void>();
  let enabled: ReadonlyArray<EnvironmentId> = [];

  const updatePaused = () => {
    const backgrounded = AppState.currentState === "background";
    const keepRunning = !backgrounded || enabled.some(runsInBackground);
    scheduler.setPaused(!keepRunning);
  };

  const syncShell = (environmentId: EnvironmentId) => {
    const state = appAtomRegistry.get(environmentShell.stateValueAtom(environmentId));
    const snapshot = Option.getOrUndefined(state.snapshot);
    const live = state.status === "live";
    const threads = (snapshot?.threads ?? []).map((thread) => toSyncThread(environmentId, thread));
    scheduler.setThreads(environmentId, threads, { live });
  };

  const reconcileEnvironments = () => {
    const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    enabled = catalog.isReady ? [...enabledEnvironmentIds(catalog)] : [];
    const wanted = new Set(enabled);
    for (const [environmentId, unsubscribe] of shellSubscriptions) {
      if (!wanted.has(environmentId)) {
        unsubscribe();
        shellSubscriptions.delete(environmentId);
        scheduler.removeEnvironment(environmentId);
      }
    }
    for (const environmentId of wanted) {
      if (shellSubscriptions.has(environmentId)) continue;
      const unsubscribe = appAtomRegistry.subscribe(
        environmentShell.stateValueAtom(environmentId),
        () => syncShell(environmentId),
      );
      shellSubscriptions.set(environmentId, unsubscribe);
      syncShell(environmentId);
    }
    updatePaused();
  };

  void ensureCatalogLoaded();
  const unsubscribeCatalog = appAtomRegistry.subscribe(
    environmentCatalog.catalogValueAtom,
    reconcileEnvironments,
  );
  const appStateSub = AppState.addEventListener("change", updatePaused);
  const unsubscribeSync = subscribeAndroidThreadSync(updatePaused);
  reconcileEnvironments();

  return () => {
    unsubscribeCatalog();
    appStateSub.remove();
    unsubscribeSync();
    for (const unsubscribe of shellSubscriptions.values()) unsubscribe();
    shellSubscriptions.clear();
  };
}
