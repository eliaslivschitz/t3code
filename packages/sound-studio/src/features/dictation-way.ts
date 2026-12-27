import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { button, complain } from "../dom.ts";
import type { Note, PipeDesk, Values } from "../pipe.ts";
import type { See } from "../see.ts";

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

export function unavailableRoute(see: See) {
  const device = see.get("voice.device");
  if (device?.route === "cloud")
    return "ההכתבה בענן אינה חלק מהפייפליין. צריך לבחור פייפליין מקומי או מחשב בהגדרות הקול.";
  if (device?.route === "device" && !device.steps)
    return "המכשיר לא יכול להריץ פייפליין מקומי. צריך לחבר מחשב ולבחור אותו בהגדרות הקול.";
  return undefined;
}

/** The way that the sound of the device in hand takes, next to the computer on the canvas. */
export function wayOf(values: Values, see: See) {
  const device = see.get("voice.device"),
    // What the canvas says goes before what is saved. An agent has neither.
    correction = values[CORRECTION] ?? device?.correction,
    cleanup = values[CLEANUP] ?? device?.cleanup,
    name = see.computer(device?.computer)?.label ?? "מחשב אחר",
    away = device?.route === "computer" && device.computer !== see.env ? device : undefined,
    own = onDevice(see) !== undefined,
    /** Why the speech recognition of this computer does nothing for this device. */
    elsewhere = away ? `קורה ב־${name}` : unavailableRoute(see),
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
    stepsElsewhere: elsewhere,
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
  const { device, live, away } = wayOf(values, see);
  if (live) return undefined;
  const unavailable = unavailableRoute(see);
  if (unavailable) return unavailable;
  if (device?.live === false) return "האפליקציה במכשיר הזה יודעת להכניס טקסט רק בסוף.";
  if (away) return undefined;
  return values.speechEngine === "hex"
    ? "בכרטיס של התמלול בחרת שהמילים לא ייכנסו תוך כדי דיבור."
    : "המודל במחשב מתמלל הקלטה שלמה. בכרטיס התמלול אפשר לבחור Hex.";
}

/** Who hears the sound of this device. */
export function routeSays(values: Values, see: See) {
  const { device, name, away } = wayOf(values, see);
  switch (device?.route) {
    case "computer":
      return away ? `הקול הולך אל ${name}` : "הקול הולך למחשב שלך";
    case "cloud":
    case "device":
      return unavailableRoute(see) ?? "הפייפליין רץ במכשיר הזה";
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
  if (onDevice(see)) return "כדי להשתמש בנוד של המחשב צריך לבחור מחשב בהגדרות הקול.";
  // A line that starts with a Latin letter would run from left to right.
  if (values.speechEngine !== "hex")
    return see.get("voice.status")?.builtin?.models.some((m) => m.id === values.speechModelId)
      ? `עם ${builtinSays(values.speechModelId, see)}`
      : "עם מודל תמלול במחשב";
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
    if (phase === "unavailable") return "אין כאן Hex. אפשר לבחור מודל אחר בכרטיס התמלול.";
    if (phase === "failed") return "המנוע Hex לא הצליח לעבוד. הסיבה כתובה בעמוד ההגדרות";
    return hexRoles(values, see).trouble;
  }
  if (status?.builtin?.supported === false) return "המודל הזה לא עובד במחשב מהסוג הזה";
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
