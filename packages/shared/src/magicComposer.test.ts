import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type MagicComposerFlow,
  type MagicComposerRouteTask,
} from "@t3tools/contracts/magicComposer";

import {
  cleanMagicComposerOverride,
  editMagicComposerOverride,
  magicComposerProjectKey,
  materializeMagicComposerTasks,
  resolveMagicComposerSettings,
  shouldSkipMagicAssess,
} from "./magicComposer.ts";

const routeTask = (
  id: string,
  text: string,
  start: number,
  end: number,
  extra: Partial<MagicComposerRouteTask> = {},
): MagicComposerRouteTask => ({
  id,
  title: id,
  text,
  start,
  end,
  destination: { _tag: "here" },
  confidence: 1,
  ...extra,
});

const explicitTask = (
  id: string,
  text: string,
  sourceRanges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
  extra: Partial<MagicComposerRouteTask> = {},
): MagicComposerRouteTask => ({
  id,
  title: id,
  text,
  sourceRanges,
  destination: { _tag: "here" },
  confidence: 1,
  ...extra,
});

describe("shouldSkipMagicAssess", () => {
  it("skips only blank drafts and native slash or bang commands", () => {
    assert.isTrue(shouldSkipMagicAssess("", "existing"));
    assert.isTrue(shouldSkipMagicAssess("  \n\t", "new"));
    assert.isTrue(shouldSkipMagicAssess("/compact", "existing"));
    assert.isTrue(shouldSkipMagicAssess("!git status", "new"));
    assert.isTrue(
      shouldSkipMagicAssess(
        "/run this long slash command with enough arguments to exceed the draft threshold",
        "existing",
      ),
    );
    assert.isTrue(
      shouldSkipMagicAssess(
        "!run this long bang command with enough arguments to exceed the draft threshold",
        "new",
      ),
    );
    assert.isFalse(shouldSkipMagicAssess("המשך", "existing"));
    assert.isFalse(shouldSkipMagicAssess("מאשר", "new"));
    assert.isFalse(shouldSkipMagicAssess("continue", "existing"));
    assert.isFalse(shouldSkipMagicAssess("Fix typo", "existing"));
    assert.isFalse(shouldSkipMagicAssess("Short prompt 25 chars!!", "existing"));
    assert.isFalse(shouldSkipMagicAssess("Short prompt 25 chars!!", "new"));
    assert.isFalse(
      shouldSkipMagicAssess(
        "1. Fix the login timeout bug\n2. Add dark mode to the billing page",
        "existing",
      ),
    );
    assert.isFalse(shouldSkipMagicAssess("Refactor the Postgres connection pool", "new"));
  });
});

describe("materializeMagicComposerTasks", () => {
  it("keeps ordered task spans and includes only declared earlier shared text", () => {
    const prefix = "🧭 בקשה משותפת.\r\n";
    const text = `${prefix}בדוק A. בדוק B.`;
    const split = text.indexOf("בדוק B.");
    const tasks = [
      routeTask("a", text.slice(0, split), 0, split, {
        destination: { _tag: "here" },
        relation: "sequence",
      }),
      routeTask("b", text.slice(split), split, text.length, {
        destination: { _tag: "new", projectId: ProjectId.make("project-b") },
        sharedRanges: [{ start: 0, end: prefix.length }],
        relation: "sequence",
      }),
    ];

    const result = materializeMagicComposerTasks(text, tasks);
    assert.deepStrictEqual(
      result?.map(({ task }) => task.id),
      ["a", "b"],
    );
    assert.deepStrictEqual(
      result?.map(({ text: materialized }) => materialized),
      [text.slice(0, split), `${prefix}${text.slice(split)}`],
    );
  });

  it("rejects noncanonical task spans, duplicate IDs, and shared ranges that overlap or point forward", () => {
    const text = "alpha beta gamma";
    const firstEnd = text.indexOf("beta");
    const secondEnd = text.indexOf("gamma");
    const first = routeTask("a", text.slice(0, firstEnd), 0, firstEnd);
    const second = routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd);
    const last = routeTask("c", text.slice(secondEnd), secondEnd, text.length);
    const valid = [first, second, last];

    for (const invalid of [
      [second, first, last],
      [first, routeTask("b", text.slice(firstEnd + 1, secondEnd), firstEnd + 1, secondEnd), last],
      [first, routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd + 1), last],
      [first, second, routeTask("b", text.slice(secondEnd), secondEnd, text.length)],
      [first, routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, firstEnd), last],
      [
        first,
        routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd, {
          sharedRanges: [
            { start: 0, end: 2 },
            { start: 1, end: 3 },
          ],
        }),
        last,
      ],
      [
        first,
        routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd, {
          sharedRanges: [
            { start: 3, end: 4 },
            { start: 0, end: 2 },
          ],
        }),
        last,
      ],
      [
        first,
        routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd, {
          sharedRanges: [{ start: secondEnd, end: text.length }],
        }),
        last,
      ],
      [
        routeTask("a", text.slice(0, firstEnd), 0, firstEnd, {
          sharedRanges: [{ start: 0, end: 1 }],
        }),
        second,
        last,
      ],
      [
        first,
        routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd, {
          sharedRanges: [{ start: 1, end: 3 }],
        }),
        last,
      ],
      [
        first,
        routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd, {
          sharedRanges: [
            { start: 0, end: 2 },
            { start: 3, end: 4 },
          ],
        }),
        last,
      ],
    ]) {
      assert.isUndefined(materializeMagicComposerTasks(text, invalid));
    }
    assert.isDefined(materializeMagicComposerTasks(text, valid));
    const prefixed = materializeMagicComposerTasks(text, [
      first,
      routeTask("b", text.slice(firstEnd, secondEnd), firstEnd, secondEnd, {
        sharedRanges: [
          { start: 0, end: 3 },
          { start: 3, end: firstEnd },
        ],
      }),
      last,
    ]);
    assert.strictEqual(
      prefixed?.[1]?.text,
      `${text.slice(0, firstEnd)}${text.slice(firstEnd, secondEnd)}`,
    );
  });

  it("rejects offsets inside UTF-16 characters or CRLF pairs", () => {
    const emoji = "A😀B";
    assert.isUndefined(
      materializeMagicComposerTasks(emoji, [
        routeTask("a", emoji.slice(0, 2), 0, 2),
        routeTask("b", emoji.slice(2), 2, emoji.length),
      ]),
    );
    const crlf = "a\r\nb";
    assert.isUndefined(
      materializeMagicComposerTasks(crlf, [
        routeTask("a", crlf.slice(0, 2), 0, 2),
        routeTask("b", crlf.slice(2), 2, crlf.length),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(crlf, [
        explicitTask("a", "a", [{ start: 0, end: 1 }]),
        explicitTask("b", "\nb", [{ start: 2, end: crlf.length }]),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks("abcd", [
        routeTask("a", "ab", 0, 2, { sourceRanges: [{ start: 0, end: 2 }] }),
        routeTask("b", "cd", 2, 4),
      ]),
    );
  });

  it("keeps a long ordered span list and rejects broken dependencies", () => {
    const text = "abcde";
    const tasks = [...text].map((char, index) =>
      routeTask(
        String(index),
        char,
        index,
        index + 1,
        index === 0 ? {} : { dependsOn: [String(index - 1)] },
      ),
    );
    const result = materializeMagicComposerTasks(text, tasks);
    assert.deepStrictEqual(
      result?.map(({ text: materialized }) => materialized),
      ["a", "b", "c", "d", "e"],
    );

    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        routeTask("a", "ab", 0, 2, { dependsOn: ["missing"] }),
        routeTask("b", "cde", 2, text.length),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        routeTask("a", "ab", 0, 2, { dependsOn: ["a"] }),
        routeTask("b", "cde", 2, text.length),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        routeTask("a", "ab", 0, 2, { dependsOn: ["b"] }),
        routeTask("b", "cde", 2, text.length, { dependsOn: ["a"] }),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        routeTask("a", "ab", 0, 2, { dependsOn: ["b"] }),
        routeTask("b", "cde", 2, text.length),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        routeTask("a", "ab", 0, 2),
        routeTask("b", "cde", 2, text.length, { dependsOn: ["a", "a"] }),
      ]),
    );

    const many = "x".repeat(101);
    const manyTasks = [...many].map((char, index) =>
      routeTask(
        String(index),
        char,
        index,
        index + 1,
        index === 0 ? {} : { dependsOn: [String(index - 1)] },
      ),
    );
    const manyResult = materializeMagicComposerTasks(many, manyTasks);
    assert.strictEqual(manyResult?.length, 101);
    assert.strictEqual(manyResult?.map(({ text: materialized }) => materialized).join(""), many);
  });

  it("materializes interleaved slices without dropping, duplicating, or inventing text", () => {
    const text = "AaBbCc";
    const tasks = [
      explicitTask("a", "AaCc", [
        { start: 0, end: 2 },
        { start: 4, end: 6 },
      ]),
      routeTask("b", "Bb", 2, 4, { dependsOn: ["a"] }),
    ];
    const result = materializeMagicComposerTasks(text, tasks);
    assert.deepStrictEqual(
      result?.map(({ text: materialized }) => materialized),
      ["AaCc", "Bb"],
    );

    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        explicitTask("a", "Aa", [{ start: 0, end: 2 }]),
        explicitTask("b", "Cc", [{ start: 4, end: 6 }]),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        explicitTask("a", "AaBb", [{ start: 0, end: 4 }]),
        explicitTask("b", "BbCc", [{ start: 2, end: 6 }]),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        explicitTask("a", "AaAa", [
          { start: 0, end: 2 },
          { start: 0, end: 2 },
        ]),
        routeTask("b", "BbCc", 2, 6),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        explicitTask("a", "XXXX", [
          { start: 0, end: 2 },
          { start: 4, end: 6 },
        ]),
        routeTask("b", "Bb", 2, 4),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks(text, [
        explicitTask(
          "a",
          "AaCc",
          [
            { start: 0, end: 2 },
            { start: 4, end: 6 },
          ],
          { sharedRanges: [{ start: 2, end: 4 }] },
        ),
        routeTask("b", "Bb", 2, 4),
      ]),
    );
    assert.isUndefined(
      materializeMagicComposerTasks("abcdef", [
        routeTask("c", "ef", 4, 6),
        routeTask("a", "ab", 0, 2),
        explicitTask("b", "cd", [{ start: 2, end: 4 }]),
      ]),
    );
    assert.deepStrictEqual(
      materializeMagicComposerTasks("abcdef", [
        routeTask("a", "ab", 0, 2),
        explicitTask("b", "cd", [{ start: 2, end: 4 }]),
        routeTask("c", "ef", 4, 6, { dependsOn: ["a"] }),
      ])?.map(({ text: materialized }) => materialized),
      ["ab", "cd", "ef"],
    );
  });
});

describe("magicComposerProjectKey", () => {
  it("is the same on every machine, and the id of a project without a repository", () => {
    const key = (workspaceRoot: string, rootPath: string, canonicalKey: string, origin = {}) =>
      magicComposerProjectKey({
        id: ProjectId.make("id-here"),
        workspaceRoot,
        repositoryIdentity: {
          canonicalKey,
          locator: { source: "git-remote", remoteName: "origin", remoteUrl: canonicalKey },
          rootPath,
          ...origin,
        },
      });
    const mine = "github.com/me/app";
    // A clone of a local mirror keeps the repository behind it as its origin.
    const mirrored = { origin: { canonicalKey: mine } };
    assert.strictEqual(key("/srv/app", "/srv/app", mine), `repository:${mine}`);
    assert.strictEqual(
      key("D:\\Dev\\App", "D:/dev/app", "d:/mirror", mirrored),
      `repository:${mine}`,
    );
    assert.strictEqual(key("/srv/app/Web", "/srv/app", mine), `repository:${mine}/web`);
    assert.strictEqual(key("D:\\Dev\\App\\web", "D:/dev/app", mine), `repository:${mine}/web`);
    assert.strictEqual(
      magicComposerProjectKey({ id: ProjectId.make("id-here"), workspaceRoot: "/srv/app" }),
      "id-here",
    );
  });
});

describe("resolveMagicComposerSettings", () => {
  const sampleFlow: MagicComposerFlow = {
    nodes: [{ id: "from-thread", type: "from-thread", params: {} }],
    wires: [],
  };

  it("inherits global -> project -> thread, tracks sources, and reverts cleanly", () => {
    const global = {
      ...DEFAULT_MAGIC_COMPOSER_SETTINGS,
      enabled: true,
      autoConfidence: 0.9,
      undoMs: 6000,
      allowedDestinations: ["here", "thread"] as const,
      flow: sampleFlow,
    };
    const project = {
      autoConfidence: 0.7,
      undoMs: 2000,
    };
    const thread = {
      undoMs: 0,
      allowedDestinations: null,
    };

    const resolved = resolveMagicComposerSettings({ global, project, thread });
    assert.strictEqual(resolved.settings.enabled, true);
    assert.strictEqual(resolved.sources.enabled, "global");
    assert.strictEqual(resolved.settings.autoConfidence, 0.7);
    assert.strictEqual(resolved.sources.autoConfidence, "project");
    assert.strictEqual(resolved.settings.undoMs, 0);
    assert.strictEqual(resolved.sources.undoMs, "thread");
    assert.isUndefined(resolved.settings.allowedDestinations);
    assert.strictEqual(resolved.sources.allowedDestinations, "thread");
    // A way rule set by project without flow supersedes the inherited global flow.
    assert.isUndefined(resolved.settings.flow);
    assert.strictEqual(resolved.sources.flow, "project");
    assert.strictEqual(resolved.hasProjectOverride, true);
    assert.strictEqual(resolved.hasThreadOverride, true);

    assert.isUndefined(cleanMagicComposerOverride({}));
  });

  it("edits one layer without freezing what it inherits", () => {
    const inherited = { ...DEFAULT_MAGIC_COMPOSER_SETTINGS, undoMs: 2000, flow: sampleFlow };
    const edit = (
      override: Parameters<typeof editMagicComposerOverride>[0]["override"],
      changes: Parameters<typeof editMagicComposerOverride>[0]["changes"],
    ) => editMagicComposerOverride({ inherited, override, changes });

    assert.deepStrictEqual(edit(undefined, { enabled: true }), { enabled: true });
    // Set back to what it would inherit, a rule follows the layer below again.
    assert.deepStrictEqual(edit({ enabled: true, undoMs: 0 }, { undoMs: 2000 }), { enabled: true });
    assert.isUndefined(edit({ enabled: true }, { enabled: false }));
    assert.deepStrictEqual(edit({ enabled: true }, { undoMs: null }), {
      enabled: true,
      undoMs: null,
    });
    // A way rule alone would take the inherited drawing out of force, so the edit says which way it is.
    const kept = edit(undefined, { requireConfirmation: true, flow: sampleFlow });
    assert.deepStrictEqual(kept, { requireConfirmation: true, flow: sampleFlow });
    assert.deepStrictEqual(
      resolveMagicComposerSettings({ global: inherited, project: kept }).settings.flow,
      sampleFlow,
    );
    // Without its own drawing, clearing the inherited one is a choice of this layer.
    assert.deepStrictEqual(edit(undefined, { flow: null }), { flow: null });
    // Dropping the rule that hid the inherited drawing must not bring the drawing back.
    const hidden = edit({ pipeline: ["agent"] }, { pipeline: null });
    assert.isUndefined(
      resolveMagicComposerSettings({ global: inherited, project: hidden }).settings.flow,
    );
  });

  it("keeps an inherited flow when a higher layer only overrides non-way rules", () => {
    const global = {
      ...DEFAULT_MAGIC_COMPOSER_SETTINGS,
      enabled: true,
      flow: sampleFlow,
    };
    const resolved = resolveMagicComposerSettings({
      global,
      project: { undoMs: 1000, openDestination: true },
      thread: { detailLevel: "expanded" },
    });
    assert.deepStrictEqual(resolved.settings.flow, sampleFlow);
    assert.strictEqual(resolved.sources.flow, "global");
    assert.strictEqual(resolved.settings.undoMs, 1000);
    assert.strictEqual(resolved.settings.openDestination, true);
    assert.strictEqual(resolved.settings.detailLevel, "expanded");
  });

  it("enforces managed policy locks over both project and thread overrides", () => {
    const global = {
      ...DEFAULT_MAGIC_COMPOSER_SETTINGS,
      enabled: false,
      pipeline: ["engine"] as const,
      allowedDestinations: ["here"] as const,
    };
    const resolved = resolveMagicComposerSettings({
      global,
      project: { enabled: true, pipeline: ["agent"], flow: sampleFlow },
      thread: { allowedDestinations: ["new", "here"] },
      policy: {
        lockedPaths: ["magicComposer.pipeline", "magicComposer.allowedDestinations"],
        lockedSettings: global,
      },
    });
    assert.strictEqual(resolved.settings.enabled, true);
    assert.strictEqual(resolved.sources.enabled, "project");
    assert.deepStrictEqual(resolved.settings.pipeline, ["engine"]);
    assert.strictEqual(resolved.sources.pipeline, "policy");
    assert.deepStrictEqual(resolved.settings.allowedDestinations, ["here"]);
    assert.strictEqual(resolved.sources.allowedDestinations, "policy");
    assert.isUndefined(resolved.settings.flow);
    assert.strictEqual(resolved.sources.flow, "policy");
  });
});
