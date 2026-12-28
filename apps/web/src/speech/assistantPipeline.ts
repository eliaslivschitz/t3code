import {
  assistantInput,
  createAssistantPipelines,
  encodePcm16Base64,
  openStepsPageStream,
  type StepsPageStreamInput,
  type FromStepsPage,
  type ToStepsPage,
} from "@t3tools/client-runtime/voice-input";

export const webAssistantPipelines = createAssistantPipelines({
  getItemSync: (key) => window.localStorage.getItem(key),
  setItemSync: (key, value) => window.localStorage.setItem(key, value),
  removeItemSync: (key) => window.localStorage.removeItem(key),
});

export const openWebAssistantInput = assistantInput(openLocalSpeechPage);

export function openLocalSpeechPage(
  input: Pick<
    StepsPageStreamInput,
    "steps" | "signal" | "previewAudio" | "assistant" | "onUpdate" | "onError"
  >,
) {
  const { signal } = input;
  const page = document.createElement("iframe");
  page.hidden = true;
  const pending: ToStepsPage[] = [];
  let ready = false;
  const post = (message: ToStepsPage) => {
    if (ready) page.contentWindow?.postMessage(message, window.origin);
    else pending.push(message);
  };
  const { stream, receive, fail } = openStepsPageStream({
    ...input,
    key: "assistant",
    post,
    encodeBase64: encodePcm16Base64,
    rewrite: async ({ text }) => {
      if (input.previewAudio) return text;
      throw new Error("Unavailable assistant step");
    },
    onQuietLimit: () => {},
    onLoading: () => {},
    onProblem: () => {},
  });
  const timeout = window.setTimeout(() => fail(new Error("Assistant worker unavailable")), 30_000);
  signal.addEventListener(
    "abort",
    () => {
      window.clearTimeout(timeout);
      page.remove();
      pending.length = 0;
    },
    { once: true },
  );
  window.addEventListener(
    "message",
    (event: MessageEvent<FromStepsPage>) => {
      if (
        !page.contentWindow ||
        event.source !== page.contentWindow ||
        event.origin !== window.origin
      )
        return;
      const message = event.data;
      if (message.op === "broken") return fail(new Error(message.message));
      if (message.op !== "here") return receive(message);
      if (ready) return fail(new Error("Assistant worker restarted"));
      window.clearTimeout(timeout);
      ready = true;
      for (const next of pending.splice(0)) post(next);
    },
    { signal },
  );
  void import("../../../../packages/shared/assets/sound-dictation.html?raw").then(
    ({ default: html }) => {
      if (signal.aborted) return;
      page.srcdoc = html;
      document.body.append(page);
    },
    (error: unknown) => fail(error instanceof Error ? error : new Error(String(error))),
  );
  return stream;
}
