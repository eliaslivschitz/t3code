import type * as Api from "../../lab.d.ts";
import * as Grids from "./grid.ts";
import * as Judge from "./judge.ts";
import * as Report from "./report.ts";
import * as Run from "./run.ts";
import * as Sure from "./sure.ts";

// Takes its types from what scripts see, so the two cannot part.
export const {
  GRID,
  hash,
  matrix,
  MOST_COMBOS,
}: Pick<typeof Api, "GRID" | "hash" | "matrix" | "MOST_COMBOS"> = Grids;
export const { setOf, summarize }: Pick<typeof Api, "setOf" | "summarize"> = Judge;
export const { csv, html, wavSamples }: Pick<typeof Api, "csv" | "html" | "wavSamples"> = Report;
export const {
  audioId,
  distinct,
  keyOf,
  runLab,
  sourceOf,
}: Pick<typeof Api, "audioId" | "distinct" | "keyOf" | "runLab" | "sourceOf"> = Run;
export const { toImprove }: Pick<typeof Api, "toImprove"> = Sure;
