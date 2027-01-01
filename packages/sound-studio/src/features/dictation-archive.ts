import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import { Player } from "../audio.ts";
import { freshId } from "../board.ts";
import { button, clock, fill, h, toast } from "../dom.ts";
import { buildSpeakerTrack, type PlayableTrack } from "../speaker-track.ts";
import type { SplitTrack } from "../split-recording.ts";
import type { Store } from "../store.ts";
import { SR } from "../types.ts";
import { decodeVoice } from "../voice-code.ts";
import type { FromWorker, ToWorker } from "../worker.ts";

const archive = "ארכיון קולות · הכתבה";
const small = (s: string) => h("small", {}, s);
let playing: HTMLButtonElement | undefined;
const player = new Player(() => {
  if (!player.playing && playing) {
    playing.textContent = "השמעה";
    playing = undefined;
  }
});

function play(track: PlayableTrack) {
  const control = button(
    "השמעה",
    "play",
    () => {
      const stop = playing === control;
      player.stop();
      if (stop) return;
      playing = control;
      control.textContent = "עצירה";
      const observer = new MutationObserver(() => {
        if (!control.isConnected && playing === control) player.stop();
      });
      observer.observe(document.body, { subtree: true, childList: true });
      void player
        .play(track)
        .catch(() => {
          if (playing === control) player.stop();
          toast("ההשמעה נכשלה");
        })
        .finally(() => observer.disconnect());
    },
    { class: "b" },
  );
  return control;
}

export function savedVoices(store: Store) {
  const list = h("div", { class: "story" });
  const load = async () => {
    const items = (await store.recordings()).filter((r) => r.pipeline === archive);
    fill(
      list,
      items.map((r) => {
        const remove = button(
          "מחיקה",
          "trash",
          async () => {
            if (!armed) {
              armed = true;
              remove.textContent = "לחיצה נוספת למחיקה";
              setTimeout(() => {
                armed = false;
                remove.textContent = "מחיקה";
              }, 4000);
              return;
            }
            remove.disabled = true;
            player.stop();
            try {
              await store.remove(r.id);
              await load();
            } catch {
              remove.disabled = false;
              toast("המחיקה נכשלה");
            }
          },
          { class: "b" },
        );
        let armed = false;
        return h(
          "div",
          {},
          small(r.name + " · " + clock(r.samples / SR)),
          h("div", { class: "actions" }, play(store.track(r.id, r.samples)), remove),
        );
      }),
      !items.length && small("עדיין אין קטעים שמורים במכשיר הזה"),
    );
  };
  const panel = h("details", {}, h("summary", {}, "ארכיון קולות במכשיר"), list);
  panel.ontoggle = () => {
    if (panel.open) void load().catch(() => toast("לא הצלחתי לקרוא את הארכיון"));
    else player.stop();
  };
  return panel;
}

export function trialPlayback(store: Store, samples: Float32Array, save = false) {
  const track: PlayableTrack = {
    id: freshId(),
    rate: SR,
    samples: samples.length,
    read: async (a, b) => samples.slice(a, b),
  };
  return h(
    "div",
    { class: "actions" },
    play(track),
    small(clock(samples.length / SR)),
    save && saveButton(store, track, "ניסיון הכתבה"),
  );
}

function row(store: Store, part: SplitTrack, save: boolean) {
  const { label, spans, audio } = part;
  const id = freshId();
  const track = buildSpeakerTrack(
    { id, samples: audio.length, rate: SR, read: async (a, b) => audio.slice(a, b) },
    spans,
    id,
  );
  return splitRow(store, track, label, save);
}
function saveButton(store: Store, track: PlayableTrack, label: string) {
  const id = freshId();
  const keep = button(
    "שמירה בארכיון",
    "check",
    async () => {
      keep.disabled = true;
      const saved = store.track(id);
      try {
        saved.append(await track.read(0, track.samples));
        await saved.flush();
        if (saved.failed) throw new Error("storage");
        const created = Date.now();
        await store.save({
          id,
          created,
          name: label + " · " + new Date(created).toLocaleString("he-IL"),
          samples: saved.samples,
          pipeline: archive,
        });
        keep.textContent = "נשמר במכשיר";
      } catch {
        await store.remove(id).catch(() => undefined);
        keep.disabled = false;
        toast("השמירה נכשלה");
      }
    },
    { class: "b", disabled: !store.lasting },
  );
  return keep;
}
function splitRow(store: Store, track: PlayableTrack, label: string, save: boolean) {
  return h(
    "div",
    {},
    h("strong", {}, label),
    small(" · " + (track.samples / SR).toFixed(1) + " שנ׳"),
    h("div", { class: "actions" }, play(track), save && saveButton(store, track, label)),
  );
}

/** Only trials with an explicit other-voices branch can offer a separation pass. */
export function trialArchive(
  store: Store,
  steps: SpeechSteps,
  samples: Float32Array,
  source: string,
) {
  const sink = steps.nodes.find(
    (n) => n.type === "other-voices" && steps.wires.some((w) => w.to === n.id),
  );
  if (!sink) return;
  const upstream = new Set([sink.id]);
  for (const id of upstream) for (const w of steps.wires) if (w.to === id) upstream.add(w.from);
  const check = steps.nodes.find((n) => n.type === "voiceprint" && upstream.has(n.id));
  const who = check?.params.who;
  const reference = typeof who === "string" ? steps.voices?.[who] : undefined;
  const mount = h("div", { class: "story" });
  let worker: Worker | undefined;
  const stop = () => {
    worker?.terminate();
    worker = undefined;
    player.stop();
  };
  const offer = (message?: string) => {
    fill(
      mount,
      small("ניתוח מקומי של ההקלטה לפני הסינון. ייתכן שיישמעו קולות נוספים גם אחרי הבידוד."),
      message && small(message),
      !reference || reference.word
        ? small("כדי לפצל צריך לבחור קול שמור במסלול.")
        : button("פיצול דוברים וחפיפות", "people", () => start(reference.sound), {
            class: "b main",
          }),
    );
  };
  const start = (sound: string) => {
    stop();
    const status = small("מכין את המודלים במכשיר"),
      ready = h("div", { class: "story" });
    let tracks = 0;
    const failed = (reason?: string) => {
      stop();
      offer(reason ? "הפיצול נעצר · " + reason : undefined);
      mount.prepend(ready);
    };
    const cancel = button("ביטול", "close", () => failed(), { class: "b" });
    fill(mount, ready, status, cancel);
    try {
      if (!status.isConnected) return;
      const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      try {
        worker = new Worker(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const current = worker;
      current.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (worker !== current) return;
        if (data.op === "failed") failed(data.message);
        if (data.op === "load")
          status.textContent = data.label + " · " + Math.round((100 * data.got) / data.total) + "%";
        if (data.op === "note") status.textContent = data.message;
        if (data.op === "split") {
          const part = data.part;
          if (!part) {
            current.terminate();
            worker = undefined;
            status.remove();
            cancel.remove();
            if (!tracks) ready.append(small("לא נמצא מספיק שמע לבידוד קול נוסף."));
          } else if ("track" in part) {
            tracks++;
            ready.append(row(store, part.track, true));
          } else {
            const spans = part.overlap;
            ready.append(
              small(
                spans.length
                  ? "זוהו קטעים עם דיבור בו־זמני. ההפרדה משוערת."
                  : "לא זוהה דיבור בו־זמני.",
              ),
            );
            if (spans.length)
              ready.append(
                row(store, { audio: samples.slice(), spans, label: "חפיפה · שמע מקורי" }, false),
              );
            if (!store.lasting) ready.append(small("בחלון הזה אפשר להאזין בלבד"));
          }
        }
      };
      current.onerror = (e) => {
        if (worker === current) failed(e.message);
      };
      current.postMessage(
        {
          op: "split",
          node: sink.id,
          voice: decodeVoice(sound),
          samples,
          threshold: Number(check?.params.threshold ?? 0.45),
        } satisfies ToWorker,
        [],
      );
    } catch (e) {
      failed(e instanceof Error ? e.message : "המודל לא זמין");
    }
  };
  offer();
  return { id: sink.id, mount, stop };
}
