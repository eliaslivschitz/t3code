// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- one Gemini call for the hook and the caption.
import { parseSrt } from "./srt.ts";

const HOOK_SYSTEM =
  'אתה עורך תוכן קצר ויראלי עבור אליאס ליבשיץ. אתה כותב "הוקים", משפטי פתיחה קצרים, חדים ומסקרנים בעברית, שמופיעים על המסך בשניות הראשונות של סרטון אנכי כדי לעצור גלילה ולהחזיק צופים.';

const CAPTION_SYSTEM =
  "אתה עורך תוכן ומומחה SEO ל-YouTube עבור אליאס ליבשיץ. אתה כותב כותרת קצרה וקולעת ותיאור מזמין בעברית לסרטון, על סמך התמליל.";

export async function draftIdeas(srt: string): Promise<{ hooks: Array<string>; caption: string }> {
  const text = parseSrt(srt)
    .map((entry) => entry.text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, 4000);
  if (!text) throw new Error("The transcript was empty.");
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("Gemini API key is missing.");
  const model = process.env.GEMINI_TEXT_MODEL || "gemini-3.6-flash";
  const hooks = await askJson<{ hooks?: Array<{ text?: string }> }>(apiKey, model, {
    system: HOOK_SYSTEM,
    prompt:
      `לפניך תמליל של סרטון קצר. כתוב 5 הוקים שונים לפתיחה, כל אחד עד 7 מילים, בעברית, ` +
      `ממוקד בערך/בסקרנות, בלי קלישאות. לכל הוק ציין "reason" קצר. החזר JSON לפי הסכימה.\n\n--- תמליל ---\n${text}`,
    temperature: 0.9,
    schema: {
      type: "OBJECT",
      properties: {
        hooks: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: { text: { type: "STRING" }, reason: { type: "STRING" } },
            required: ["text"],
          },
        },
      },
      required: ["hooks"],
    },
  });
  const caption = await askJson<{ description?: string }>(apiKey, model, {
    system: CAPTION_SYSTEM,
    prompt: `כתוב כותרת (עד 70 תווים) ותיאור (2–4 משפטים) לסרטון, בעברית, על סמך התמליל. החזר JSON לפי הסכימה.\n\n--- תמליל ---\n${text}`,
    temperature: 0.7,
    schema: {
      type: "OBJECT",
      properties: { title: { type: "STRING" }, description: { type: "STRING" } },
      required: ["title", "description"],
    },
  });
  return {
    hooks: (hooks.hooks ?? []).map((hook) => (hook.text ?? "").trim()).filter(Boolean),
    caption: (caption.description ?? "").trim(),
  };
}

async function askJson<T>(
  apiKey: string,
  model: string,
  input: { system: string; prompt: string; temperature: number; schema: unknown },
): Promise<T> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: input.system }] },
        contents: [{ role: "user", parts: [{ text: input.prompt }] }],
        generationConfig: {
          temperature: input.temperature,
          responseMimeType: "application/json",
          responseSchema: input.schema,
        },
      }),
    },
  );
  if (!response.ok) throw new Error("Gemini did not answer.");
  const body = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = body.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned an empty answer.");
  return JSON.parse(text) as T;
}
