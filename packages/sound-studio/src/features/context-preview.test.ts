import { expect, it, vi } from "vite-plus/test";
import { PipeEdit } from "../pipe-edit.ts";
import type { Values } from "../pipe.ts";
import type { Server } from "../server.ts";
import { context } from "./context.ts";
import { previewContext } from "./context-preview.ts";
import { ALL, LINK, MEMORY, OWN } from "./context-saved.ts";

function makeEditor(base: Values, doc = ALL) {
  const ask = vi.fn(() => Promise.reject(new Error("read-only preview must not call server.ask")));
  const server = {
    env: "env-1",
    home: "env-1",
    envs: [
      {
        id: "env-1",
        label: "Legion7i",
        state: "on",
        shares: true,
        can: { settings: true, operate: true, providers: true },
      },
      {
        id: "env-2",
        label: "MacBook",
        state: "on",
        shares: true,
        can: { settings: true, operate: true, providers: true },
      },
    ],
    here: {
      id: "env-1",
      label: "Legion7i",
      state: "on",
      shares: true,
      can: { settings: true, operate: true, providers: true },
    },
    has: () => false,
    ask,
    nameOf: (id: string | null | undefined) => (id === "env-1" ? "Legion7i" : "MacBook"),
  } as unknown as Server;
  const edit = new PipeEdit(context, server);
  edit.doc = doc;
  edit.base = base;
  edit.board.open(edit.toGraph(base));
  edit.check();
  return { edit, ask };
}

it("registers the Hebrew read-only preview tab on context", () => {
  expect(context.tabs).toHaveLength(1);
  expect(context.tabs[0]?.id).toBe("preview");
  expect(context.tabs[0]?.title).toBe("תצוגה מקדימה");
});

it("resolves effective MCP servers, inheritance/overrides, health alerts, and redacts raw instructions", () => {
  const secretRule = "NEVER_ECHO_THIS_SECRET_LINE\nSecond private rule";
  const base: Values = {
    [OWN]: secretRule,
    [MEMORY]: true,
    [LINK]: false,
    servers: [
      { id: "github", use: "always" },
      { id: "honcho", use: "on-demand" },
      { id: "linear", use: "off" },
    ],
    "skills.on": true,
    "skills.off": ["CodeReview", "LegacySkill"],
    "agents.off": ["local-agent-mcp", "github"],
    gortex: "ready",
    "project.p1.servers": [
      { id: "linear", use: "always" },
      { id: "proj-db", use: "on-demand", own: true },
    ],
    "project.p1.skills.off": ["deploy"],
    "project.p1.skills.on": ["codereview"],
  };
  const { edit, ask } = makeEditor(base, "p1");
  edit.see.set("projects.all", [
    {
      name: "p1",
      title: "אפליקציית מובייל",
      ids: ["p1"],
      chosen: ["p1"],
      on: [{ env: "env-1", id: "p1" }],
    },
  ]);
  edit.see.set("models", [
    { id: "pi-1", name: "Pi", driver: "pi", ready: true, tellsUsage: false, models: [] },
    {
      id: "ag-1",
      name: "Antigravity",
      driver: "antigravity",
      ready: true,
      tellsUsage: false,
      models: [],
    },
  ]);
  edit.see.set("tools.about", {
    servers: [
      { id: "github", kind: "address", others: 0 },
      { id: "honcho", kind: "program", others: 0 },
      { id: "linear", kind: "address", others: 1 },
    ],
    projects: [
      {
        id: "p1",
        choices: 4,
        servers: [{ id: "proj-db", kind: "program", others: 0 }],
      },
    ],
    locked: [],
    failed: [
      { id: "linear", agent: "Codex", from: "settings", projectId: "p1", canTurnOff: false },
      { id: "broken-agent", agent: "Claude", from: "agent", projectId: null, canTurnOff: false },
    ],
  });
  edit.see.setEach("tools.about", [
    {
      env: "env-1",
      data: edit.see.get("tools.about")!,
    },
    {
      env: "env-2",
      data: {
        servers: [{ id: "mac-only", kind: "program", others: 0 }],
        projects: [],
        locked: [],
        failed: [],
      },
    },
  ]);
  edit.see.set("tools.signin", ["github"]);
  edit.see.set("tools.agents", ["local-agent-mcp", "cursor-docs"]);
  edit.see.set("tools.skills", ["CodeReview", "Deploy", "TDD"]);

  const view = previewContext({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });

  expect(view.ready).toBe(true);
  expect(view.scopeTitle).toBe("פרויקט: אפליקציית מובייל");
  expect(view.draftState).toBe("saved");

  // Rules: active metadata without echoing raw instruction text.
  expect(view.rules.active).toBe(true);
  expect(view.rules.charCount).toBe(secretRule.length);
  expect(view.rules.lineCount).toBe(2);
  expect(JSON.stringify(view)).not.toContain("NEVER_ECHO_THIS_SECRET_LINE");

  // T3 tools & memory.
  expect(view.t3Tools.linkPullRequests).toBe(false);
  expect(view.memory.active).toBe(true);

  // MCP servers: inherited vs overridden vs project-only.
  expect(view.mcp.always.map((s) => [s.id, s.origin, s.kindLabel])).toEqual([
    ["github", "inherited", "כתובת ברשת"],
    ["linear", "overridden", "כתובת ברשת"],
  ]);
  expect(view.mcp.always[0]?.alerts).toContain("דרושה התחברות מחדש");
  expect(view.mcp.always[1]?.originLabel).toContain("במקום כבוי בכל הפרויקטים");
  expect(view.mcp.always[1]?.alerts[0]).toContain("Codex");
  expect(view.mcp.onDemand.map((s) => [s.id, s.origin])).toEqual([
    ["honcho", "inherited"],
    ["proj-db", "project-only"],
  ]);
  expect(view.mcp.onDemand[0]?.notes).toContain("משמש גם את הזיכרון של T3 Code");
  expect(view.mcp.onlyOnDemandAgentsNote).toContain("Pi");
  expect(view.mcp.gortexNote).toContain("זמין");
  expect(view.mcp.elsewhere).toEqual(["mac-only"]);

  // Agent's own MCP servers: respects isAgentMcpServerOff precedence & includes failed agent server.
  expect(view.agentFiles.items).toEqual([
    expect.objectContaining({
      id: "broken-agent",
      status: "active",
      alert: expect.stringContaining("Claude"),
    }),
    expect.objectContaining({ id: "cursor-docs", status: "active", alert: null }),
    expect.objectContaining({ id: "github", status: "controlled-by-t3" }),
    expect.objectContaining({ id: "local-agent-mcp", status: "blocked" }),
  ]);

  // Skills: exact case-insensitive merge (CodeReview re-enabled by project, Deploy disabled by project, LegacySkill inherited off & missing).
  expect(view.skills.masterOn).toBe(true);
  expect(view.skills.active.map((s) => [s.name, s.origin, s.missing])).toEqual([
    ["CodeReview", "overridden-on", false],
    ["TDD", "inherited", false],
  ]);
  expect(view.skills.blocked.map((s) => [s.name, s.origin, s.missing])).toEqual([
    ["Deploy", "overridden-off", false],
    ["LegacySkill", "inherited", true],
  ]);
  expect(view.skills.nativeSkillsAgentsNote).toContain("Antigravity");

  // Draft edit: changing only memory does NOT trigger restart note; changing a server DOES.
  edit.board.setParam("memory", "on", false);
  const afterMemoryEdit = previewContext({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(afterMemoryEdit.draftState).toBe("draft");
  expect(afterMemoryEdit.memory.active).toBe(false);
  expect(afterMemoryEdit.restartNote).toBeNull();

  edit.board.setParam("server:github", "use", "off");
  const afterServerEdit = previewContext({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(afterServerEdit.restartNote).not.toBeNull();
  expect(afterServerEdit.mcp.off.map((s) => [s.id, s.origin])).toEqual([["github", "overridden"]]);
  expect(ask).not.toHaveBeenCalled();
});

it("handles global skills off, dormant project overrides, memory-coupled off server, and unloaded catalogs", () => {
  const base: Values = {
    [OWN]: "   ",
    [MEMORY]: true,
    [LINK]: true,
    servers: [{ id: "honcho", use: "off" }],
    "skills.on": false,
    "skills.off": ["a"],
    "agents.off": [],
    gortex: null,
    "project.p1.servers": [],
    "project.p1.skills.off": ["b"],
    "project.p1.skills.on": ["a"],
  };
  const { edit: generalEdit } = makeEditor(base, ALL);
  const generalView = previewContext({
    graph: generalEdit.board.graph,
    base: generalEdit.base,
    see: generalEdit.see,
    doc: generalEdit.doc,
    reading: generalEdit.reading,
    changes: generalEdit.changes,
  });
  expect(generalView.rules.active).toBe(false);
  expect(generalView.mcp.off[0]?.alerts).toContain("כבוי גם עבור הזיכרון · העותקים מחכים");
  expect(generalView.skills.masterOn).toBe(false);
  expect(generalView.skills.active).toEqual([]);
  expect(generalView.skills.blocked).toEqual([]);
  expect(generalView.skills.catalogLoaded).toBe(false);
  expect(generalView.agentFiles.catalogLoaded).toBe(false);

  const { edit: projectEdit } = makeEditor(base, "p1");
  const projectView = previewContext({
    graph: projectEdit.board.graph,
    base: projectEdit.base,
    see: projectEdit.see,
    doc: projectEdit.doc,
    reading: projectEdit.reading,
    changes: projectEdit.changes,
  });
  expect(projectView.skills.dormantOverridesNote).toContain("1 בחוץ");
  expect(projectView.skills.dormantOverridesNote).toContain("1 נכנסים");
});

it("gives project off precedence if a skill appears in both project off and back lists, and flags >8000 char rules", () => {
  const base: Values = {
    [OWN]: "א".repeat(8005),
    [MEMORY]: false,
    [LINK]: true,
    servers: [],
    "skills.on": true,
    "skills.off": ["alpha"],
    "agents.off": [],
    gortex: null,
    "project.p1.servers": [],
    "project.p1.skills.off": ["Alpha"],
    "project.p1.skills.on": ["alpha"],
  };
  const { edit } = makeEditor(base, "p1");
  edit.see.set("tools.skills", ["Alpha"]);
  const view = previewContext({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(view.rules.overLimit).toBe(true);
  expect(view.problems).toHaveLength(1);
  expect(view.skills.active).toEqual([]);
  expect(view.skills.blocked.map((s) => s.name)).toEqual(["Alpha"]);
});
