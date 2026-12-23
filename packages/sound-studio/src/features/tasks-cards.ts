import type { NodeDef, Port, Value } from "../board.ts";
import type { See } from "../see.ts";
import { ALL_DAYS, DAYS, UNITS } from "./tasks-when.ts";

export const GO = "go",
  MESSAGE = "message",
  WORK = "work";
const into = (kind: string, label: string): Port => ({ id: kind, kind, label, fixed: true }),
  out = (kind: string, label: string): Port => ({ id: kind, kind, label, one: true });

export const TRIGGERS = ["every", "at", "once", "request"] as const,
  CHECKS = ["gate", "signed", "if", "same"] as const,
  isTrigger = ({ type }: { readonly type: string }) =>
    (TRIGGERS as readonly string[]).includes(type),
  isCheck = ({ type }: { readonly type: string }) => (CHECKS as readonly string[]).includes(type);

export const PLACES = [
    ["body", "תוכן הבקשה"],
    ["headers", "כותרת של הבקשה"],
    ["query", "פרמטר בכתובת"],
  ] as const,
  OPS = [
    ["equals", "שווה ל"],
    ["notEquals", "שונה מ"],
    ["in", "אחד מאלה"],
    ["startsWith", "מתחיל ב"],
    ["exists", "קיים"],
  ] as const,
  MODES = [
    ["new_thread", "שיחה חדשה בכל פעם"],
    ["continue", "תמיד אותה שיחה"],
    ["fresh_session", "אותה שיחה, והסוכן מתחיל נקי"],
  ] as const,
  RIGHTS = [
    ["full-access", "עושה הכול בלי לשאול"],
    ["auto", "שואל רק על דברים חריגים"],
    ["auto-accept-edits", "עורך קבצים לבד, ושואל על השאר"],
    ["approval-required", "שואל לפני כל פעולה"],
  ] as const,
  FOLDERS = [
    ["worktree", "בעותק נפרד של הקוד"],
    ["root", "בתיקייה של הפרויקט"],
    ["existing_worktree", "בתיקייה אחרת"],
  ] as const;
export const labelOf = (options: readonly (readonly [string, string])[], value: Value) =>
  options.find(([v]) => v === value)?.[1] ?? String(value);

export const nodes = (see: See): readonly NodeDef[] => {
  const trigger = (def: Pick<NodeDef, "type" | "title" | "hint" | "icon" | "fields">): NodeDef => ({
      ...def,
      group: "when",
      main: true,
      // A task always has one, so it is replaced and never deleted.
      fixed: true,
      single: true,
      inputs: [],
      outputs: [out(GO, "הפעלה")],
      power: "on",
      fields: [{ id: "on", type: "toggle", label: "המשימה פועלת", value: true }, ...def.fields],
    }),
    check = (
      def: Pick<NodeDef, "type" | "title" | "hint" | "icon" | "fields"> & Partial<NodeDef>,
    ): NodeDef => ({
      group: "check",
      main: true,
      inputs: [into(GO, "הפעלה")],
      outputs: [out(GO, "הפעלה")],
      ...def,
    }),
    step = (def: Omit<NodeDef, "fixed" | "single" | "main" | "group">): NodeDef => ({
      ...def,
      group: "then",
      main: true,
      fixed: true,
      single: true,
    });
  return [
    trigger({
      type: "at",
      title: "בשעה קבועה",
      hint: "רצה בשעה הזאת בכל אחד מהימים שנבחרו. אם המחשב היה כבוי ועברו יותר מעשר דקות, מחכים לפעם הבאה.",
      icon: "turn",
      fields: [
        { id: "time", type: "text", input: "time", label: "השעה", value: "08:00", placeholder: "" },
        { id: "days", type: "many", label: "באילו ימים", options: DAYS, value: ALL_DAYS },
      ],
    }),
    trigger({
      type: "every",
      title: "כל כמה זמן",
      hint: "רצה שוב ושוב, עם אותו מרווח בין הפעלה להפעלה.",
      icon: "retry",
      fields: [
        { id: "count", type: "number", label: "כל כמה", min: 1, max: 999, value: 1 },
        { id: "unit", type: "select", label: "יחידה", options: UNITS, value: UNITS[1][0] },
      ],
    }),
    trigger({
      type: "once",
      title: "פעם אחת",
      hint: "רצה פעם אחת במועד הזה. אחרי שהיא מצליחה היא נמחקת לבד מהרשימה.",
      icon: "calendar",
      fields: [
        {
          id: "wall",
          type: "text",
          input: "datetime-local",
          label: "מתי",
          value: "",
          placeholder: "",
        },
      ],
    }),
    trigger({
      type: "request",
      title: "בקשה מבחוץ",
      hint: "רצה בכל פעם שמשהו אחר שולח בקשה לכתובת של המשימה, כמו GitHub או טופס באתר. עד 60 בקשות בדקה.",
      icon: "globe",
      fields: [],
    }),
    check({
      type: "gate",
      title: "לבדוק לפני",
      hint: "פקודה שהמחשב מריץ לפני כל הפעלה, בתיקייה של הפרויקט או של השיחה שממשיכים. אם היא לא מצליחה תוך דקה, מדלגים על ההפעלה הזאת.",
      icon: "shield",
      single: true,
      fields: [
        {
          id: "script",
          type: "area",
          label: "הפקודה",
          value: "",
          placeholder: "git diff --quiet HEAD~1 -- docs",
        },
      ],
    }),
    check({
      type: "signed",
      title: "בדיקת הבקשה",
      hint: "קודם בודקים את החתימה, ואחר כך כמה זמן הבקשה חיכתה בזמן שהמחשב לא היה מחובר.",
      icon: "lock",
      fixed: true,
      single: true,
      fields: [
        {
          id: "age",
          type: "number",
          label: "כמה זמן בקשה יכולה לחכות",
          unset: "בלי הגבלה",
          min: 1,
          max: 1440,
          unit: "דקות",
          value: 60,
        },
      ],
    }),
    check({
      type: "if",
      title: "תנאי",
      hint: "ממשיכים רק אם הבקשה מתאימה. כשיש כמה תנאים, כולם צריכים להתקיים.",
      icon: "funnel",
      step: GO,
      fields: [
        { id: "place", type: "select", label: "איפה להסתכל", options: PLACES, value: "body" },
        {
          id: "name",
          type: "text",
          label: "שם השדה",
          hint: "אפשר להיכנס פנימה עם נקודה, כמו repository.name.",
          value: "",
          placeholder: "action",
        },
        { id: "op", type: "select", label: "מה צריך להיות שם", options: OPS, value: "equals" },
        {
          id: "value",
          type: "text",
          label: "הערך",
          hint: "ב'אחד מאלה' כותבים כמה ערכים עם פסיק ביניהם.",
          value: "",
          placeholder: "opened",
          when: (p) => p.op !== "exists",
        },
      ],
    }),
    check({
      type: "same",
      title: "כפילויות",
      hint: "לא שולחים פעמיים את אותו הדבר. מזהים אותו לפי שדה מהבקשה, בתוך סוגריים מסולסלים כפולים.",
      icon: "copy",
      single: true,
      fields: [
        {
          id: "replay",
          type: "text",
          label: "לוותר על בקשה שכבר טופלה, לפי",
          hint: "זוכרים כל בקשה שבוע.",
          value: "",
          placeholder: "{{body.id}}",
        },
        {
          id: "merge",
          type: "text",
          label: "לאחד בקשות שמגיעות יחד, לפי",
          hint: "מחכים קצת, ושולחים רק את האחרונה.",
          value: "",
          placeholder: "{{body.issue.number}}",
        },
        {
          id: "window",
          type: "number",
          label: "כמה זמן לחכות",
          min: 10,
          max: 3600,
          unit: "שניות",
          value: 120,
          when: (p) => String(p.merge ?? "").trim() !== "",
        },
      ],
    }),
    step({
      type: "what",
      title: "מה נשלח",
      hint: "ההודעה שהסוכן מקבל. כשיש בקשה מבחוץ, {{body}} הוא התוכן שלה, ו־{{body.title}} הוא שדה אחד ממנה.",
      icon: "text",
      inputs: [into(GO, "הפעלה")],
      outputs: [out(MESSAGE, "ההודעה")],
      fields: [
        { id: "title", type: "text", label: "שם המשימה", value: "", placeholder: "סיכום בוקר" },
        {
          id: "prompt",
          type: "area",
          label: "ההודעה",
          value: "",
          placeholder: "לעבור על מה שנפתח מאתמול ולכתוב סיכום קצר",
        },
      ],
    }),
    step({
      type: "chat",
      title: "לאן זה נשלח",
      hint: "הפרויקט, והשיחה שבה הסוכן עונה.",
      icon: "chat",
      inputs: [into(MESSAGE, "ההודעה")],
      outputs: [out(WORK, "העבודה")],
      fields: [
        { id: "project", type: "select", label: "הפרויקט", options: see.projects, value: "" },
        { id: "mode", type: "select", label: "איזו שיחה", options: MODES, value: "new_thread" },
        {
          id: "thread",
          type: "thread",
          label: "השיחה",
          hint: "אם מוחקים את השיחה הזאת, גם המשימה נמחקת.",
          none: "תיפתח שיחה בהפעלה הראשונה",
          project: "project",
          value: "",
          when: (p) => p.mode !== "new_thread",
        },
        {
          id: "busy",
          type: "select",
          label: "אם הסוכן באמצע עבודה",
          options: [
            ["queue", "מחכים שיסיים"],
            ["auto", "מוסיפים לעבודה שכבר רצה"],
          ],
          value: "queue",
          when: (p) => p.mode === "continue",
        },
      ],
    }),
    step({
      type: "agent",
      title: "מי עובד ואיך",
      hint: "המודל, מה מותר לו, ואיפה הוא עובד. בשיחה קיימת הכול לפי ההגדרות של השיחה עצמה.",
      icon: "robot",
      inputs: [into(WORK, "העבודה")],
      outputs: [out(WORK, "העבודה")],
      fields: [
        {
          id: "model",
          type: "model",
          label: "המודל",
          none: "המודל הרגיל של הפרויקט, כמו שהוא היום",
          value: null,
          when: (p) => p.bound !== true && p.named !== true,
        },
        // A saved task always names its model, so there is nothing to leave empty.
        {
          id: "model",
          type: "model",
          label: "המודל",
          value: null,
          when: (p) => p.bound !== true && p.named === true,
        },
        {
          id: "rights",
          type: "select",
          label: "הרשאות",
          options: RIGHTS,
          value: "full-access",
          when: (p) => p.bound !== true,
        },
        {
          id: "plan",
          type: "toggle",
          label: "רק לתכנן",
          hint: "הסוכן כותב תוכנית ולא מבצע אותה.",
          value: false,
          when: (p) => p.bound !== true,
        },
        {
          id: "folder",
          type: "select",
          label: "איפה הוא עובד",
          options: FOLDERS,
          value: "worktree",
          when: (p) => p.bound !== true,
        },
        {
          id: "path",
          type: "text",
          label: "התיקייה",
          value: "",
          placeholder: "C:/work/site",
          when: (p) => p.bound !== true && p.folder === "existing_worktree",
        },
        {
          id: "branch",
          type: "text",
          label: "הענף שממנו מתחילים",
          value: "main",
          placeholder: "main",
          when: (p) => p.bound !== true && p.folder === "worktree",
        },
        {
          id: "fresh",
          type: "toggle",
          label: "להביא קודם את הגרסה האחרונה",
          hint: "מהשרת שבו הקוד שמור, כמו GitHub.",
          value: true,
          when: (p) => p.bound !== true && p.folder === "worktree",
        },
      ],
    }),
    step({
      type: "done",
      title: "מה יוצא",
      hint: "הסוכן עונה בשיחה, ואפשר להמשיך אותה כרגיל.",
      icon: "check",
      inputs: [into(WORK, "העבודה")],
      outputs: [],
      fields: [],
    }),
  ];
};
