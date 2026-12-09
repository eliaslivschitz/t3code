// Languages detected from the caller's own words when no spoken language is selected.
// A transcription prompt is written in the language it describes, so it biases toward that language.
const DETECTED_LANGUAGES = [
  {
    name: "Hebrew",
    letters: /[א-ת]{2,}/u,
    transcriptionPrompt: "השיחה בעברית. שמות מוצרים ומונחי קוד יכולים להופיע באנגלית.",
  },
];

export function recentCallerLanguage(rows: readonly string[] | undefined) {
  const lastUser = rows?.findLast((row) => row.startsWith("user:"));
  // Limit the hint to the caller's own recent words. Product names often remain in English.
  const words = lastUser?.slice(0, 512) ?? "";
  return DETECTED_LANGUAGES.find((language) => language.letters.test(words));
}

export function liveReplyLanguage(
  language: string | undefined,
  rows: readonly string[] | undefined,
) {
  const preferred = language?.trim();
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
