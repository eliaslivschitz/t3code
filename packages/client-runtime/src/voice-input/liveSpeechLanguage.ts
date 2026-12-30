// Languages detected from the caller's own words when no spoken language is selected.
// A transcription prompt is written in the language it describes, so it biases toward that language.
const DETECTED_LANGUAGES = [
  {
    code: "he",
    name: "Hebrew",
    letters: /[א-ת]{2,}/u,
    /** Product and code names inside the sentence are usually English. */
    transcriptionLanguages: ["he", "en"],
    transcriptionPrompt: "השיחה בעברית. שמות מוצרים ומונחי קוד יכולים להופיע באנגלית.",
  },
];

/** The typed language as a code, or undefined: Gemini closes a call over anything else. */
export function liveLanguageCode(language: string | undefined) {
  const code = language?.trim().replaceAll("_", "-");
  return code && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/iu.test(code) ? code : undefined;
}

function recentCallerLanguage(rows: readonly string[] | undefined) {
  const lastUser = rows?.findLast((row) => row.startsWith("user:"));
  // Limit the hint to the caller's own recent words. Product names often remain in English.
  const words = lastUser?.slice(0, 512) ?? "";
  return DETECTED_LANGUAGES.find((language) => language.letters.test(words));
}

/** The language the caller speaks, when it is one this file knows how to hint at. */
export function hintedCallerLanguage(
  language: string | undefined,
  rows: readonly string[] | undefined,
) {
  const selected = liveLanguageCode(language)?.split("-")[0]!.toLowerCase();
  return selected
    ? DETECTED_LANGUAGES.find(({ code }) => code === selected)
    : recentCallerLanguage(rows);
}

export function liveReplyLanguage(
  language: string | undefined,
  rows: readonly string[] | undefined,
) {
  const preferred = liveLanguageCode(language);
  if (preferred)
    return (
      "Speak in the caller's selected language (" +
      preferred +
      ") unless they request another language."
    );
  const detected = recentCallerLanguage(rows);
  return [
    "Reply in the language the caller is speaking. Keep that language across short follow-ups. Say technical names as written.",
    ...(detected
      ? [
          `The caller's recent message was in ${detected.name}. Use natural spoken ${detected.name} unless the caller switches languages.`,
        ]
      : []),
  ].join(" ");
}
