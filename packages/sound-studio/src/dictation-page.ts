// The page behind dictation on a phone. It shows nothing: it only stands between the app and the
// worker, which has the models. The app talks to it as to the studio, with message events.
import type { FromStepsPage, ToStepsPage } from "@t3tools/client-runtime/voice-input";
import source from "studio:worker";

const { ReactNativeWebView: app } = window as unknown as {
  ReactNativeWebView: { postMessage(message: string): void };
};
const say = (message: FromStepsPage) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app's bridge takes no origin.
  app.postMessage(JSON.stringify(message));
};
const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
worker.onmessage = ({ data }: MessageEvent<FromStepsPage>) => say(data);
worker.onerror = (e) => say({ op: "broken", message: e.message });
window.addEventListener("message", ({ data }: MessageEvent<ToStepsPage>) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker takes no origin.
  worker.postMessage(data);
});
say({ op: "here" });
