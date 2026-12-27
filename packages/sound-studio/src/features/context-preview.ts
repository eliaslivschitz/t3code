import type { StudioChange } from "@t3tools/client-runtime/studio/protocol";
import type { Graph } from "../board.ts";
import { count, fill, h } from "../dom.ts";
import type { Note, Reading, Values } from "../pipe.ts";
import { line, type Tab } from "../pipe-panel.ts";
import type { See } from "../see.ts";
import {
  isAll,
  isServer,
  LIKE,
  agentsOf,
  TAKES_SKILLS,
  ONLY_OURS,
  OF_MEMORY,
  RULES_LIMIT,
  LINK,
  MEMORY,
  modeOf,
  OWN,
  serverOf,
  type Mode,
} from "./context-saved.ts";

const MODE_LABELS: Readonly<Record<Mode, string>> = {
  always: "תמיד",
  "on-demand": "לפי דרישה",
  off: "כבוי",
};
const KIND_LABELS = {
  program: "תוכנה במחשב",
  address: "כתובת ברשת",
} as const;

const list = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ו־${names.at(-1)}`;
const some = (n: number, one: string, more: string) => (n === 1 ? one : `${count(n)}${more}`);

export type ContextOrigin = "global" | "inherited" | "overridden" | "project-same" | "project-only";

export interface PreviewMcpServer {
  readonly id: string;
  readonly nodeId: string;
  readonly mode: Mode;
  readonly origin: ContextOrigin;
  readonly originLabel: string;
  readonly kindLabel: string | null;
  readonly alerts: readonly string[];
  readonly notes: readonly string[];
}

export interface PreviewAgentServer {
  readonly id: string;
  readonly status: "blocked" | "active" | "controlled-by-t3";
  readonly detail: string;
  readonly alert: string | null;
}

export interface PreviewSkill {
  readonly name: string;
  readonly active: boolean;
  readonly origin: "global" | "inherited" | "overridden-on" | "overridden-off";
  readonly originLabel: string;
  readonly missing: boolean;
}

export interface ContextPreview {
  readonly ready: boolean;
  readonly doc: string;
  readonly scopeTitle: string;
  readonly draftState: "draft" | "saved";
  readonly draftLabel: string;
  readonly restartNote: string | null;
  readonly threadOverrideNote: string;
  readonly rules: {
    readonly nodeId: "rules";
    readonly active: boolean;
    readonly charCount: number;
    readonly lineCount: number;
    readonly overLimit: boolean;
    readonly summary: string;
    readonly projectFilesNote: string;
  };
  readonly t3Tools: {
    readonly nodeId: "ours";
    readonly linkPullRequests: boolean;
    readonly summary: string;
  };
  readonly memory: {
    readonly nodeId: "memory";
    readonly active: boolean;
    readonly summary: string;
  };
  readonly mcp: {
    readonly always: readonly PreviewMcpServer[];
    readonly onDemand: readonly PreviewMcpServer[];
    readonly off: readonly PreviewMcpServer[];
    readonly onlyOnDemandAgentsNote: string | null;
    readonly gortexNote: string | null;
    readonly elsewhere: readonly string[];
    readonly redactionNote: string;
  };
  readonly agentFiles: {
    readonly nodeId: "files";
    readonly catalogLoaded: boolean;
    readonly items: readonly PreviewAgentServer[];
    readonly note: string;
  };
  readonly skills: {
    readonly nodeId: "skills" | "skillsHere";
    readonly masterOn: boolean;
    readonly catalogLoaded: boolean;
    readonly active: readonly PreviewSkill[];
    readonly blocked: readonly PreviewSkill[];
    readonly dormantOverridesNote: string | null;
    readonly nativeSkillsAgentsNote: string | null;
    readonly summary: string;
  };
  readonly problems: readonly Note[];
  readonly safetyNote: string;
}

function serverMeta(see: See, id: string, doc: string) {
  const found = see.get("tools.about");
  return (
    found?.projects.find((p) => p.id === doc)?.servers.find((s) => s.id === id) ??
    found?.servers.find((s) => s.id === id)
  );
}

function onlyElsewhere(see: See) {
  if (see.env == null) return [];
  const all = see.each("tools.about") ?? [],
    here = new Set(all.flatMap((t) => (t.env === see.env ? t.data.servers : [])).map((s) => s.id));
  return [...new Set(all.flatMap((t) => t.data.servers.map((s) => s.id)))].filter(
    (id) => !here.has(id),
  );
}

/**
 * Pure read-only preview of effective MCP servers, skills, rules, memory, and agent-file servers
 * for the current draft. Respects server-side resolution semantics and redaction boundaries:
 * never exposes raw custom instructions text, MCP transport URLs/commands/secrets, or disk files.
 */
export function previewContext(input: {
  readonly graph: Graph;
  readonly base: Values | undefined;
  readonly see: See;
  readonly doc: string;
  readonly reading: Reading;
  readonly changes: readonly StudioChange[];
}): ContextPreview {
  const { graph, base, see, doc, reading, changes } = input,
    all = isAll(doc),
    rulesNode = graph.nodes.find((n) => n.id === "rules"),
    ready = base !== undefined && rulesNode !== undefined,
    scopeTitle = all ? "כל הפרויקטים (ברירת מחדל)" : `פרויקט: ${see.project(doc)}`,
    draftState = changes.length > 0 ? "draft" : "saved",
    draftLabel =
      changes.length > 0
        ? "לפי הטיוטה הנוכחית (כולל שינויים שטרם נשמרו)"
        : "לפי ההגדרות השמורות עכשיו",
    needsRestart = changes.some(({ path }) => ![MEMORY, OWN, LINK].includes(path)),
    restartNote = needsRestart
      ? "שינויים בשרתים או בסקילים נכנסים לשיחה פתוחה רק כשהסוכן שלה מתחיל שוב."
      : null;

  // 1. Rules (redacted: never echo raw text into the read-only preview).
  const rawOwn = String(rulesNode?.params.own ?? ""),
    trimmedOwn = rawOwn.trim(),
    charCount = trimmedOwn.length,
    lineCount = trimmedOwn ? trimmedOwn.split(/\r?\n/).length : 0,
    overLimit = rawOwn.length > RULES_LIMIT,
    rulesActive = charCount > 0,
    rulesSummary = rulesActive
      ? `${overLimit ? "חורגות ממגבלת 8,000 תווים · " : ""}פעילות בכל הפרויקטים (${count(charCount)} תווים · ${some(lineCount, "שורה אחת", " שורות")}). התוכן מוצג לעריכה רק בכרטיס ההוראות.`
      : "אין הוראות אישיות (נשלחות רק הוראות הפרויקט).";

  // 2. T3 tools & PR linking (global).
  const oursNode = graph.nodes.find((n) => n.id === "ours"),
    linkPullRequests = oursNode?.params.link !== false,
    t3ToolsSummary = linkPullRequests
      ? "פעילים לכל הסוכנים (כולל גישה לשרתים לפי דרישה) · בקשה לקישור PR פעילה בכל הפרויקטים."
      : "פעילים לכל הסוכנים (כולל גישה לשרתים לפי דרישה) · קישור PR כבוי (רק לפי בקשה מפורשת).";

  // 3. Continuity memory (global).
  const memoryNode = graph.nodes.find((n) => n.id === "memory"),
    memoryActive = memoryNode?.params.on === true,
    memorySummary = memoryActive
      ? "הזיכרון פעיל בכל הפרויקטים. תוכן הזיכרון לא מוצג בתצוגה המקדימה."
      : "כבוי בכל הפרויקטים.";

  // 4. Effective MCP servers.
  const aboutData = see.get("tools.about"),
    failed = aboutData?.failed ?? [],
    signIn = see.get("tools.signin") ?? [],
    serverNodes = graph.nodes
      .filter(isServer)
      .toSorted((a, b) => serverOf(a).localeCompare(serverOf(b))),
    always: PreviewMcpServer[] = [],
    onDemand: PreviewMcpServer[] = [],
    off: PreviewMcpServer[] = [];

  for (const node of serverNodes) {
    const id = serverOf(node),
      mode = modeOf(node.params) ?? "off",
      meta = serverMeta(see, id, doc),
      isOwn = node.params.own === true,
      generalMode = node.params.general as Mode | undefined;

    let origin: ContextOrigin, originLabel: string;
    if (all) {
      origin = "global";
      const others = meta?.others ?? 0;
      originLabel = others
        ? `הגדרה כללית · שונה ב־${others === 1 ? "פרויקט אחד" : `${count(others)} פרויקטים`}`
        : "הגדרה כללית";
    } else if (isOwn) {
      origin = "project-only";
      originLabel = "מוגדר רק בפרויקט הזה";
    } else if (node.params.use === LIKE) {
      origin = "inherited";
      originLabel = "בירושה מכל הפרויקטים";
    } else if (generalMode !== undefined && node.params.use !== generalMode) {
      origin = "overridden";
      originLabel = `דריסה בפרויקט (במקום ${MODE_LABELS[generalMode]} בכל הפרויקטים)`;
    } else {
      origin = "project-same";
      originLabel = "מוגדר בפרויקט (זהה לכל הפרויקטים)";
    }

    const alerts: string[] = [],
      notes: string[] = [],
      broke = failed.filter(
        (f) => f.id === id && f.from !== "agent" && (f.projectId === null || f.projectId === doc),
      );

    if (mode === "off") {
      if (all && memoryActive && OF_MEMORY.includes(id))
        alerts.push("כבוי גם עבור הזיכרון · העותקים מחכים");
    } else {
      if (signIn.includes(id) && !isOwn) alerts.push("דרושה התחברות מחדש");
      if (mode === "always" && broke.length)
        alerts.push(`לא עלה בפעם האחרונה ב־${list([...new Set(broke.map((f) => f.agent))])}`);
      if (memoryActive && OF_MEMORY.includes(id)) notes.push("משמש גם את הזיכרון של T3 Code");
    }

    const entry: PreviewMcpServer = {
      id,
      nodeId: node.id,
      mode,
      origin,
      originLabel,
      kindLabel: meta ? KIND_LABELS[meta.kind] : null,
      alerts,
      notes,
    };
    if (mode === "always") always.push(entry);
    else if (mode === "on-demand") onDemand.push(entry);
    else off.push(entry);
  }

  const onlyOursAgents = agentsOf(see, (driver) => ONLY_OURS.includes(driver)),
    onlyOnDemandAgentsNote =
      onlyOursAgents.length && always.length
        ? `${list(onlyOursAgents)} לא מקבלים שרתים בטעינה קבועה · רק לפי דרישה.`
        : null,
    gortex = reading.values.gortex ?? base?.gortex,
    gortexNote = gortex
      ? `Gortex: מופעל רק לכל שיחה בנפרד בתפריט השיחה (${gortex === "ready" ? "זמין" : `לא מותקן ${see.at}`}).`
      : null,
    elsewhere = onlyElsewhere(see);

  // 5. Agent's own MCP servers (files / agents.off).
  const filesNode = graph.nodes.find((n) => n.id === "files"),
    agentBlocked = ((filesNode?.params.off ?? []) as readonly string[]).toSorted((a, b) =>
      a.localeCompare(b),
    ),
    agentCatalog = see.get("tools.agents"),
    t3ServerIds = new Set(serverNodes.map(serverOf)),
    agentFailedById = new Map<string, string[]>();
  for (const f of failed) {
    if (f.from !== "agent") continue;
    const prev = agentFailedById.get(f.id) ?? [];
    if (!prev.includes(f.agent)) prev.push(f.agent);
    agentFailedById.set(f.id, prev);
  }
  const allAgentNames = [
      ...new Set([...agentBlocked, ...(agentCatalog ?? []), ...agentFailedById.keys()]),
    ].toSorted((a, b) => a.localeCompare(b)),
    agentItems: PreviewAgentServer[] = allAgentNames.map((id) => {
      const blocked = agentBlocked.includes(id),
        failedAgents = agentFailedById.get(id),
        alert =
          !blocked && failedAgents?.length ? `לא עלה בפעם האחרונה ב־${list(failedAgents)}` : null;
      if (blocked && t3ServerIds.has(id)) {
        return {
          id,
          status: "controlled-by-t3",
          detail: "נמצא ברשימת החסימה, אך נשלט ע״י המתג של T3 Code (רשימת החסימה לא חלה עליו)",
          alert: null,
        };
      }
      if (blocked) {
        return {
          id,
          status: "blocked",
          detail: "נחסם ב־Claude וב־Codex (הקבצים במחשב לא משתנים; משותף לכל הפרויקטים)",
          alert: null,
        };
      }
      return {
        id,
        status: "active",
        detail: "נטען ישירות מקובצי הסוכן",
        alert,
      };
    });

  // 6. Effective skills (exact case-insensitive merge semantics matching mergeProjectDisabledSkills).
  const skillsNodeId = all ? "skills" : "skillsHere",
    skillsNode = graph.nodes.find((n) => n.id === skillsNodeId),
    masterOn = skillsNode?.params.on === true,
    knownSkills = see.get("tools.skills"),
    skillsCatalogLoaded = knownSkills !== undefined,
    knownLower = new Map((knownSkills ?? []).map((s) => [s.toLowerCase(), s])),
    generalOffList = all
      ? ((skillsNode?.params.off ?? []) as readonly string[])
      : ((skillsNode?.params.general ?? []) as readonly string[]),
    projectOffList = all ? [] : ((skillsNode?.params.off ?? []) as readonly string[]),
    projectBackList = all ? [] : ((skillsNode?.params.back ?? []) as readonly string[]),
    generalOffSet = new Set(generalOffList.map((s) => s.toLowerCase())),
    projectOffSet = new Set(projectOffList.map((s) => s.toLowerCase())),
    projectBackSet = new Set(projectBackList.map((s) => s.toLowerCase())),
    // Collect every canonical skill name (case-insensitively deduplicated).
    canonicalByLower = new Map<string, string>();
  for (const name of [
    ...(knownSkills ?? []),
    ...generalOffList,
    ...projectOffList,
    ...projectBackList,
  ]) {
    const key = name.toLowerCase();
    if (!canonicalByLower.has(key)) canonicalByLower.set(key, knownLower.get(key) ?? name);
  }

  const activeSkills: PreviewSkill[] = [],
    blockedSkills: PreviewSkill[] = [];
  if (masterOn) {
    for (const [lower, name] of [...canonicalByLower.entries()].toSorted((a, b) =>
      a[1].localeCompare(b[1]),
    )) {
      const missing = skillsCatalogLoaded && !knownLower.has(lower),
        inGeneralOff = generalOffSet.has(lower),
        inProjectOff = projectOffSet.has(lower),
        inProjectBack = projectBackSet.has(lower);
      if (all) {
        if (inGeneralOff) {
          blockedSkills.push({
            name,
            active: false,
            origin: "global",
            originLabel: "חסום בכל הפרויקטים",
            missing,
          });
        } else {
          activeSkills.push({
            name,
            active: true,
            origin: "global",
            originLabel: "פעיל בכל הפרויקטים",
            missing,
          });
        }
      } else {
        // Matches contextHandlers.ts + mergeProjectDisabledSkills: projectOff overrides projectBack.
        if (inProjectOff) {
          blockedSkills.push({
            name,
            active: false,
            origin: inGeneralOff ? "inherited" : "overridden-off",
            originLabel: inGeneralOff ? "חסום (גם בכל הפרויקטים)" : "חסום רק בפרויקט הזה (דריסה)",
            missing,
          });
        } else if (inGeneralOff && inProjectBack) {
          activeSkills.push({
            name,
            active: true,
            origin: "overridden-on",
            originLabel: "נכנס מחדש בפרויקט הזה (דריסה)",
            missing,
          });
        } else if (inGeneralOff) {
          blockedSkills.push({
            name,
            active: false,
            origin: "inherited",
            originLabel: "חסום בירושה מכל הפרויקטים",
            missing,
          });
        } else {
          activeSkills.push({
            name,
            active: true,
            origin: "inherited",
            originLabel: "פעיל בירושה מכל הפרויקטים",
            missing,
          });
        }
      }
    }
  }

  const nativeSkillsAgents = agentsOf(see, (driver) => !TAKES_SKILLS.includes(driver)),
    nativeSkillsAgentsNote = nativeSkillsAgents.length
      ? `${list(nativeSkillsAgents)}: הסקילים שהם טוענים בעצמם נשארים בכל בחירה.${masterOn ? "" : " סקיל שמוזכר בהודעה לא נפתח גם אצלם."}`
      : null,
    dormantOverridesNote =
      !masterOn && !all && (projectOffList.length > 0 || projectBackList.length > 0)
        ? `שמורות בחירות פרויקט (${projectOffList.length ? `${count(projectOffList.length)} בחוץ` : ""}${projectOffList.length && projectBackList.length ? " · " : ""}${projectBackList.length ? `${count(projectBackList.length)} נכנסים` : ""}), אך אינן פעילות כל עוד הסקילים כבויים בכל הפרויקטים.`
        : null,
    skillsSummary = !masterOn
      ? "כבוי בכל הפרויקטים · לא נשלח אף סקיל."
      : !skillsCatalogLoaded
        ? `פעיל · רשימת הסקילים במחשב טרם נטענה${blockedSkills.length ? ` (${some(blockedSkills.length, "אחד חסום", " חסומים")})` : ""}.`
        : `${some(activeSkills.length, "סקיל אחד פעיל", " סקילים פעילים")} · ${some(blockedSkills.length, "אחד חסום", " חסומים")}. בהתחלה נכנסים רק השם והתיאור הקצר.`;

  return {
    ready,
    doc,
    scopeTitle,
    draftState,
    draftLabel,
    restartNote,
    threadOverrideNote:
      "בשיחה ספציפית ייתכנו דריסות נפרדות בתפריט השיחה (MCP servers / Skills) שאינן משתקפות כאן.",
    rules: {
      nodeId: "rules",
      active: rulesActive,
      charCount,
      lineCount,
      overLimit,
      summary: rulesSummary,
      projectFilesNote:
        "קבצי הוראות של הפרויקט (כגון AGENTS.md) נקראים ישירות ע״י הסוכן מהתיקייה ואינם מוצגים כאן.",
    },
    t3Tools: {
      nodeId: "ours",
      linkPullRequests,
      summary: t3ToolsSummary,
    },
    memory: {
      nodeId: "memory",
      active: memoryActive,
      summary: memorySummary,
    },
    mcp: {
      always,
      onDemand,
      off,
      onlyOnDemandAgentsNote,
      gortexNote,
      elsewhere,
      redactionNote:
        "שמות ומצבי זמינות בלבד: פקודות הפעלה, כתובות URL, כותרות, מפתחות וסודות של שרתים מוסתרים ואינם נחשפים בסטודיו.",
    },
    agentFiles: {
      nodeId: "files",
      catalogLoaded: agentCatalog !== undefined,
      items: agentItems,
      note:
        agentCatalog === undefined
          ? "לא התקבלה רשימת שרתים מקובצי הסוכן. חסימות כאן חלות רק על Claude ו־Codex."
          : agentItems.length === 0
            ? "לא נמצאו שרתים מקובצי הסוכן שניתן לחסום מכאן."
            : "חסימות כאן חלות רק על Claude ו־Codex ואינן משנות את הקבצים במחשב.",
    },
    skills: {
      nodeId: skillsNodeId,
      masterOn,
      catalogLoaded: skillsCatalogLoaded,
      active: activeSkills,
      blocked: blockedSkills,
      dormantOverridesNote,
      nativeSkillsAgentsNote,
      summary: skillsSummary,
    },
    problems: reading.problems,
    safetyNote:
      "תצוגה מקדימה לקריאה בלבד של הטיוטה הנוכחית. לא נשמרות הגדרות, לא מופעלים שרתים ולא נחשפים סודות.",
  };
}

function renderServerSection(
  title: string,
  items: readonly PreviewMcpServer[],
  emptyText: string,
  desk: Parameters<Tab["open"]>[0],
) {
  return [
    h("h3", {}, `${title} (${count(items.length)})`),
    items.length
      ? items.map((item) => {
          const detail = [item.originLabel, item.kindLabel, ...item.notes, ...item.alerts]
            .filter(Boolean)
            .join(" · ");
          return line(
            desk,
            { node: item.nodeId, text: detail },
            { title: item.id, look: item.alerts.length ? "warn" : "" },
          );
        })
      : h("small", { class: "dim" }, emptyText),
  ];
}

function renderSkillList(
  heading: string,
  skills: readonly PreviewSkill[],
  nodeId: "skills" | "skillsHere",
  desk: Parameters<Tab["open"]>[0],
) {
  if (!skills.length) return undefined;
  return [
    h("h3", {}, `${heading} (${count(skills.length)})`),
    skills.map((skill) =>
      line(
        desk,
        {
          node: nodeId,
          text: [skill.originLabel, skill.missing ? "לא נמצא במחשב הזה" : ""]
            .filter(Boolean)
            .join(" · "),
        },
        { title: skill.name, look: skill.missing ? "warn" : "" },
      ),
    ),
  ];
}

/** Read-only Hebrew preview tab of effective MCP servers, skills, rules, and inheritance/overrides. */
export const CONTEXT_PREVIEW: Tab = {
  id: "preview",
  title: "תצוגה מקדימה",
  open(desk) {
    const body = h("div", { class: "pipe-summary" }),
      el = h("div", { class: "pipe-state" }, body);

    return {
      el,
      update() {
        const view = previewContext({
          graph: desk.board.graph,
          base: desk.base,
          see: desk.see,
          doc: desk.doc,
          reading: desk.reading,
          changes: desk.changes,
        });
        if (!view.ready) {
          fill(body, h("p", { class: "empty" }, "טוען את ההקשר..."));
          return;
        }

        fill(
          body,
          h("h3", {}, "הטיוטה הנוכחית"),
          h(
            "div",
            { class: "item" },
            h(
              "span",
              { class: "grow" },
              h("strong", {}, view.scopeTitle),
              h("small", {}, [view.draftLabel, view.threadOverrideNote].join(" · ")),
              view.restartNote ? h("small", { class: "warn" }, view.restartNote) : undefined,
            ),
          ),
          view.problems.length
            ? h(
                "small",
                { class: "bad" },
                `יש ${view.problems.length === 1 ? "בעיה אחת" : `${count(view.problems.length)} בעיות`} בטיוטה שיידרשו תיקון לפני שמירה.`,
              )
            : undefined,

          h("h3", {}, "הוראות, זיכרון וכלים מובנים"),
          line(
            desk,
            {
              node: view.rules.nodeId,
              text: `${view.rules.summary} ${view.rules.projectFilesNote}`,
            },
            {
              title: view.rules.active ? "הוראות אישיות · פעיל" : "הוראות אישיות · ריק",
              look: view.rules.overLimit ? "bad" : "",
            },
          ),
          line(
            desk,
            { node: view.t3Tools.nodeId, text: view.t3Tools.summary },
            { title: "הכלים של T3 Code · תמיד פעיל" },
          ),
          line(
            desk,
            { node: view.memory.nodeId, text: view.memory.summary },
            { title: view.memory.active ? "זיכרון בין שיחות · פעיל" : "זיכרון בין שיחות · כבוי" },
          ),

          renderServerSection(
            "שרתי MCP · נטענים תמיד",
            view.mcp.always,
            "אין שרתים בטעינה קבועה",
            desk,
          ),
          view.mcp.onlyOnDemandAgentsNote
            ? h("small", { class: "warn" }, view.mcp.onlyOnDemandAgentsNote)
            : undefined,
          renderServerSection(
            "שרתי MCP · לפי דרישה",
            view.mcp.onDemand,
            "אין שרתים לפי דרישה",
            desk,
          ),
          renderServerSection("שרתי MCP · כבויים", view.mcp.off, "אין שרתים כבויים", desk),
          view.mcp.gortexNote
            ? h(
                "div",
                { class: "item" },
                h("span", { class: "grow" }, h("small", {}, view.mcp.gortexNote)),
              )
            : undefined,
          view.mcp.elsewhere.length
            ? h(
                "div",
                { class: "item" },
                h(
                  "span",
                  { class: "grow" },
                  h("strong", {}, "מוגדרים רק במחשב אחר"),
                  h("small", {}, view.mcp.elsewhere.join(", ")),
                ),
              )
            : undefined,
          h("p", { class: "dim small about" }, view.mcp.redactionNote),

          h("h3", {}, "שרתים מקובצי הסוכן"),
          view.agentFiles.items.length
            ? view.agentFiles.items.map((item) =>
                line(
                  desk,
                  {
                    node: view.agentFiles.nodeId,
                    text: [item.detail, item.alert].filter(Boolean).join(" · "),
                  },
                  {
                    title: `${item.id} · ${item.status === "blocked" ? "חסום" : item.status === "controlled-by-t3" ? "נשלט ע״י T3" : "פעיל"}`,
                    look: item.alert || item.status === "controlled-by-t3" ? "warn" : "",
                  },
                ),
              )
            : line(
                desk,
                { node: view.agentFiles.nodeId, text: view.agentFiles.note },
                { title: "השרתים של הסוכן" },
              ),

          h("h3", {}, "סקילים"),
          line(
            desk,
            {
              node: view.skills.nodeId,
              text: [
                view.skills.summary,
                view.skills.dormantOverridesNote,
                view.skills.nativeSkillsAgentsNote,
              ]
                .filter(Boolean)
                .join(" · "),
            },
            { title: view.skills.masterOn ? "סקילים · פעיל" : "סקילים · כבוי בכל הפרויקטים" },
          ),
          renderSkillList("סקילים פעילים", view.skills.active, view.skills.nodeId, desk),
          renderSkillList("סקילים חסומים", view.skills.blocked, view.skills.nodeId, desk),

          h("p", { class: "dim small about" }, view.safetyNote),
        );
      },
    };
  },
};
