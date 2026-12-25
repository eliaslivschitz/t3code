import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { button, clock, complain, count, fill, h, iconButton, megabytes } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run, Values } from "../pipe.ts";
import { at, CONTENT, STEPS, type Step } from "./camera-steps.ts";

/** A video, and the computer that has it. */
type Take = StudioTopics["camera.takes"]["data"][number] & { readonly env: string };
type Say = Run["says"] extends ReadonlyMap<string, infer S> ? S : never;

const LIMIT = 30,
  WHEN = new Intl.DateTimeFormat("he", {
    day: "numeric",
    month: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }),
  STATUS: Readonly<Record<Take["status"], string>> = {
    waiting: "מחכה",
    queued: "מחכה בתור",
    transcribing: "מתמלל עכשיו",
    transcribed: "הסתיים",
    rendering: "עורך עכשיו",
    ready: "ערוך ומוכן",
    failed: "נכשל",
  };
type PostStatus = NonNullable<Take["instagram"]>["status"];
/** What the post of a video waits for, or how it ended. */
const POST: Readonly<Record<PostStatus, Say>> = {
  waiting: ["מחכה שהשלבים יסתיימו", ""],
  writing: ["הטקסט עוד נכתב", ""],
  asked: ["מחכה לאישור שלך", "slow"],
  approved: ["אישרת, והסוכן מתחיל", ""],
  declined: ["לא אושר, ולא עולה", ""],
  uploading: ["הסוכן מכין אותו עכשיו בטלפון", ""],
  ready: ["מוכן בטלפון, ומחכה שתלחץ על שיתוף", "slow"],
  published: ["עלה", ""],
  failed: ["לא עלה", "failed"],
};
const POST_MOVES: readonly PostStatus[] = ["waiting", "writing", "asked", "approved", "uploading"];
/** The server writes its reasons in English. */
const REASONS: readonly (readonly [RegExp, string])[] = [
  [/does not transcribe/, "המחשב שקיבל אותו לא מתמלל"],
  [/No speech/, "לא נשמע דיבור"],
  [/has no sound/, "אין קול בסרטון, אז הוא לא נערך"],
  [/no audio/, "אין קול בסרטון"],
  [/stopped in the middle/, "המחשב נעצר באמצע בכל ניסיון, אז הוא הפסיק לנסות"],
  [/Vibe|Whisper/, "התמלול במחשב לא עבד"],
];
const known = (text: string) => REASONS.find(([reason]) => reason.test(text))?.[1],
  reason = (text: string) => known(text) ?? text,
  works = ({ status }: Take) => !["transcribed", "ready", "failed"].includes(status),
  /** One that failed may still get its second try, and an agent starts a moment after the steps. */
  moves = (take: Take) =>
    works(take) ||
    take.status === "failed" ||
    take.agentStarted === false ||
    (take.instagram !== null && POST_MOVES.includes(take.instagram.status)),
  lasted = (ms: number) => (ms < 60_000 ? `${count(ms / 1000)} שניות` : `${clock(ms / 1000)} דקות`),
  titleOf = (step: string) => CONTENT.find((d) => d.type === step)!.title;

/** How the video was handled, next to what the canvas would do with it now. */
function differences({ steps }: Take, now: Values) {
  if (!steps) return [];
  return STEPS.flatMap((step) => {
    const then = (steps[step] ?? null) as unknown as Values[string],
      today = now[at(step)] ?? null;
    if (equalJson(then, today)) return [];
    const how = today === null ? "היה אז, ועכשיו לא" : then === null ? "לא היה אז" : "הוגדר אחרת";
    return [`${titleOf(step)}: ${how}`];
  });
}
/** Lights the way of a video from its upload on. Nobody kept with which pipeline it was filmed. */
function paint(desk: PipeDesk, take: Take, title: string): Run {
  const { graph } = desk.board,
    { steps, status, timeline, error } = take,
    says = new Map<string, Say>(),
    why = new Map<string, string>(),
    path = new Set(["upload", "chat"]),
    has = (step: string) => graph.nodes.some((n) => n.type === step),
    ran = (step: Take["timeline"][number]["step"]) => timeline.find((t) => t.step === step),
    // Without words there are no captions, and the other edits are made all the same.
    wordless = !steps?.transcribe || ran("transcribe")?.error !== undefined,
    // Cutting, the sound and the captions are made together, so their time stands on the last one.
    edits = (["silence", "sound", "captions"] as const).filter(
      (s) => steps?.[s] && has(s) && !(s === "captions" && wordless),
    ),
    render = ran("render"),
    /** Archived or deleted, and then nothing is sent there. */
    gone = desk.see.threads.get(take.threadId) === null,
    /** Why an agent has nothing to do yet. */
    held = (): Say =>
      works(take)
        ? POST.waiting
        : [
            status === "failed" || error !== null
              ? "לא התחיל, כי שלב לפניו נכשל"
              : gone
                ? "לא התחיל, כי השיחה בארכיון או נמחקה"
                : "הסרטון עוד לא נשלח אליו",
            "slow",
          ],
    say = (step: Step, run: Take["timeline"][number] | undefined, done: (ms: number) => string) => {
      if (!run) return;
      path.add(step);
      if (run.error === undefined) says.set(step, [run.ms === null ? "עובד" : done(run.ms), ""]);
      else {
        says.set(step, [known(run.error) ?? "השלב נכשל", "failed"]);
        why.set(step, run.error);
      }
    };
  says.set("upload", [`${WHEN.format(take.receivedAt)} · ${megabytes(take.sizeBytes)}`, ""]);
  if (has("transcribe")) say("transcribe", ran("transcribe"), lasted);
  for (const step of edits)
    say(step, render ?? (step === "silence" ? ran("silence") : undefined), (ms) =>
      !render
        ? works(take)
          ? "עובד"
          : "לא היה מה לחתוך"
        : step === edits.at(-1)
          ? `הסרטון נוצר תוך ${lasted(ms)}`
          : "בתוך הסרטון הערוך",
    );
  if (steps?.captions && wordless) says.set("captions", ["אין כתוביות, כי אין תמלול", "slow"]);
  if (steps?.agent && has("agent")) {
    if (take.agentStarted) path.add("agent");
    says.set("agent", take.agentStarted ? ["קיבל את הסרטון", ""] : held());
  }
  const { instagram: post } = take;
  if (post && has("post")) {
    const { status: now } = post,
      written = now !== "waiting" && now !== "writing";
    if (now !== "waiting") path.add("post");
    says.set(
      "post",
      written ? ["הטקסט מוכן", ""] : now === "writing" ? ["נכתב בשיחה", ""] : held(),
    );
  }
  if (post && has("instagram")) {
    if (["uploading", "ready", "published", "failed"].includes(post.status)) path.add("instagram");
    says.set("instagram", post.status === "waiting" ? held() : POST[post.status]);
    if (post.error !== undefined) why.set("instagram", post.error);
  }
  return {
    title,
    path,
    says,
    above: (id) => {
      const failed = id === "upload" ? error : why.get(id),
        differ = id === "upload" ? differences(take, desk.reading.values) : [];
      if (id === "chat" || (id === "instagram" && post?.status === "asked"))
        return gone
          ? h("p", { class: "said warn" }, "השיחה הזאת בארכיון או נמחקה")
          : h(
              "div",
              { class: "actions" },
              button(
                id === "chat" ? "לפתוח את השיחה" : "לראות ולאשר בשיחה",
                "chat",
                () => openChat(desk, take),
                { class: "b" },
              ),
            );
      if (!failed && !differ.length) return;
      return h(
        "div",
        { class: "story" },
        failed ? h("p", { class: "said bad", dir: "auto" }, reason(failed)) : undefined,
        differ.length ? h("p", {}, h("strong", {}, "ההגדרה השתנתה מאז הסרטון הזה")) : undefined,
        differ.map((text) => h("p", {}, h("small", {}, text))),
      );
    },
  };
}
export const openCamera = (desk: PipeDesk) =>
  h(
    "div",
    { class: "actions" },
    button(
      "לפתוח את המצלמה",
      "camera",
      () => void desk.server.ask("app.open", { to: "camera" }).catch(complain),
      { class: "b" },
    ),
  );
const openChat = (desk: PipeDesk, take: Take) =>
  void desk.server
    .ask("app.open", { to: "thread", id: take.threadId }, { env: take.env })
    .catch(complain);

export const TAKES: Tab = {
  id: "takes",
  title: "סרטונים",
  open: (desk) => {
    const { server, see } = desk,
      list = h("div"),
      name = (take: Take) => see.threads.get(take.threadId)?.title ?? take.fileName,
      about = (take: Take) =>
        [
          WHEN.format(take.receivedAt),
          clock(take.durationMs / 1000),
          take.status === "transcribed" &&
          take.timeline.some((t) => t.step === "transcribe" && t.error === undefined)
            ? "תומלל"
            : STATUS[take.status],
          take.instagram && take.instagram.status !== "waiting"
            ? `אינסטגרם: ${POST[take.instagram.status][0]}`
            : undefined,
          see.nameOf(take.env),
        ]
          .filter(Boolean)
          .join(" · "),
      /** Keeps showing a video until the computer is done with it. */
      show = (take: Take) => {
        let stop: (() => void) | undefined;
        const look = (now: Take) => {
          const run = paint(
            desk,
            now,
            `${name(now)}: ${STATUS[now.status]}${differences(now, desk.reading.values).length ? ". ההגדרה השתנתה מאז" : ""}`,
          );
          desk.look(moves(now) && stop ? { ...run, stop } : run);
        };
        if (moves(take))
          stop = server.watch(
            "camera.takes",
            { limit: LIMIT },
            (takes) => {
              const now = takes.find((t) => t.takeId === take.takeId);
              if (now) look({ ...now, env: take.env });
            },
            complain,
            take.env,
          );
        look(take);
        void desk.shell.close();
        for (const id of ["chat", "agent", "instagram", "upload"]) desk.shell.canvas.reveal(id);
      },
      row = (take: Take) =>
        h(
          "div",
          { class: "row" },
          h(
            "button",
            { type: "button", class: "item grow", onclick: () => show(take) },
            h(
              "span",
              { class: "grow" },
              h("strong", { dir: "auto" }, name(take)),
              h("small", {}, about(take)),
              take.error
                ? h(
                    "small",
                    { class: take.status === "failed" ? "bad" : "warn", dir: "auto" },
                    reason(take.error),
                  )
                : undefined,
            ),
          ),
          iconButton("לפתוח את השיחה", "chat", () => openChat(desk, take)),
        ),
      draw = (takes: readonly Take[]) =>
        fill(
          list,
          takes.length
            ? takes.map(row)
            : h("p", { class: "empty" }, "עוד לא הגיע לכאן סרטון מהטלפון"),
        );
    return {
      el: h(
        "div",
        {},
        h("p", { class: "dim small about" }, "לחיצה על סרטון מראה על הקנבס מה נעשה בו."),
        server.has("phone") ? openCamera(desk) : undefined,
        list,
      ),
      follow: () => {
        let last: readonly Take[] | undefined;
        if (!list.childElementCount) fill(list, h("p", { class: "empty" }, "טוען"));
        // The videos of every computer, newest first.
        return server.watchEach(
          "camera.takes",
          { limit: LIMIT },
          (all) => {
            const takes = all
              .flatMap(({ env, data }) => data.map((take) => ({ ...take, env })))
              .toSorted((a, b) => b.receivedAt - a.receivedAt)
              .slice(0, LIMIT);
            last = takes;
            draw(takes);
            void see
              .findThreads(takes.map((t) => ({ env: t.env, id: t.threadId })))
              .then(() => last === takes && draw(takes));
          },
          (no) => fill(list, h("p", { class: "empty" }, no.message)),
        );
      },
    };
  },
};
