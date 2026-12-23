import { App } from "./app.ts";
import { toast } from "./dom.ts";
import { soundFeature } from "./features/sound.ts";
import { report } from "./panel.ts";
import { Shell } from "./shell.ts";

const app = await App.open(),
  shell = new Shell([soundFeature(app)], (id) => void app.store.set("feature", id));
// A recording that still runs on the phone is what the page was opened for.
await shell.open((app.rejoins ? "sound" : await app.store.get<string>("feature")) ?? "sound");
shell.start();
// The recordings come back whichever feature is on screen.
void app.recover().catch(report);
if (app.cutOff)
  toast("הטלפון לא ענה, וההקלטה תיעצר אם העמוד ייסגר. סוגרים ופותחים את האולפן כדי לנסות שוב.");
Object.assign(globalThis, { studio: app });
