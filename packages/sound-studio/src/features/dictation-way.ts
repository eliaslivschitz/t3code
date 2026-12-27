import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { hasDrawnSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { button, complain } from "../dom.ts";
import type { Note, PipeDesk, Values } from "../pipe.ts";
import type { See } from "../see.ts";
import { savedSteps } from "./dictation-voices.ts";

export const MODEL = "speechPostProcessingModelSelection",
  THRESHOLD = "speechCorrectionThreshold";

type Status = StudioTopics["voice.status"]["data"];
type HexModels = NonNullable<Status["hex"]>["models"];

export const LANGUAGES = [
  ["auto", "זיהוי אוטומטי"],
  ["he", "עברית"],
  ["en", "אנגלית"],
  ["ar", "ערבית"],
  ["ru", "רוסית"],
  ["fr", "צרפתית"],
  ["de", "גרמנית"],
  ["es", "ספרדית"],
  ["it", "איטלקית"],
  ["pt", "פורטוגזית"],
  ["uk", "אוקראינית"],
] as const;
const languageOf = (code: unknown) =>
  LANGUAGES.find(([id]) => id === code)?.[1] ?? String(code ?? "");

/** The models that Hex starts with. It lists its own only while it runs. */
const USUAL_HEX_MODELS: HexModels = [
  { id: "ivrit_whisper_large_v3_turbo", languages: ["he"] },
  { id: "whisper_large_v3_turbo", languages: ["auto", "*"] },
];
const HEX_NAMES: Readonly<Record<string, string>> = {
  ivrit_whisper_large_v3_turbo: "עברית (ivrit.ai)",
  whisper_large_v3_turbo: "הרבה שפות (Whisper)",
};
export const hexName = (id: unknown) => HEX_NAMES[String(id)] ?? String(id ?? "");
export const listedHexModels = (see: See) => see.get("voice.status")?.hex?.models ?? [];
export function hexModels(see: See): HexModels {
  const listed = listedHexModels(see);
  return listed.length ? listed : USUAL_HEX_MODELS;
}

/** Which of the two Hex models writes what, by the rules that the computer follows. */
function hexRoles(values: Values, see: See): { does?: string; idle?: string; trouble?: string } {
  const all = hexModels(see),
    find = (path: string) => all.find((m) => m.id === values[path]),
    // Only the list of Hex itself can tell that a model is missing.
    missing = (id: unknown) =>
      listedHexModels(see).length
        ? { trouble: `המודל ${String(id)} לא קיים ב־Hex הזה, אז התמלול ייכשל` }
        : {},
    { hexLanguage: language, hexModel, hexOtherModel } = values,
    second = values.hexOtherModelEnabled === true,
    main = find("hexModel"),
    other = second ? find("hexOtherModel") : undefined,
    takes = (m: typeof main) => m?.languages.some((l) => l === language || l === "*") === true;
  if (!main) return missing(hexModel);
  if (language !== "auto") {
    if (takes(main)) return { idle: "לא צריך, המודל הראשי יודע את השפה" };
    if (second && !other) return missing(hexOtherModel);
    return takes(other)
      ? { does: `מתמלל הכול, כי השפה היא ${languageOf(language)}` }
      : { trouble: `אף מודל שנבחר לא יודע ${languageOf(language)}, אז התמלול ייכשל` };
  }
  if (main.languages.includes("auto")) return { idle: "לא צריך, המודל הראשי מזהה שפות לבד" };
  if (main.languages[0] !== "he") return { idle: "עובד רק ליד מודל ראשי לעברית" };
  if (other === main) return { idle: "זה אותו מודל כמו הראשי" };
  if (second && !other) return missing(hexOtherModel);
  return other && !other.languages.includes("auto")
    ? { idle: "המודל הזה לא יודע לזהות שפה" }
    : { does: "מתמלל כשלא מדברים עברית" };
}
export const otherSays = (values: Values, see: See) => {
  const { does, idle } = hexRoles(values, see);
  return { does: does ?? hexName(values.hexOtherModel), idle };
};

const NOT_HERE = "לא קיים באפליקציה הזו";
/** What this device chose, which its own switches on the canvas can change. */
export const CORRECTION = "voice.correction",
  CLEANUP = "voice.cleanup",
  PROMPT = "voice.cleanupPrompt",
  CUE = "voice.correctionCue";

/** What the device in hand tells about the cards, where it transcribes by itself and runs them. */
export const onDevice = (see: See) => {
  const device = see.get("voice.device");
  return device?.route === "device" ? (device.steps ?? undefined) : undefined;
};

/** The way that the sound of the device in hand takes, next to the computer on the canvas. */
export function wayOf(values: Values, see: See) {
  const device = see.get("voice.device"),
    // What the canvas says goes before what is saved. An agent has neither.
    correction = values[CORRECTION] ?? device?.correction,
    cleanup = values[CLEANUP] ?? device?.cleanup,
    name = see.computer(device?.computer)?.label ?? "מחשב אחר",
    away = device?.route === "computer" && device.computer !== see.env ? device : undefined,
    /** Some local hosts also run their own recognizer on an empty canvas. */
    own =
      onDevice(see) !== undefined &&
      (device?.steps?.defaultRecognizer === "zipformer" || hasDrawnSteps(savedSteps(values))),
    /** Why the speech recognition of this computer does nothing for this device. */
    elsewhere = away
      ? `קורה ב־${name}`
      : device?.route === "cloud"
        ? "שירות בענן מתמלל במקומו"
        : device?.route === "device" && !own
          ? "במכשיר הזה עובד במקומו התמלול של המכשיר"
          : undefined,
    /** The same about the steps around it, which a service in the cloud does not replace. */
    stepsElsewhere = device?.route === "cloud" ? undefined : elsewhere,
    /** Whether words come while they are spoken. Only those are checked and corrected. */
    live = own
      ? device!.live
      : away
        ? away.computerLive && away.live
        : elsewhere === undefined &&
          values.speechEngine === "hex" &&
          values.hexLive === true &&
          device?.live !== false;
  return {
    device,
    name,
    away,
    own,
    elsewhere,
    stepsElsewhere,
    live,
    /** Why this computer does not correct what is dictated on this device. */
    unfixed:
      correction === null
        ? NOT_HERE
        : correction === false
          ? "כבוי במכשיר הזה"
          : device?.corrects === "sound" && away
            ? `קורה ב־${name}`
            : live
              ? undefined
              : "רק כשהמילים נכנסות תוך כדי דיבור",
    /** Whether a model arranges the text before it enters. */
    cleaned: !live && cleanup === true,
  };
}

/** Why the words cannot come while they are spoken, whatever the draft asks for. */
export function whyLate(values: Values, see: See) {
  const { device, live, own, away } = wayOf(values, see);
  if (live) return undefined;
  if (device?.live === false) return "האפליקציה במכשיר הזה יודעת להכניס טקסט רק בסוף.";
  if (device?.route === "device" && !own)
    return `התמלול של המכשיר הזה נותן את הטקסט רק בסוף.${onDevice(see) ? " עם כרטיס תמלול בקנבס הוא נכנס תוך כדי דיבור." : ""}`;
  if (device?.route === "cloud") return "שירות בענן מתמלל רק הקלטה שלמה.";
  if (away) return undefined;
  return values.speechEngine === "hex"
    ? "בכרטיס של התמלול בחרת שהמילים לא ייכנסו תוך כדי דיבור."
    : "המנוע המובנה מתמלל רק הקלטה שלמה. בכרטיס של התמלול אפשר לבחור Hex.";
}

/** Who hears the sound of this device. */
export function routeSays(values: Values, see: See) {
  const { device, name, away, own } = wayOf(values, see);
  switch (device?.route) {
    case "computer":
      return away ? `הקול הולך אל ${name}` : "הקול הולך למחשב שלך";
    case "cloud":
      return `הקול הולך אל ${[device.service, device.model].filter(Boolean).join(", ")}`;
    case "device":
      return own ? "הפייפליין רץ במכשיר הזה" : "תמלול המערכת במכשיר הזה";
    case "off":
      return "ההכתבה כבויה במכשיר הזה";
    case "unset":
      return "בלחיצה הראשונה בוחרים מי שומע";
    case undefined:
      return "בתיבת ההודעה";
  }
}

const PHASES = {
  idle: "מותקן",
  starting: "מתחיל לעבוד",
  downloading: "מוריד מודל",
  loading: "טוען מודל",
  ready: "מוכן",
  failed: "נכשל",
  unavailable: "לא מותקן כאן",
} as const;
export function builtinSays(id: unknown, see: See) {
  const model = see.get("voice.status")?.builtin?.models.find((m) => m.id === id);
  if (!model) return String(id ?? "");
  const state = {
    installed: "מותקן",
    downloadable: "עוד לא הורד",
    verifying: "נבדק אחרי ההורדה",
    downloading: `יורד${model.percent === null ? "" : `, ${model.percent}%`}`,
  }[model.state];
  return `${model.name} · ${state}`;
}
export function engineSays(values: Values, see: See) {
  const { device, own } = wayOf(values, see);
  if (device?.route === "device")
    return own ? "Zipformer · עברית במכשיר" : "תמלול המערכת · בסוף ההקלטה";
  // A line that starts with a Latin letter would run from left to right.
  if (values.speechEngine !== "hex")
    return see.get("voice.status")?.builtin?.models.some((m) => m.id === values.speechModelId)
      ? `עם ${builtinSays(values.speechModelId, see)}`
      : "עם המנוע המובנה";
  const phase = see.get("voice.status")?.hex?.phase;
  return [
    `עם Hex${phase ? `, ${PHASES[phase]}` : ""}`,
    values.hexLanguage === "auto" ? "מזהה שפה לבד" : languageOf(values.hexLanguage),
  ].join(" · ");
}

/** What is wrong with the speech recognition of this computer. */
function engineTrouble(values: Values, see: See) {
  const status = see.get("voice.status");
  if (values.speechEngine === "hex") {
    const phase = status?.hex?.phase;
    if (phase === "unavailable") return "אין כאן Hex, אז אין תמלול. אפשר לבחור את המנוע המובנה";
    if (phase === "failed") return "המנוע Hex לא הצליח לעבוד. הסיבה כתובה בעמוד ההגדרות";
    return hexRoles(values, see).trouble;
  }
  if (status?.builtin?.supported === false) return "המנוע המובנה לא עובד במחשב מהסוג הזה";
  const model = status?.builtin?.models.find((m) => m.id === values.speechModelId);
  return model && model.state !== "installed"
    ? "המודל עוד לא מותקן. מורידים אותו בעמוד ההגדרות"
    : undefined;
}
/** What is wrong around the steps: with the recognition, when it is on the way, and the correction. */
export function warningsOf(values: Values, see: See, recognizes: boolean): readonly Note[] {
  const out: Note[] = [],
    { elsewhere, own, unfixed, cleaned } = wayOf(values, see),
    trouble =
      recognizes && !own && elsewhere === undefined ? engineTrouble(values, see) : undefined;
  if (trouble) out.push({ node: "engine", text: trouble });
  if (unfixed === undefined && values[THRESHOLD] !== 0 && see.get("magic.engine")?.ready === false)
    out.push({
      node: "check",
      text: "אין מפתח למנוע ההחלטות, אז כל קטע נשלח לתיקון",
    });
  const chosen = values[MODEL] as { instanceId: string; model: string } | null | undefined,
    provider = see.providers.find((p) => p.id === chosen?.instanceId);
  // One that is reached by its own address is not in the list of providers, and may work well.
  if (
    provider &&
    !(provider.ready && provider.models.find((m) => m.slug === chosen?.model)?.answers !== false)
  )
    for (const [node, works] of [
      ["cleanup", cleaned],
      ["correct", unfixed === undefined],
    ] as const)
      if (works) out.push({ node, text: "המודל שנבחר לא זמין עכשיו, אז מודל אחר עושה את זה" });
  return out;
}

/** The way to the page where the choices of this device are made. */
export const toSettings = (desk: PipeDesk, label = "לעמוד ההגדרות") =>
  desk.server.has("app.open")
    ? button(
        label,
        "tune",
        () => void desk.server.ask("app.open", { to: "settings", page: "voice" }).catch(complain),
        { class: "b" },
      )
    : undefined;
