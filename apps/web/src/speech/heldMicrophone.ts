import type { MicrophoneSilenceEvent } from "@t3tools/client-runtime/voice-input/microphone-silence";

import { showSilentMicrophone } from "./silentMicrophoneNotice";

export const isMicrophoneEvent = (data: unknown): data is MicrophoneSilenceEvent =>
  data === "reopen" || data === "dead" || data === "back";

const isNamed = (error: unknown, name: string) =>
  error instanceof DOMException && error.name === name;

export type HeldMicrophone = ReturnType<typeof holdMicrophone>;

/**
 * The microphone of one recording. When the worklet hears no signal from it (`watchSilence`), it
 * is opened again or the person is told, as the worklet says. The recording goes on all the time,
 * so nothing that was said is lost.
 */
export function holdMicrophone(input: {
  readonly stream: MediaStream;
  /** Opens the chosen microphone, or the one that is preferred now. Released, it is aborted. */
  readonly open: (signal: AbortSignal, chosenId?: string) => Promise<MediaStream>;
  readonly onEnded: () => void;
}) {
  let stream: MediaStream | null = null;
  let graph: { readonly context: AudioContext; readonly node: AudioWorkletNode } | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  const ending = new AbortController();
  /** The microphone that was opened last, also when that failed. */
  let last: { deviceId?: string | undefined; label?: string } = {};
  let opening = false;
  let hideNotice: (() => void) | null = null;

  const hold = (next: MediaStream) => {
    stream = next;
    const track = next.getAudioTracks()[0];
    last = { deviceId: track?.getSettings().deviceId, label: track?.label ?? "" };
    const onEnded = () => {
      if (!ending.signal.aborted && stream === next) input.onEnded();
    };
    for (const track of next.getTracks()) {
      track.addEventListener("ended", onEnded, { once: true });
      // The recording that hears about it has to know this microphone first.
      if (track.readyState === "ended") queueMicrotask(onEnded);
    }
  };
  const listen = () => {
    if (!graph || !stream) return;
    source = graph.context.createMediaStreamSource(stream);
    source.connect(graph.node);
  };
  const letGo = () => {
    source?.disconnect();
    source = null;
    const old = stream;
    stream = null;
    old?.getTracks().forEach((track) => track.stop());
  };
  const unnotice = () => {
    hideNotice?.();
    hideNotice = null;
  };
  const notice = (permissionRefused: boolean) => {
    unnotice();
    hideNotice = showSilentMicrophone({
      silent: last,
      permissionRefused,
      onReopen: (chosenId) => void reopen(chosenId),
    });
  };
  const open = async (chosenId?: string) => {
    try {
      return await input.open(ending.signal, chosenId);
    } catch (error) {
      if (!isNamed(error, "NotReadableError")) throw error;
      // Some drivers let go of a microphone a moment after it was closed.
      await new Promise((resolve) => setTimeout(resolve, 300));
      ending.signal.throwIfAborted();
      return input.open(ending.signal, chosenId);
    }
  };
  const reopen = async (chosenId?: string) => {
    if (ending.signal.aborted || opening) return;
    opening = true;
    unnotice();
    // The browser shares an open microphone, so asking again without closing it returns the same dead one.
    letGo();
    const tell = (what: "reopened" | "switched" | "not-reopened") =>
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
      graph?.node.port.postMessage(what);
    try {
      const next = await open(chosenId);
      if (ending.signal.aborted) {
        next.getTracks().forEach((track) => track.stop());
        return;
      }
      hold(next);
      // Before its first sound, which would else count as the old microphone coming back.
      tell(chosenId ? "switched" : "reopened");
      listen();
    } catch (error) {
      if (ending.signal.aborted) return;
      letGo();
      tell("not-reopened");
      if (chosenId) last = { deviceId: chosenId };
      notice(isNamed(error, "NotAllowedError"));
    } finally {
      opening = false;
    }
  };

  hold(input.stream);
  return {
    connect(context: AudioContext, node: AudioWorkletNode) {
      graph = { context, node };
      listen();
    },
    handle(event: MicrophoneSilenceEvent) {
      if (ending.signal.aborted) return;
      if (event === "reopen") void reopen();
      if (event === "back") unnotice();
      if (event === "dead") notice(false);
    },
    release() {
      ending.abort();
      unnotice();
      letGo();
      graph = null;
    },
  };
}
