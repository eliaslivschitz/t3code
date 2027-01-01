// The page behind dictation and assistant calls, between the app and the worker with the models.
import type { FromStepsPage, ToStepsPage } from "@t3tools/client-runtime/voice-input";
import source from "studio:worker";
import { connect, ranOf } from "./native.ts";
import type { PowerMessage } from "./perf.ts";
import { readPower } from "./power.ts";
import type { FromWorker, ToWorker } from "./worker.ts";

const { ReactNativeWebView: app } = window as unknown as {
  ReactNativeWebView?: { postMessage(message: string): void };
};
const say = (message: FromStepsPage) => {
  if (!app) {
    // The embedded srcdoc page inherits the parent origin, even though its URL is about:srcdoc.
    if (window.parent !== window) window.parent.postMessage(message, window.origin);
    return;
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app's bridge takes no origin.
  app.postMessage(JSON.stringify(message));
};
const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
type Request = Extract<FromWorker, { op: "remote" | "tinyasr" }> | { op: "forget"; node: string };
const native = await connect();
const send = (message: Extract<ToWorker, { op: "remote" | "native" }> | PowerMessage) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker takes no origin.
  worker.postMessage(message);
};
if (native) {
  const tell = () =>
    send({ op: "native", devices: [...native.devices], tinyasr: !!native.tinyasr });
  native.onDevices = tell;
  tell();
}
worker.onmessage = ({ data }: MessageEvent<FromStepsPage | Request>) => {
  if (data.op === "forget") return native?.close(data.node);
  if (data.op !== "remote" && data.op !== "tinyasr") return say(data);
  const { node, id } = data;
  if (!native) return send({ op: "remote", id, error: "Native models unavailable" });
  const loading = (_: string, got: number, total: number) =>
    say({ op: "loading", key: node.split("/")[0]!, got, total });
  if (data.op === "tinyasr") {
    void native.tinyasr!.run(node, data.ask, loading).then(
      (heard) => send({ op: "remote", id, heard }),
      (error: unknown) => send({ op: "remote", id, error: String(error) }),
    );
    return;
  }
  const { model, device, feeds, options } = data;
  native.onLoad = loading;
  void native.run(node, model, device, feeds, options).then(
    (out) => send({ op: "remote", id, out, ran: ranOf.get(out) }),
    (error: unknown) => send({ op: "remote", id, error: String(error) }),
  );
};
worker.onerror = (e) => say({ op: "broken", message: e.message });
window.addEventListener("message", ({ data, source, origin }: MessageEvent<ToStepsPage>) => {
  if (!app && (window.parent === window || source !== window.parent || origin !== window.origin))
    return;
  if (!data || typeof data.op !== "string") return;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker takes no origin.
  worker.postMessage(data);
  // Heat and battery as the dictation begins and ends, without holding its words for the answer.
  if (data.op === "open" || data.op === "finish")
    void readPower(native).then((reading) => reading && send({ op: "power", reading }));
});
say({ op: "here" });
