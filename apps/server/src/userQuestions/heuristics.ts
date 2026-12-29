import type { UserQuestionStatus } from "@t3tools/contracts/userQuestions";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const ThreadLineagePayload = Schema.fromJsonString(
  Schema.Struct({
    lineage: Schema.optionalKey(
      Schema.Struct({
        parentThreadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        relationshipToParent: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
);

const MessagePayload = Schema.fromJsonString(
  Schema.Struct({
    createdBy: Schema.optionalKey(Schema.String),
    notification: Schema.optionalKey(Schema.Unknown),
    text: Schema.optionalKey(Schema.String),
  }),
);

const decodeThreadLineage = Schema.decodeUnknownOption(ThreadLineagePayload);
const decodeMessagePayload = Schema.decodeUnknownOption(MessagePayload);

export function isSubagentThreadPayload(payloadJson: string): boolean {
  const decoded = decodeThreadLineage(payloadJson);
  if (Option.isNone(decoded)) return false;
  const lineage = decoded.value.lineage;
  return lineage?.parentThreadId != null || lineage?.relationshipToParent === "subagent";
}

export function parseMessagePayload(payloadJson: string) {
  const decoded = decodeMessagePayload(payloadJson);
  if (Option.isNone(decoded)) return undefined;
  return {
    createdBy: decoded.value.createdBy ?? "",
    hasNotification: decoded.value.notification != null,
    text: (decoded.value.text ?? "").trim(),
  };
}

const QUESTION_CUE_PATTERN =
  /(\?|？|(^|\s)(מה|איך|למה|מדוע|האם|איפה|מתי|כמה|איזה|איזו|אילו|אפשר|שווה|עדיף|כדאי|תסביר|נכון|יש דרך|מה דעתך|איך מתקד|how|what|why|where|when|which|who|can we|could we|should we|would it|is it|is there|does it|do we|are we|any way)(\s|$|[?,.:!]))/iu;

const NOISE_ONLY_PATTERN =
  /^(כן|לא|אוקיי|אוקי|סבבה|תודה|מעולה|טוב|יאללה|תמזג|מזג|דחוף|תמשיך|המשך|שניהם|מאשר|אשר|סגור|yes|no|ok|okay|sure|thanks|merge|push|continue|done|lgtm|\.|\?)+[.!]*$/iu;

const USAGE_LIMIT_PATTERN =
  /(hit your (weekly|daily|usage|rate) limit|rate limit exceeded|quota exceeded|resets\s+[A-Z][a-z]{2}\s+\d+)/iu;

const TOPIC_RULES: ReadonlyArray<readonly [topic: string, pattern: RegExp]> = [
  [
    "Magic Composer / T3",
    /magic\s*composer|מג['׳]?יק\s*קומפוזר|thread\s*page|טריי?ד\s*פייג|trackQuestion|decision\s*engine|beads|worktree|upstream/iu,
  ],
  ["קול והכתבה", /הכתבה|דיקטיי?שן|דיבור|תמלול|קול|מיקרופון|אולפן|hex|whisper|npu|ivrit|dictat/iu],
  [
    "מובייל ואנדרואיד",
    /\bapk\b|\bios\b|android|אנדרואיד|פולד|fold|טלפון|מובייל|s24|note\s*20|t3\s*host|t3\s*lite|t3code\+/iu,
  ],
  [
    "טלוויזיה, רכב ומולטיפלייר",
    /טלוו?יזיה|סלון|\btv\b|שומר\s*מסך|טסלה|tesla|רכב|דשבורד|multiplayer|מולטיפלייר|ילדים|מוזיקה/iu,
  ],
  [
    "VPS · Docker · Coolify",
    /\bvps\b|contabo|coolify|docker|traefik|caddy|nginx|incus|tailscale|\bssh\b|\bdns\b|cloudflare|legion/iu,
  ],
  [
    "סוכני ענן וליבות",
    /grok\s*bot|claude\s*duet|chatgpt\s*dots|managed\s*agents?|agents?\s*api|cloud\s*agents?|ליבות|סוכנ/iu,
  ],
  [
    "אתרים ופלטפורמה",
    /site-platform|agent-platform|supabase|pwa|passkey|פא?סקי|מפתחות\s*api|lovable|סיסמה|התחברות/iu,
  ],
  [
    "פרויקטי לקוחות",
    /allaclinic|אלה\s*קליניק|being\s*you|beyou|ביאינג|insideout|safety|בטיחות\s*בנעם|אופטימוס|optimus|mamapc|אמא|ליזה|נדב/iu,
  ],
];

const countWords = (text: string): number => {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  return trimmed.split(/\s+/u).length;
};

const clipText = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
};

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

export function looksLikeUserQuestion(
  text: string,
  options: { readonly minWords?: number; readonly rule?: string } = {},
): boolean {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.startsWith("/")) return false;
  if (NOISE_ONLY_PATTERN.test(trimmed)) return false;
  const extraRule = options.rule?.trim() ?? "";
  if (
    extraRule !== "" &&
    extraRule.split(/\r?\n/u).some((term) => term.trim() !== "" && trimmed.includes(term.trim()))
  ) {
    return true;
  }
  const minWords = options.minWords ?? 3;
  if (countWords(trimmed) < minWords && !trimmed.includes("?") && !trimmed.includes("？")) {
    return false;
  }
  return QUESTION_CUE_PATTERN.test(trimmed);
}

export function shortenQuestion(text: string, maxChars = 160): string {
  const cleaned = oneLine(text);
  const sentences = cleaned
    .split(/(?<=[?.!？])\s+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (sentences.length > 1) {
    const questionSentence = sentences.find(
      (s) => s.includes("?") || s.includes("？") || QUESTION_CUE_PATTERN.test(s),
    );
    if (questionSentence) return clipText(questionSentence, maxChars);
  }
  return clipText(cleaned, maxChars);
}

export function shortenAnswer(text: string, maxChars = 360): string {
  const withoutCodeFences = text.replace(/```[\s\S]*?```/gu, " ");
  const stripped = oneLine(withoutCodeFences.replace(/^#+\s*/gmu, "").replace(/[*_`]+/gu, ""));
  return clipText(stripped, maxChars);
}

export function classifyTopic(text: string, threadTitle: string): string {
  const combined = `${threadTitle}\n${text}`;
  for (const [topic, pattern] of TOPIC_RULES) {
    if (pattern.test(combined)) return topic;
  }
  return "אחר";
}

export function answerStatusFromReply(
  assistantText: string,
  runStatus: string,
): UserQuestionStatus {
  if (runStatus === "failed" || runStatus === "interrupted" || runStatus === "cancelled") {
    return "open";
  }
  const trimmed = assistantText.trim();
  if (trimmed === "" || USAGE_LIMIT_PATTERN.test(trimmed)) {
    return "open";
  }
  return trimmed.length < 40 ? "partial" : "answered";
}
