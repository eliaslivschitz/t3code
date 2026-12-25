import type { VoiceDraftSnapshot, VoiceInputPhase, VoiceInputState } from "./controller.ts";

const prefix = "floating:";

export function isFloatingDictation(ownerKey: string | null | undefined) {
  return ownerKey?.startsWith(prefix) === true;
}

type Selection = VoiceDraftSnapshot["selection"];

type FloatingTarget = {
  readonly ownerKey: string;
  readonly label: string;
  readonly recordingHandler: null;
  readonly readDraft: () => VoiceDraftSnapshot | null;
  readonly readText: () => string | null;
  readonly readSelection: () => Selection;
  readonly readResetGeneration: () => number;
  readonly previewDraft: (value: string) => void;
  readonly commitDraft: (value: string, selection: Selection) => void;
};

type Session = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => { state: VoiceInputState; ownerKey: string | null };
  readonly start: (target: FloatingTarget) => Promise<void>;
  readonly stop: () => void;
  readonly cancel: (owner: string) => void;
  readonly release?: (owner: string) => void;
};

export function createFloatingDictation(options: {
  readonly session: () => Session | null;
  readonly describe: (state: VoiceInputState) => string;
  readonly update: (id: string, phase: VoiceInputPhase | "draft", value: string) => void;
}) {
  let active: { id: string; stop: () => void; cancel: () => void } | null = null;

  function start(id: string) {
    if (active?.id === id) return;
    const session = active ? null : options.session();
    if (!session || session.getSnapshot().state.phase !== "idle") {
      options.update(id, "error", "");
      return;
    }
    // Only the dictated fragment enters the pipeline. Android owns the selection and surrounding text.
    const ownerKey = prefix + id;
    let text = "";
    let selection: Selection = { start: 0, end: 0 };
    let phase: VoiceInputPhase = "idle";
    const current = () => active?.id === id;
    const previewDraft = (value: string) => {
      if (current() && phase === "recording") options.update(id, "draft", value);
    };
    const finish = (result: "idle" | "error" | "cancel", value: string) => {
      if (!current()) return;
      unsubscribe();
      active = null;
      text = "";
      if (result !== "idle") session.cancel(ownerKey);
      session.release?.(ownerKey);
      if (result !== "cancel") options.update(id, result, value);
    };
    const sync = () => {
      const snapshot = session.getSnapshot();
      const state = snapshot.state;
      if (state.phase === "idle") {
        if (phase === "idle") return;
        const final = phase === "transcribing" || phase === "post-processing";
        finish("idle", final ? text : "");
      } else if (snapshot.ownerKey !== ownerKey) {
        finish("idle", "");
      } else if (state.phase === "error") {
        finish("error", options.describe(state));
      } else if (state.phase !== phase) {
        phase = state.phase;
        options.update(id, phase, options.describe(state));
      }
    };
    const unsubscribe = session.subscribe(sync);
    active = {
      id,
      stop: () => {
        if (phase === "recording") session.stop();
      },
      cancel: () => finish("cancel", ""),
    };
    void session
      .start({
        ownerKey,
        label: "T3",
        recordingHandler: null,
        readDraft: () => (current() ? { ownerKey, text, selection } : null),
        readText: () => (current() ? text : null),
        readSelection: () => selection,
        readResetGeneration: () => (current() ? 0 : 1),
        previewDraft,
        commitDraft(value, next) {
          if (!current()) return;
          text = value;
          selection = next;
          previewDraft(value);
        },
      })
      .then(
        () => {
          if (current() && phase === "idle") finish("error", "");
        },
        () => finish("error", ""),
      );
  }

  return {
    receive(id: string, action: string) {
      if (action === "start") start(id);
      else if (active?.id === id) {
        if (action === "stop") active.stop();
        if (action === "cancel") active.cancel();
      }
    },
    dispose: () => active?.cancel(),
  };
}
