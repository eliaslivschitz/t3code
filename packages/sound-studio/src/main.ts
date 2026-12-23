import { App } from "./app.ts";
import { toast } from "./dom.ts";
import { PIPES } from "./features/pipes.ts";
import { SOUND, soundFeature } from "./features/sound.ts";
import { onPhone } from "./host.ts";
import { report } from "./panel.ts";
import { pipeFeature } from "./pipe.ts";
import { Server } from "./server.ts";
import { Shell, type Elsewhere, type Feature, type Listed } from "./shell.ts";
import { Store } from "./store.ts";

const store = await Store.open(),
  { server, place } = await Server.meet(await store.get<string>("env")),
  app = !server || server.sound === "here" ? await App.open(store) : undefined,
  /** The same feature in another window of the app. */
  elsewhere = ({ id, title, note, icon }: Listed, go: () => void) => ({
    id,
    title,
    note,
    icon,
    go,
  }),
  features: (Feature | Elsewhere)[] = [];
if (app) features.push(soundFeature(app));
else if (server?.sound === "window")
  features.push(elsewhere(SOUND, () => void server.ask("app.open", { to: "sound" })));
for (const pipe of PIPES)
  if (server) features.push(pipeFeature(pipe, server, store));
  // Sound has this window for itself, and the rest is in the one next to it.
  else if (onPhone)
    features.push(elsewhere(pipe, () => (location.href = `t3code://studio/${pipe.id}`)));

const shell = new Shell(features, (id) => void store.set("feature", id), server);
if (server) server.onChosen = (env) => void store.set("env", env);
// A recording that still runs on the phone is what the page was opened for.
await (
  place
    ? shell.visit(place)
    : shell.open(app?.rejoins ? "sound" : ((await store.get<string>("feature")) ?? "sound"))
).catch((e: unknown) => {
  report(e);
  return shell.open("");
});
shell.start();
// The recordings come back whichever feature is on screen.
void app?.recover().catch(report);
if (app?.cutOff)
  toast("הטלפון לא ענה, וההקלטה תיעצר אם העמוד ייסגר. סוגרים ופותחים את האולפן כדי לנסות שוב.");
Object.assign(globalThis, { studio: app, studioBack: () => shell.back() });
