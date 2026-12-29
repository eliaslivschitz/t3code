import type { CameraNetworkStep, CameraPostStep } from "@t3tools/contracts/cameraTakes";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";

const DECLINE = "לא לפרסם";
/** Whole answers in these words approve. The owner often answers by voice, not with the button. */
const YES = new Set(
  "כן לפרסם תפרסם פרסם להעלות תעלה מאשר מאשרת מאושר yes approve approved publish".split(" "),
);
/** These approve only where the agent stops before sharing. Elsewhere they can mean just that. */
const PREPARE = new Set(["להכין", "תכין"]);
const BESIDE_YES = new Set(
  "את זה אותו הפוסט הסרטון לאינסטגרם עכשיו אפשר בסדר יאללה תודה בבקשה it now ok okay please".split(
    " ",
  ),
);

/** An approval says nothing else. Any other word can be a condition or a change, so it asks again. */
export function verdictOf(answer: string, share: boolean): "approved" | "declined" | "changes" {
  const words = answer
    .toLowerCase()
    .split(/[\s.,!]+/u)
    .filter(Boolean);
  if (words.join(" ") === DECLINE) return "declined";
  const approves = (word: string) => YES.has(word) || (!share && PREPARE.has(word));
  return words.some(approves) && words.every((word) => approves(word) || BESIDE_YES.has(word))
    ? "approved"
    : "changes";
}

const QUESTION_ID = "publish";
/** The answer to the one question of a post, or undefined when it was closed without one. */
export function writtenAnswer(answers: OrchestrationV2RuntimeRequest["answers"]) {
  const answer = answers?.[QUESTION_ID];
  const text = typeof answer === "string" ? answer : Array.isArray(answer) ? answer.join(" ") : "";
  return text.trim() || undefined;
}

/** Shows the text as it is written, also where a post uses the signs of Markdown. */
const quoted = (text: string) =>
  text
    .replace(/[\\`*_[\]<>~#|]/gu, "\\$&")
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}  ` : ">"))
    .join("\n");

export function postQuestion({
  account,
  phone,
  share,
  text,
  fileName,
  published,
}: CameraNetworkStep & {
  readonly text: string;
  readonly fileName: string;
  readonly published: boolean;
}): OrchestrationV2UserInputQuestion {
  return {
    id: QUESTION_ID,
    header: "אינסטגרם",
    question: [
      `**לפרסם את זה באינסטגרם, בחשבון ${account}?**`,
      quoted(text),
      `הסרטון: ${quotedName(fileName)}`,
      ...(published ? ["כבר פורסם פוסט מהסרטון הזה, וזה יהיה עוד אחד."] : []),
      share
        ? `אחרי האישור הסוכן מעלה דרך ${phone}, והמסך שלו תפוס לכמה דקות. אפשר גם לכתוב מה לשנות.`
        : `אחרי האישור הסוכן מכין את הפוסט ב${phone} ועוצר לפני השיתוף. המסך שלו תפוס לכמה דקות. אפשר גם לכתוב מה לשנות.`,
    ].join("\n\n"),
    options: [
      {
        label: share ? "לפרסם" : "להכין",
        description: share ? "עולה עכשיו" : "השיתוף עצמו נשאר לך",
      },
      { label: DECLINE, description: "שום דבר לא עולה" },
    ],
  };
}
const quotedName = (name: string) => `\`${name.replaceAll("`", "")}\``;

/** The message that sends a finished video on to its post. */
export const postRequest = (
  { account }: Pick<CameraNetworkStep, "account">,
  post: CameraPostStep | null,
) =>
  [
    `לכתוב פוסט לאינסטגרם, לחשבון ${account}, לסרטון הזה. הכלי מצרף לבד את הגרסה הערוכה, אין צורך לחפש אותה.`,
    post?.prompt.trim() ||
      "הטקסט קצר, בשפה של הסרטון, לפי מה שנאמר בו באמת, עם שורה ראשונה שעוצרת ומעט האשטגים.",
    "כשהטקסט מוכן, להפעיל את הכלי `video_post` עם `action: draft`. הוא מראה לי את הפוסט ומחכה לאישור שלי. שום דבר לא עולה לפני שאישרתי.",
  ].join("\n\n");

/** Unlike the owner's own folders, T3 Camera and T3 Code, because an agent deletes files in it. */
const PHONE_FOLDER = "PostUpload";

/** What an agent does on the phone, once the owner approved. */
export const uploadSteps = ({
  account,
  phone,
  share,
  file,
  again,
}: CameraNetworkStep & { readonly file: string; readonly again: boolean }): readonly string[] => [
  `Find "${phone}" with device_list, which names phones by model number (SM-N985F is a Galaxy Note20 Ultra), and open it with device_open. If you are not sure that it is this phone, call failed. Never use another phone. If another thread has it open, or a command fails with DEVICE_IN_USE, call failed and touch nothing on it, also not with adb: another post can be on its way there.`,
  "Use the agent-device command that device_open returns for every tap, text and screenshot, and go by what the screen shows, not by saved positions. If the phone is locked, ask the owner to unlock it and call failed. Never enter a PIN.",
  ...(share
    ? []
    : ["Note the keyboard: adb -s <deviceId> shell settings get secure default_input_method."]),
  `Open Instagram with agent-device open com.instagram.android --test-ime, which can type Hebrew and emoji, and check on the profile that the account is ${account}. Switch to it if it is on the list of accounts. If it is not, call failed. Never sign in.`,
  ...(again
    ? [
        "An upload of this video was started before, and nobody knows how it ended. Look at the newest posts of the profile. If the video is there, do not upload: delete the copy, call device_close, call done with its link and tell the owner.",
      ]
    : []),
  `Copy the video with adb -s <deviceId>. In Git Bash, set MSYS_NO_PATHCONV=1 first. shell mkdir -p /sdcard/Movies/${PHONE_FOLDER}, delete the files in exactly that folder, which are only copies like this one, push "${file}" /sdcard/Movies/${PHONE_FOLDER}/, and let the gallery see it: shell content call --method scan_volume --uri content://media --arg external_primary.`,
  `Start a new reel. In the gallery choose the album ${PHONE_FOLDER}, where this video is the only one, and never a video from another album. Continue to the caption, and enter the text exactly as it is here. Dismiss anything that offers more, and change no setting.`,
  "Before the last tap, take a screenshot and compare the video, the whole text and the account.",
  ...(share
    ? [
        "Tap Share once. Keep Instagram open until the post is on the profile: closing the app or the device stops the upload. If the result is unclear, look at the profile. Never tap Share twice.",
        "Then delete the copy, call device_close, so that the next video can use the phone, and call done with the link of the post.",
      ]
    : [
        "Stop before Share. Leave that screen, the copy and the device as they are, because the owner taps it. Give them their keyboard back with adb -s <deviceId> shell ime set and the one that you noted. Call done without a link.",
        "When the owner says that it is shared, delete the copy, call device_close, and call done with the link of the post.",
      ]),
  `To delete the copy, remove that one file from /sdcard/Movies/${PHONE_FOLDER} and run scan_volume again. Delete nothing else on the phone. If you have to stop after the phone was opened, delete the copy, call device_close, and call failed with the reason.`,
];
