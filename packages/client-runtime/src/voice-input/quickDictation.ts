import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { msg, type M } from "gt-i18n";

import { errorDisplayMessage, translatableMessage, type Marked } from "../errors/translatable.ts";
import type { AssistantSourceThread } from "./assistantCall.ts";
import { resolveVoiceInputState, type VoiceInputState } from "./controller.ts";

/** How long a New thread or Assistant button is held before it starts to dictate. */
export const QUICK_DICTATION_HOLD_MS = 500;

export type QuickDictationIntent =
  | { readonly kind: "new-thread"; readonly projectRef?: ScopedProjectRef | undefined }
  | { readonly kind: "assistant"; readonly sourceThread?: AssistantSourceThread | undefined };

export type QuickDictationPhase =
  | "idle"
  | "preparing"
  | "recording"
  | "processing"
  | "ready"
  | "sending"
  | "error";

/** Where the words go, frozen when the hold is recognized. Later navigation never changes it. */
export type QuickDictationDestination = {
  readonly kind: QuickDictationIntent["kind"];
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** The assistant's thread, or the id the new thread gets when it is sent. */
  readonly threadId: ThreadId;
  readonly projectTitle: string;
  /** True when targeting a project's development assistant instead of the global inbox. */
  readonly projectAssistant?: boolean | undefined;
  /** True when sending must create and link the project's development assistant thread first. */
  readonly createsAssistantThread?: boolean | undefined;
  /** The open thread from which the user triggered this project assistant message. */
  readonly sourceThread?: AssistantSourceThread | undefined;
};

/** Kept for every retry, so a send whose answer was lost cannot start a second thread. */
export type QuickDictationDelivery = QuickDictationDestination & {
  readonly ownerKey: string;
  readonly messageId: string;
  readonly commandId: string;
  readonly createdAt: string;
};

export type QuickDictationRefusal =
  | "busy"
  | "dictation-unavailable"
  | "assistant-unavailable"
  | "assistant-disconnected"
  | "project-unavailable";

export type QuickDictationError =
  | { readonly reason: "audio-unsupported" }
  | { readonly reason: "capture"; readonly state: VoiceInputState }
  | { readonly reason: "delivery"; readonly cause: unknown };

export type QuickDictationSnapshot = {
  readonly phase: QuickDictationPhase;
  readonly delivery: QuickDictationDelivery | null;
  readonly audio: boolean;
  /** How long the finished recording is, for a draft that holds audio and no words. */
  readonly durationSeconds: number;
  /** Send was pressed and waits for the last words. */
  readonly sendRequested: boolean;
  readonly error: QuickDictationError | null;
  /** The last message sent, until its note is dismissed. */
  readonly sent: QuickDictationDelivery | null;
};

export type QuickDictationDependencies = {
  readonly resolve: (
    intent: QuickDictationIntent,
  ) => QuickDictationDestination | QuickDictationRefusal;
  readonly newDelivery: () => Pick<QuickDictationDelivery, "messageId" | "commandId" | "createdAt">;
  /** Allocates a draft that holds only this recording and returns its key. */
  readonly openDraft: (destination: QuickDictationDestination) => string;
  readonly hasContent: (delivery: QuickDictationDelivery) => boolean;
  readonly discardDraft: (delivery: QuickDictationDelivery) => void;
  /** Leaves an unsent recording where the user can find it. */
  readonly keepDraft: (delivery: QuickDictationDelivery) => void;
  readonly review: (delivery: QuickDictationDelivery) => void;
  /** Hands the draft to the client's send path. Repeating it with the same ids must be safe. */
  readonly deliver: (delivery: QuickDictationDelivery) => Promise<void>;
  /** Optionally intercepts Send before deliver; return "hold" to keep the draft open for review. */
  readonly beforeDeliver?:
    | ((delivery: QuickDictationDelivery) => Promise<"proceed" | "hold">)
    | undefined;
  /** Called when a draft leaves the pill via cancel or review. */
  readonly onRelease?: ((delivery: QuickDictationDelivery) => void) | undefined;
  readonly delivered: (delivery: QuickDictationDelivery) => void;
  /** Set when deliver submits a new thread itself instead of opening its composer. */
  readonly announcesNewThread?: boolean | undefined;
  readonly capture: {
    /** True while a call or any recording uses audio. */
    readonly isBusy: () => boolean;
    readonly resolveMode: (
      delivery: QuickDictationDelivery,
    ) => "text" | "audio" | "audio-unsupported" | Promise<"text" | "audio" | "audio-unsupported">;
    readonly start: (delivery: QuickDictationDelivery, audio: boolean) => Promise<void>;
    /** The state of this owner's recording; idle once the recorder has moved on. */
    readonly getState: (ownerKey: string) => VoiceInputState;
    readonly getElapsedSeconds: () => number;
    /** False once the recorder dropped a queued send, as it does when the app is left. */
    readonly isSendQueued: (ownerKey: string) => boolean;
    /** Reports the recorder's changes and the draft's. */
    readonly subscribe: (listener: () => void) => () => void;
    readonly stop: (ownerKey: string) => void;
    readonly cancel: (ownerKey: string) => void;
    /** Finishes the recording, then calls `send` once, only after its words reached the draft. */
    readonly queueSend: (ownerKey: string, send: () => void) => boolean;
  };
};

const IDLE: QuickDictationSnapshot = {
  phase: "idle",
  delivery: null,
  audio: false,
  durationSeconds: 0,
  sendRequested: false,
  error: null,
  sent: null,
};

const captureUnavailable = (cause?: unknown): QuickDictationError => ({
  reason: "capture",
  state: {
    phase: "error",
    error: cause instanceof Error ? cause.message : null,
    errorAction: cause instanceof Error && "needsVoiceSettings" in cause ? "settings" : "retry",
    errorCode: "unavailable",
  },
});

const capturePhase = {
  preparing: "preparing",
  recording: "recording",
  transcribing: "processing",
  "post-processing": "processing",
} as const;

/**
 * A recording started by holding New thread or Assistant. It drives the client's one recorder and
 * its ordinary send path; only the user's Send submits it.
 */
export function createQuickDictation(dependencies: QuickDictationDependencies) {
  const { capture } = dependencies;
  const listeners = new Set<() => void>();
  let snapshot = IDLE;
  let run: { readonly delivery: QuickDictationDelivery; capturing: boolean } | null = null;
  let unsubscribe: (() => void) | null = null;

  const publish = (next: QuickDictationSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const release = () => {
    unsubscribe?.();
    unsubscribe = null;
    run = null;
  };

  const sync = () => {
    const active = run;
    if (!active) return;
    const { delivery } = active;
    const state = capture.getState(delivery.ownerKey);
    if (state.phase === "error") {
      active.capturing = false;
      if (snapshot.error?.reason === "capture" && snapshot.error.state === state) return;
      publish({
        ...snapshot,
        phase: "error",
        sendRequested: false,
        error: { reason: "capture", state },
      });
      return;
    }
    if (state.phase !== "idle") {
      active.capturing = true;
      const phase = capturePhase[state.phase];
      const sendRequested = snapshot.sendRequested && capture.isSendQueued(delivery.ownerKey);
      const durationSeconds =
        phase === "processing" && snapshot.phase === "recording"
          ? capture.getElapsedSeconds()
          : snapshot.durationSeconds;
      if (
        phase !== snapshot.phase ||
        sendRequested !== snapshot.sendRequested ||
        snapshot.error !== null
      )
        publish({ ...snapshot, phase, sendRequested, durationSeconds, error: null });
      return;
    }
    if (snapshot.phase === "ready" && !dependencies.hasContent(delivery)) {
      // Its own composer sent or emptied the draft and goes on owning it.
      release();
      publish(IDLE);
      return;
    }
    const dismissed = snapshot.phase === "error" && snapshot.error?.reason === "capture";
    if (!active.capturing && !dismissed) return;
    active.capturing = false;
    if (dependencies.hasContent(delivery)) {
      publish({ ...snapshot, phase: "ready", sendRequested: false, error: null });
      return;
    }
    // Cancelled elsewhere, such as a changed microphone destination, or nothing was said.
    release();
    dependencies.discardDraft(delivery);
    publish(IDLE);
  };

  const startCapture = async (audio: boolean) => {
    const active = run;
    if (!active) return;
    publish({ ...snapshot, phase: "preparing", audio, sendRequested: false, error: null });
    try {
      await capture.start(active.delivery, audio);
    } catch (cause) {
      if (run === active)
        publish({
          ...snapshot,
          phase: "error",
          error: captureUnavailable(cause),
        });
      return;
    }
    // A recorder that refuses to start stays idle and says nothing.
    if (run === active && !active.capturing && snapshot.phase === "preparing") {
      publish({ ...snapshot, phase: "error", error: captureUnavailable() });
    }
  };

  const prepare = async () => {
    const active = run;
    if (!active) return;
    publish({ ...snapshot, phase: "preparing", error: null });
    let mode;
    try {
      mode = await capture.resolveMode(active.delivery);
    } catch (cause) {
      if (run === active)
        publish({
          ...snapshot,
          phase: "error",
          error: captureUnavailable(cause),
        });
      return;
    }
    if (run !== active) return;
    if (mode === "audio-unsupported") {
      publish({ ...snapshot, phase: "error", audio: true, error: { reason: "audio-unsupported" } });
      return;
    }
    await startCapture(mode === "audio");
  };

  const deliver = async (active: NonNullable<typeof run>) => {
    if (run !== active || snapshot.phase === "sending") return;
    // The draft was sent or discarded from its own composer while it waited here.
    if (!dependencies.hasContent(active.delivery)) {
      release();
      dependencies.discardDraft(active.delivery);
      publish(IDLE);
      return;
    }
    publish({ ...snapshot, phase: "sending", sendRequested: false, error: null });
    if (dependencies.beforeDeliver) {
      let decision: "proceed" | "hold";
      try {
        decision = await dependencies.beforeDeliver(active.delivery);
      } catch (cause) {
        if (run === active)
          publish({ ...snapshot, phase: "error", error: { reason: "delivery", cause } });
        return;
      }
      if (run !== active) return;
      if (decision === "hold") {
        publish({ ...snapshot, phase: "ready", sendRequested: false, error: null });
        return;
      }
    }
    try {
      await dependencies.deliver(active.delivery);
    } catch (cause) {
      if (run === active)
        publish({ ...snapshot, phase: "error", error: { reason: "delivery", cause } });
      return;
    }
    if (run !== active) return;
    release();
    publish(
      active.delivery.kind === "assistant" || dependencies.announcesNewThread
        ? { ...IDLE, sent: active.delivery }
        : IDLE,
    );
    dependencies.delivered(active.delivery);
  };

  const quickDictation = {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Starts a recording, or says why it cannot. A recording that waits unsent stays a draft. */
    start(intent: QuickDictationIntent): QuickDictationRefusal | null {
      if ((run && snapshot.phase !== "ready" && snapshot.phase !== "error") || capture.isBusy())
        return "busy";
      const destination = dependencies.resolve(intent);
      if (typeof destination === "string") return destination;
      if (run) {
        const { delivery } = run;
        release();
        capture.cancel(delivery.ownerKey);
        if (dependencies.hasContent(delivery)) dependencies.keepDraft(delivery);
        else dependencies.discardDraft(delivery);
      }
      const delivery = {
        ...destination,
        ...dependencies.newDelivery(),
        ownerKey: dependencies.openDraft(destination),
      };
      run = { delivery, capturing: false };
      publish({ ...IDLE, phase: "preparing", delivery });
      unsubscribe = capture.subscribe(sync);
      void prepare();
      return null;
    },
    /** Records words after raw audio turned out not to fit the model. The setting stays. */
    recordText() {
      if (snapshot.error?.reason === "audio-unsupported") void startCapture(false);
    },
    stop() {
      if (run && snapshot.phase === "recording") capture.stop(run.delivery.ownerKey);
    },
    send() {
      const active = run;
      if (!active) return;
      if (snapshot.phase === "ready") {
        void deliver(active);
        return;
      }
      if (
        (snapshot.phase === "recording" || snapshot.phase === "processing") &&
        !snapshot.sendRequested
      ) {
        const queued = capture.queueSend(active.delivery.ownerKey, () => void deliver(active));
        // Stopping publishes the next phase before this returns.
        const { phase } = quickDictation.getSnapshot();
        if (queued && (phase === "recording" || phase === "processing"))
          publish({ ...snapshot, sendRequested: true });
      }
    },
    retry() {
      const active = run;
      if (!active || snapshot.phase !== "error") return;
      if (snapshot.error?.reason === "delivery" && dependencies.hasContent(active.delivery))
        void deliver(active);
      else void prepare();
    },
    /** Discards only this recording. A send in progress can no longer be taken back. */
    cancel() {
      const active = run;
      if (!active || snapshot.phase === "sending") return;
      release();
      capture.cancel(active.delivery.ownerKey);
      dependencies.onRelease?.(active.delivery);
      dependencies.discardDraft(active.delivery);
      publish(IDLE);
    },
    review() {
      const active = run;
      if (!active || (snapshot.phase !== "ready" && snapshot.phase !== "error")) return;
      release();
      capture.cancel(active.delivery.ownerKey);
      dependencies.onRelease?.(active.delivery);
      publish(IDLE);
      dependencies.review(active.delivery);
    },
    dismissSent() {
      if (snapshot.sent) publish({ ...snapshot, sent: null });
    },
    /** Completes a held draft after an external router (such as Magic Composer) delivered it. */
    finishDelivered(
      ownerKey: string,
      override?: Partial<
        Pick<QuickDictationDestination, "environmentId" | "projectId" | "threadId" | "projectTitle">
      >,
    ) {
      const active = run;
      if (!active || active.delivery.ownerKey !== ownerKey) return;
      const sent = override ? { ...active.delivery, ...override } : active.delivery;
      release();
      dependencies.discardDraft(active.delivery);
      publish(
        sent.kind === "assistant" || dependencies.announcesNewThread ? { ...IDLE, sent } : IDLE,
      );
      dependencies.delivered(sent);
    },
  };
  return quickDictation;
}

export type QuickDictation = ReturnType<typeof createQuickDictation>;

/** An error a client's recorder or send path throws, shown as it is written here. */
export function quickDictationFailure(
  text: Marked,
  options?: { readonly needsVoiceSettings: true },
): Error {
  const { message, i18nMessage } = translatableMessage(text);
  return Object.assign(new Error(message), { i18nMessage, ...options });
}

export function quickDictationDestinationText(
  destination: Pick<QuickDictationDestination, "kind" | "projectTitle" | "projectAssistant">,
  m: M,
): string {
  if (destination.kind === "assistant") {
    return destination.projectAssistant
      ? m(msg`Dev Assistant · ${{ project: destination.projectTitle }}`)
      : m(msg("Assistant"));
  }
  return m(msg`New thread · ${{ project: destination.projectTitle }}`);
}

export function quickDictationRefusalText(refusal: QuickDictationRefusal, m: M): string {
  switch (refusal) {
    case "busy":
      return m(msg("Another call or recording is using audio. Try again when it ends."));
    case "dictation-unavailable":
      return m(msg("Dictation is unavailable. Check it in Voice settings."));
    case "assistant-unavailable":
      return m(msg("The assistant thread is unavailable. Check your connection and try again."));
    case "assistant-disconnected":
      return m(msg("Connect to the assistant server with permission to send messages."));
    case "project-unavailable":
      return m(msg("No project is available. Connect to a computer and try again."));
  }
}

/** What the recording is doing, or what went wrong with it. */
export function quickDictationStatusText(snapshot: QuickDictationSnapshot, m: M): string | null {
  switch (snapshot.phase) {
    case "idle":
      return snapshot.sent
        ? snapshot.sent.kind === "new-thread"
          ? m(msg`Started in ${{ project: snapshot.sent.projectTitle }}`)
          : snapshot.sent.projectAssistant
            ? m(msg`Sent to ${{ project: snapshot.sent.projectTitle }}`)
            : m(msg("Sent to Assistant"))
        : null;
    case "preparing":
      return m(msg("Starting…"));
    case "recording":
      return m(msg({ context: "voice input status" })`Recording`);
    case "processing":
      return snapshot.audio ? m(msg("Saving…")) : m(msg("Transcribing…"));
    case "ready":
      return snapshot.audio
        ? m(msg("Audio recording"))
        : m(msg({ context: "a dictated message waits for Send" })`Ready to send`);
    case "sending":
      return m(msg("Sending…"));
    case "error": {
      const { error } = snapshot;
      if (error?.reason === "audio-unsupported")
        return m(msg("This model can’t take an audio recording."));
      if (error?.reason === "delivery")
        return errorDisplayMessage(error.cause, m) ?? m(msg("The message could not be sent."));
      return (
        (error?.reason === "capture" ? resolveVoiceInputState(error.state, m).error : null) ??
        m(msg("Recording could not start."))
      );
    }
  }
}

export const quickDictationTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
