import { App } from "./app.ts";
import { toast } from "./dom.ts";
import { OF_DEVICE, PIPES } from "./features/pipes.ts";
import { SOUND, soundFeature } from "./features/sound.ts";
import { report } from "./panel.ts";
import { pipeFeature } from "./pipe.ts";
import { Server } from "./server.ts";
import { thread } from "./features/thread.ts";
import { video } from "./features/video.ts";
import { Shell, type Elsewhere, type Feature, type Listed } from "./shell.ts";
import { Store } from "./store.ts";
import workerSource from "studio:worker";

const store = await Store.open(),
  { server, place } = await Server.meet(),
  /** A phone that just started takes seconds for this, so only Sound waits for it. */
  sound = !server || server.sound === "here" ? App.open(store) : undefined,
  /** The same feature in another window of the app. */
  elsewhere = ({ id, title, note, icon }: Listed, go: () => void) => ({
    id,
    title,
    note,
    icon,
    go,
  }),
  features: (Feature | Elsewhere)[] = [];
if (sound) features.push(soundFeature(sound, store, server));
else if (server?.sound === "window")
  features.push(elsewhere(SOUND, () => void server.ask("app.open", { to: "sound" })));
for (const pipe of [...PIPES, ...OF_DEVICE])
  if (server) {
    if (PIPES.includes(pipe) || server.has("aloud"))
      features.push(pipeFeature(pipe, server, store));
  }
if (server?.has("thread.save")) features.push(pipeFeature(thread, server, store));
if (server?.has("camera.takes")) features.push(pipeFeature(video, server, store));

const last = await store.get<string>("feature"),
  shell = new Shell(
    features,
    (id) => void store.set("feature", id),
    last ?? SOUND.id,
    workerSource,
    server,
  );
await (place ? shell.visit(place) : shell.open(last ?? SOUND.id)).catch((e: unknown) => {
  report(e);
  return shell.open("");
});
shell.start();
if (sound) {
  const app = await sound,
    first = shell.feature.id;
  // A recording that still runs on the phone is what the page was opened for.
  if (app.rejoins && !place && first === last) await shell.open(SOUND.id);
  // The recordings come back whichever feature is on screen.
  void app.recover().catch(report);
  if (app.cutOff)
    toast("הטלפון לא ענה, וההקלטה תיעצר אם העמוד ייסגר. סוגרים ופותחים את האולפן כדי לנסות שוב.");
  Object.assign(globalThis, { studio: app });
}
