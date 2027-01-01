import { expect, it } from "vite-plus/test";
import { correctionLimit, fixedOn, type Tried } from "./dictation-fix.ts";

it("keeps long transcripts out of the length-limited sentence correction request", () => {
  expect(correctionLimit("א".repeat(4_000))).toBeUndefined();
  expect(correctionLimit("א".repeat(4_001))).toContain("4,000");
});

const clean: Tried = { text: "זה משפט", edits: [], asked: 0 };

it("shows the measured score and the saved threshold even when no edit was proposed", () => {
  const decision = { kind: "scored", score: 0.12, threshold: 0.45, model: "test" } as const;
  const below = fixedOn({ ...clean, decision }, true);
  expect(below.path.has("correct")).toBe(false);
  expect(below.says.get("check")?.[0]).toContain("12%");
  expect(below.says.get("check")?.[0]).toContain("45%");
  expect(below.returned).toBe(false);
  const at = fixedOn({ ...clean, decision: { ...decision, score: 0.45 } }, true);
  expect(at.path.has("correct")).toBe(true);
  expect(at.returned).toBe(false);
});

it("reports the final draft and lights the return path only when an edit was accepted", () => {
  const skipped = fixedOn({ ...clean, asked: 1 }, true);
  expect(skipped.returned).toBe(false);
  const result = fixedOn(
    { ...clean, text: "זה משפט מתוקן", asked: 1, edits: [{ old: "משפט", new: "משפט מתוקן" }] },
    true,
  );
  expect(result.path.has("draft")).toBe(true);
  expect(result.says.get("draft")?.[0]).toBe("זה משפט מתוקן");
  expect(result.returned).toBe(true);
});

it("distinguishes an unavailable decision engine, bypass, ineligible text, and legacy results", () => {
  const down = fixedOn({ ...clean, decision: { kind: "unavailable", threshold: 0.45 } }, true);
  expect(down.path.has("correct")).toBe(true);
  expect(down.says.get("check")?.[0]).not.toContain("%");
  const always = fixedOn({ ...clean, decision: { kind: "always" } }, true);
  expect(always.path.has("check")).toBe(false);
  expect(always.path.has("correct")).toBe(true);
  const skipped = fixedOn({ ...clean, decision: { kind: "skipped" } }, false);
  expect(skipped.path.has("correct")).toBe(false);
  const legacy = fixedOn(clean, true);
  expect(legacy.says.get("correct")?.[0]).toContain("לא ידוע");
});
