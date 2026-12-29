import { BackgroundActivity } from "@t3tools/client-runtime/rpc";
import type { ClientActivityReportInput } from "@t3tools/contracts/background";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { isPageInView, subscribePageInView } from "./documentActivity";
import { randomUUID } from "./utils";

const CLIENT_ID_STORAGE_KEY = "t3.backgroundActivity.clientId";
// As long as the lease a report grants.
const RECENT_INTERACTION_WINDOW_MS = 120_000;

function getClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing) return existing;
    const next = randomUUID();
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, next);
    return next;
  } catch {
    return "ephemeral-browser-client";
  }
}

function resolveClientKind(): ClientActivityReportInput["clientKind"] {
  return window.desktopBridge ? "desktop-renderer" : "web";
}

function wasRecentlyInteracted(lastInteractionAtMs: number, observedAtMs: number): boolean {
  return (
    lastInteractionAtMs <= observedAtMs &&
    observedAtMs - lastInteractionAtMs <= RECENT_INTERACTION_WINDOW_MS
  );
}

const activity = BackgroundActivity.makeActivityReporter(
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    let lastInteractionAtMs = clock.currentTimeMillisUnsafe();
    const session: BackgroundActivity.ActivitySession<never> = {
      // Read for every payload, so cleared storage gets a new id without a reload.
      loadClientId: Effect.succeed(getClientId),
      inView: () => isPageInView(window),
      // Hidden tabs keep renewing so server leases stay active.
      renewsOutOfView: true,
      read: (observedAtMs) => ({
        clientKind: resolveClientKind(),
        visible: isPageInView(window),
        focused: document.hasFocus(),
        recentlyInteracted: wasRecentlyInteracted(lastInteractionAtMs, observedAtMs),
        appState: isPageInView(window) ? "active" : "background",
      }),
      subscribe: (events) => {
        const handleVisibilityChange = () => {
          if (!isPageInView(window)) {
            events.cancelRetries();
          }
          events.changed();
        };
        const recordInteraction = () => {
          const observedAtMs = clock.currentTimeMillisUnsafe();
          const wasRecent = wasRecentlyInteracted(lastInteractionAtMs, observedAtMs);
          lastInteractionAtMs = observedAtMs;
          if (!wasRecent) {
            events.changed();
          }
        };
        const passiveListenerOptions = { passive: true } as const;
        const stopWatchingView = subscribePageInView(handleVisibilityChange, window);
        window.addEventListener("focus", events.changed);
        window.addEventListener("blur", events.changed);
        window.addEventListener("online", events.reconnected);
        window.addEventListener("pointermove", recordInteraction);
        window.addEventListener("keydown", recordInteraction);
        window.addEventListener("wheel", recordInteraction, passiveListenerOptions);
        window.addEventListener("touchstart", recordInteraction, passiveListenerOptions);
        return () => {
          stopWatchingView();
          window.removeEventListener("focus", events.changed);
          window.removeEventListener("blur", events.changed);
          window.removeEventListener("online", events.reconnected);
          window.removeEventListener("pointermove", recordInteraction);
          window.removeEventListener("keydown", recordInteraction);
          window.removeEventListener("wheel", recordInteraction);
          window.removeEventListener("touchstart", recordInteraction);
        };
      },
      traceName: "BackgroundActivityReporter",
      reportSpanName: "web.backgroundActivity.report",
    };
    return session;
  }),
);

export const observeBackgroundActivitySubscription = activity.observeSubscription;

export function retainedBackgroundScopes(environmentId: EnvironmentId) {
  return activity.retainedScopes(environmentId);
}

export const layerObserver = activity.layerObserver;

export const layer = Layer.unwrap(
  Effect.sync(() =>
    typeof window === "undefined" || typeof document === "undefined"
      ? Layer.empty
      : activity.layerReporter,
  ),
);
