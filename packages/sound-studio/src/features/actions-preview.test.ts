import { expect, it, vi } from "vite-plus/test";
import { PipeEdit } from "../pipe-edit.ts";
import type { Values } from "../pipe.ts";
import type { Server } from "../server.ts";
import { actions } from "./actions.ts";
import { previewActions } from "./actions-preview.ts";
import { ALL, LIST, SETTLED, SETUP } from "./actions-saved.ts";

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
    nameOf: () => "Legion7i",
  } as unknown as Server;
  const edit = new PipeEdit(actions, server);
  edit.doc = doc;
  edit.base = base;
  edit.board.open(edit.toGraph(base));
  edit.check();
  return { edit, ask };
}

it("registers the Hebrew read-only preview tab on actions", () => {
  expect(actions.tabs).toHaveLength(1);
  expect(actions.tabs[0]?.id).toBe("preview");
  expect(actions.tabs[0]?.title).toBe("תצוגה מקדימה");
});

it("resolves manual order, wait/background setup, settle, stop-on-settle, and live draft edits without inventing a cwd", () => {
  const base: Values = {
    general: [
      {
        id: "install",
        name: "התקנה",
        command: "pnpm install",
        icon: "configure",
        runOnWorktreeCreate: true,
        async: false,
      },
      {
        id: "dev",
        name: "שרת פיתוח",
        command: "pnpm dev",
        icon: "play",
        runOnWorktreeCreate: false,
        stopOnSettle: true,
        previewUrl: "http://localhost:5173",
        autoOpenPreview: true,
      },
      {
        id: "cleanup",
        name: "ניקוי",
        command: "pnpm clean",
        icon: "debug",
        runOnWorktreeCreate: false,
        runOnSettle: true,
      },
    ],
    shortcuts: [{ id: "dev", keys: "mod+shift+d" }],
  };
  const { edit, ask } = makeEditor(base, ALL);
  edit.see.set("projects.all", [
    {
      name: "owner/repo-name",
      title: "T3 Code",
      ids: ["p1"],
      chosen: ["p1"],
      on: [{ env: "env-1", id: "p1" }],
    },
  ]);
  edit.see.setEach("actions.projects", [{ env: "env-1", data: [{ id: "p1", own: null }] }]);

  const initial = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });

  expect(initial.ready).toBe(true);
  expect(initial.origin).toBe("general");
  expect(initial.draftState).toBe("saved");
  expect(initial.workingDirectoryPath).toBeNull();
  // Never leak repository identifier as if it were a filesystem path.
  expect(initial.workingDirectoryNote).not.toContain("owner/repo-name");
  expect(initial.generalAdoptionNote).toContain("פרויקט אחד לפי הרשימה הכללית");

  expect(initial.manual.map((a) => [a.order, a.name, a.command])).toEqual([
    [1, "התקנה", "pnpm install"],
    [2, "שרת פיתוח", "pnpm dev"],
    [3, "ניקוי", "pnpm clean"],
  ]);
  expect(initial.manual[1]).toMatchObject({
    shortcut: "mod+shift+d",
    stopOnSettle: true,
    previewUrl: "http://localhost:5173",
    autoOpenPreview: true,
  });

  const [setupTrigger, settleTrigger] = initial.automatic;
  expect(setupTrigger.moment).toBe(SETUP);
  expect(setupTrigger.winner).toMatchObject({
    name: "התקנה",
    command: "pnpm install",
    wait: true,
    stopOnSettle: false,
  });
  expect(settleTrigger.moment).toBe(SETTLED);
  expect(settleTrigger.winner).toMatchObject({
    name: "ניקוי",
    command: "pnpm clean",
    wait: null,
  });
  expect(initial.stopOnSettle.map((a) => a.name)).toEqual(["שרת פיתוח"]);

  // Edit draft in memory: switch setup to background (wait=false), clear previewUrl (autoOpenPreview becomes false),
  // and reorder the menu chain so "cleanup" runs first.
  edit.board.setParam("action:install", "wait", false);
  edit.board.setParam("action:dev", "preview", "");
  edit.board.setParam("action:cleanup", "keys", "Mod+Shift+C");
  edit.board.replace({
    ...edit.board.graph,
    wires: [
      ...edit.board.graph.wires.filter((w) => w.out !== "next"),
      { from: LIST, out: "next", to: "action:cleanup", in: "in" },
      { from: "action:cleanup", out: "next", to: "action:install", in: "in" },
      { from: "action:install", out: "next", to: "action:dev", in: "in" },
    ],
  });
  const edited = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(edited.draftState).toBe("draft");
  expect(edited.automatic[0].winner?.wait).toBe(false);
  expect(edited.manual.map((a) => [a.order, a.name])).toEqual([
    [1, "ניקוי"],
    [2, "התקנה"],
    [3, "שרת פיתוח"],
  ]);
  expect(edited.manual[0]?.shortcut).toBe("mod+shift+c");
  expect(edited.manual[2]?.previewUrl).toBeNull();
  expect(edited.manual[2]?.autoOpenPreview).toBe(false);
  expect(ask).not.toHaveBeenCalled();
});

it("detects shadowed automatic triggers and draft validation problems", () => {
  const base: Values = {
    general: [
      {
        id: "first",
        name: "ראשונה",
        command: "pnpm a",
        icon: "play",
        runOnWorktreeCreate: true,
      },
      {
        id: "second",
        name: "שנייה",
        command: "pnpm b",
        icon: "play",
        runOnWorktreeCreate: true,
      },
    ],
    shortcuts: [],
  };
  const { edit } = makeEditor(base, ALL);

  const shadowed = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(shadowed.automatic[0].winner?.name).toBe("ראשונה");
  expect(shadowed.automatic[0].shadowed.map((s) => s.name)).toEqual(["שנייה"]);
  expect(shadowed.manual[1]?.shadowedMoments).toEqual([SETUP]);

  // Empty command and invalid shortcut surface as problems on the draft preview.
  edit.board.setParam("action:first", "command", "   ");
  edit.board.setParam("action:second", "keys", "mod+shift");
  const broken = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(broken.problems).toHaveLength(2);
  expect(broken.manual[0]?.problem).toBe("צריך לכתוב פקודה");
  expect(broken.manual[1]?.problem).toContain("הקיצור לא ברור");
});

it("tracks project inheritance vs project-own override across draft edits", () => {
  const base: Values = {
    general: [
      {
        id: "test",
        name: "בדיקות",
        command: "pnpm test",
        icon: "test",
        runOnWorktreeCreate: false,
      },
    ],
    shortcuts: [],
    "project.p1.actions": null,
    "project.p1.title": "הפרויקט שלי",
  };
  const { edit } = makeEditor(base, "p1");
  edit.see.set("projects.all", [
    {
      name: "p1",
      title: "הפרויקט שלי",
      ids: ["p1"],
      chosen: ["p1"],
      on: [{ env: "env-1", id: "p1" }],
    },
  ]);

  const inherited = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(inherited.origin).toBe("project-inherits");
  expect(inherited.originLabel).toContain("בירושה");

  // Editing an action automatically forks to a project-own list.
  edit.board.setParam("action:test", "command", "pnpm test --run");
  const overridden = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(overridden.origin).toBe("project-own");
  expect(overridden.originLabel).toContain("תדרוס את הרשימה הכללית");
  expect(overridden.manual[0]?.command).toBe("pnpm test --run");

  // Switching back to general list restores inheritance.
  edit.board.setParam(LIST, "use", "general");
  const reverted = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: edit.doc,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(reverted.origin).toBe("project-inherits");
  expect(reverted.manual[0]?.command).toBe("pnpm test");
});

it("returns ready=false before base settings are loaded", () => {
  const edit = new PipeEdit(actions, { has: () => false } as unknown as Server);
  const view = previewActions({
    graph: edit.board.graph,
    base: edit.base,
    see: edit.see,
    doc: ALL,
    reading: edit.reading,
    changes: edit.changes,
  });
  expect(view.ready).toBe(false);
});
