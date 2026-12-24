// The page behind dictation on a phone. It shows nothing: it only stands between the app and the
// worker, which has the models. The app talks to it as to the studio, with message events.
import type { FromStepsPage, ToStepsPage } from "@t3tools/client-runtime/voice-input";
import source from "studio:worker";
import { connect } from "./native.ts";
import type { FromWorker, ToWorker } from "./worker.ts";

const { ReactNativeWebView: app } = window as unknown as {
  ReactNativeWebView: { postMessage(message: string): void };
};
const say = (message: FromStepsPage) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app's bridge takes no origin.
  app.postMessage(JSON.stringify(message));
};
const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
type Request = Extract<FromWorker, { op: "remote" }> | { op: "forget"; node: string };
const native = await connect();
const send = (message: Extract<ToWorker, { op: "remote" | "native" }>) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker takes no origin.
  worker.postMessage(message);
};
if (native) send({ op: "native", devices: [...native.devices] });
worker.onmessage = ({ data }: MessageEvent<FromStepsPage | Request>) => {
  if (data.op === "forget") return native?.close(data.node);
  if (data.op !== "remote") return say(data);
  const { node, model, device, feeds, options, id } = data;
  if (!native) return send({ op: "remote", id, error: "Native models unavailable" });
  native.onLoad = (_, got, total) => say({ op: "loading", key: node.split("/")[0]!, got, total });
  void native.run(node, model, device, feeds, options).then(
    (out) => send({ op: "remote", id, out }),
    (error: unknown) => send({ op: "remote", id, error: String(error) }),
  );
};
worker.onerror = (e) => say({ op: "broken", message: e.message });
window.addEventListener("message", ({ data }: MessageEvent<ToStepsPage>) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker takes no origin.
  worker.postMessage(data);
});
say({ op: "here" });
