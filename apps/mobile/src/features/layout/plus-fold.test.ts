import { expect, it, vi } from "vite-plus/test";
import { isPlusFoldCoverDisplay } from "./plus-fold";

const display = vi.hoisted(() => ({ width: 400, height: 870 }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: { appVariant: "plus" } } } }));
vi.mock("react-native", () => ({
  Platform: { OS: "android", constants: { Model: "SM-F971B" } },
  Dimensions: {
    get: (kind: string) => (kind === "screen" ? display : { width: 340, height: 760 }),
  },
}));

it("follows the Fold display through rotation and unfolding with a narrow app window", () => {
  expect(isPlusFoldCoverDisplay()).toBe(true);
  Object.assign(display, { width: 870, height: 400 });
  expect(isPlusFoldCoverDisplay()).toBe(true);
  Object.assign(display, { width: 780, height: 850 });
  expect(isPlusFoldCoverDisplay()).toBe(false);
  Object.assign(display, { width: 400, height: 870 });
  expect(isPlusFoldCoverDisplay()).toBe(true);
});
