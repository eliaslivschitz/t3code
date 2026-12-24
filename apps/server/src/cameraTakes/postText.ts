import type {
  CameraNetworkStep,
  CameraPostStep,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts";

const DECLINE = "לא לפרסם";
/** Whole answers in these words approve. The owner often answers by voice, not with the button. */
const YES = new Set(
  "כן לפרסם תפרסם פרסם להעלות תעלה להכין תכין מאשר מאשרת מאושר yes approve approved publish post".split(
    " ",
  ),
);
const BESIDE_YES = new Set(
  "את זה אותו הפוסט הסרטון לאינסטגרם עכשיו אפשר בסדר יאללה תודה בבקשה it now ok okay please".split(
    " ",
  ),
);

/** An approval says nothing else. Any other word can be a condition or a change, so it asks again. */
export function verdictOf(answer: string): "approved" | "declined" | "changes" {
  if (answer.trim() === DECLINE) return "declined";
  const words = answer
    .toLowerCase()
    .split(/[\s.,!]+/u)
    .filter(Boolean);
  return words.some((word) => YES.has(word)) &&
    words.every((word) => YES.has(word) || BESIDE_YES.has(word))
    ? "approved"
    : "changes";
}

/** The answer to the one question of a post, or undefined when it was closed without one. */
export function writtenAnswer(answers: OrchestrationV2RuntimeRequest["answers"]) {
  const answer = Object.values(answers ?? {})[0];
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
    id: "publish",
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

/** What an agent does on the phone, once the owner approved. */
export const uploadSteps = ({
  account,
  phone,
  share,
  file,
  again,
}: CameraNetworkStep & { readonly file: string; readonly again: boolean }): readonly string[] => [
  ...(again
    ? [
        "An upload of this post was started before. Look at the newest posts of the profile first. If it is there, do not upload: call done with its link.",
      ]
    : []),
  `Find "${phone}" with device_list and open it with device_open. If that phone is not on the list, call failed. Never use another phone. Use the agent-device command that it returns for every tap, text and screenshot, and go by what the screen shows, not by saved positions. If the phone is locked, ask the owner to unlock it and call failed. Never enter a PIN.`,
  `Copy the video to the phone: adb -s <deviceId> push "${file}" /sdcard/Movies/T3/ and then adb -s <deviceId> shell content call --method scan_volume --uri content://media --arg external_primary. In Git Bash, set MSYS_NO_PATHCONV=1 first.`,
  `Open Instagram with agent-device open com.instagram.android --test-ime, which can type Hebrew and emoji, and check on the profile that the account is ${account}. Switch to it if it is on the list of accounts. If it is not, call failed. Never sign in.`,
  "Start a new reel with the newest video, continue to the caption, and enter the text exactly as it is here. Dismiss anything that offers more, and change no setting.",
  "Before the last tap, take a screenshot and compare the video, the whole text and the account.",
  share
    ? "Tap Share once. Keep Instagram open until the post is on the profile: closing the app or the device stops the upload. If the result is unclear, look at the profile. Never tap Share twice."
    : "Stop before Share and leave that screen open, because the owner taps it. Do not close the app.",
  share
    ? "Delete the copy from /sdcard/Movies/T3/. Touch nothing else on the phone."
    : "Leave the copy in /sdcard/Movies/T3/, because the open screen still reads it. Touch nothing else on the phone.",
  share
    ? "Call done with the link of the post. If it could not be uploaded, call failed and say why."
    : "Call done without a link. If it could not be prepared, call failed and say why.",
];
