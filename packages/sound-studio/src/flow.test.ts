import { expect, it } from "vite-plus/test";
import { stopped } from "./flow.ts";

const wire = (from: string, to: string) => ({ from, out: "x", to, in: "x" });

it("marks the wires that a failed card stops, and leaves the ways around it alone", () => {
  const status: Record<string, string> = { mic: "run", clean: "failed", bare: "missing" },
    wires = [
      wire("mic", "clean"),
      wire("clean", "words"),
      wire("words", "draft"),
      wire("mic", "speakers"),
      wire("speakers", "merge"),
      wire("words", "merge"),
      wire("merge", "out"),
      wire("mic", "bare"),
    ],
    told = () => wires.map(stopped(wires, (id) => status[id]));
  expect(told()).toEqual([
    "blocked",
    "failed",
    "blocked",
    undefined,
    undefined,
    "blocked",
    undefined,
    "blocked",
  ]);
  delete status.clean;
  delete status.bare;
  expect(told().every((t) => t === undefined)).toBe(true);
  const circle = [wire("a", "b"), wire("b", "a")];
  expect(circle.map(stopped(circle, () => "run"))).toEqual([undefined, undefined]);
});

it("asks about each card once, however many ways lead to it", () => {
  const wires = Array.from({ length: 18 }, (_, i) => [
    wire(`mix${i}`, `left${i}`),
    wire(`mix${i}`, `right${i}`),
    wire(`left${i}`, `mix${i + 1}`),
    wire(`right${i}`, `mix${i + 1}`),
  ]).flat();
  wires.push(wire("mix18", "out"));
  const asked: string[] = [],
    told = wires.map(
      stopped(wires, (id) => {
        asked.push(id);
        return id === "mix0" ? "failed" : "run";
      }),
    );
  expect(told).toEqual(wires.map((_, i) => (i < 2 ? "failed" : "blocked")));
  expect([asked.length, new Set(asked).size]).toEqual([56, 56]);
});
