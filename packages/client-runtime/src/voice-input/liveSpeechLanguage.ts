export function recentCallerSpokeHebrew(rows: readonly string[] | undefined) {
  const lastUser = rows?.findLast((row) => row.startsWith("user:"));
  // Limit the hint to the caller's own recent words. Product names often remain in English.
  return /[א-ת]{2,}/u.test(lastUser?.slice(0, 512) ?? "");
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
  return [
    "Reply in the language the caller is speaking. Keep that language across short follow-ups. Say technical names as written.",
    ...(recentCallerSpokeHebrew(rows)
      ? [
          "The caller's recent message was in Hebrew. Use natural spoken Hebrew unless the caller switches languages.",
        ]
      : []),
  ].join(" ");
}
