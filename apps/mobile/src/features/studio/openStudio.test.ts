import * as NodeModule from "node:module";
import { expect, it } from "vite-plus/test";
import { defaultThreadStudioPlace, studioThread } from "@t3tools/client-runtime/studio/thread";
import { studioThemeFromMobile } from "@t3tools/client-runtime/studio/theme";
import { getMobileThemeVariables } from "@t3tools/shared/mobileTheme";
import { resolveStudioFrameInsets, studioFrameScript } from "./studioFrame";

const native = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
);
const { StackRouter, CommonActions, StackActions } = native(
  "@react-navigation/routers",
) as typeof import("@react-navigation/native");

it("reuses the exact studio chat route for microphone and settings shortcuts", () => {
  const router = StackRouter({});
  const options = {
    routeNames: ["Home", "Thread", "Settings", "Studio"],
    routeParamList: {},
    routeGetIdList: {},
  };
  const chat = router.getStateForAction(
    router.getInitialState(options),
    CommonActions.navigate("Thread", { environmentId: "pc", threadId: "studio:a" }),
    options,
  )!;
  if (chat.stale !== false) throw new Error("Expected a mounted thread");
  const settings = router.getStateForAction(chat, CommonActions.navigate("Settings"), options)!;
  if (settings.stale !== false) throw new Error("Expected mounted settings");
  for (const state of [chat, settings]) {
    const target = studioThread(state, { feature: "dictation" });
    expect(target).toBeDefined();
    const next = router.getStateForAction(
      state,
      StackActions.popTo("Thread", target, { merge: true }),
      options,
    )!;
    expect(next.routes.map((r) => r.key)).toEqual(chat.routes.map((r) => r.key));
    expect(next.routes.at(-1)?.params).toEqual({
      environmentId: "pc",
      threadId: "studio:a",
      studio: { feature: "dictation", env: "pc" },
    });
  }
  expect(studioThread(settings, { feature: "tasks", env: "vps" })).toBeUndefined();
});

it("opens only the thread's own settings from an ordinary thread", () => {
  expect(defaultThreadStudioPlace({ threadId: "abc-123", env: "pc" })).toEqual({
    feature: "thread",
    at: "abc-123",
    env: "pc",
  });
  expect(defaultThreadStudioPlace({ threadId: "studio:canvas-1", env: "pc" })).toEqual({
    env: "pc",
  });
  expect(
    defaultThreadStudioPlace({
      threadId: "abc-123",
      env: "pc",
      lastPlace: { feature: "development", at: "adaptive-development" },
    }),
  ).toEqual({
    feature: "thread",
    at: "abc-123",
    env: "pc",
  });
});

it("comes back to the video of a camera chat, whatever its canvas showed last", () => {
  for (const lastPlace of [
    undefined,
    { feature: "camera", env: "pc" },
    { feature: "video", at: "clip-2", env: "vps" },
  ])
    expect(
      defaultThreadStudioPlace({ threadId: "camera:take:clip-1", env: "pc", lastPlace }),
    ).toEqual({ feature: "video", at: "clip-1", env: "pc" });
});

it("distinguishes standalone, fallback-embedded, and composer-embedded mobile safe-area insets", () => {
  const safeArea = { top: 44, bottom: 34, left: 0, right: 0 };
  const theme = studioThemeFromMobile("dark", getMobileThemeVariables("plum-lime", "dark"));

  expect(
    resolveStudioFrameInsets(safeArea, {
      embedded: false,
      bottomCovered: false,
      keyboardShowing: false,
    }),
  ).toEqual(safeArea);
  expect(
    resolveStudioFrameInsets(safeArea, {
      embedded: false,
      bottomCovered: false,
      keyboardShowing: true,
    }),
  ).toEqual({ top: 44, bottom: 0, left: 0, right: 0 });

  // Draft Studio fallback sits under ThreadBar with no composer below: zero top inset, keep bottom.
  expect(
    resolveStudioFrameInsets(safeArea, {
      embedded: true,
      bottomCovered: false,
      keyboardShowing: false,
    }),
  ).toEqual({ top: 0, bottom: 34, left: 0, right: 0 });

  // ThreadDetailScreen mounts Studio between ThreadBar and composer: zero both top and bottom.
  expect(
    resolveStudioFrameInsets(safeArea, {
      embedded: true,
      bottomCovered: true,
      keyboardShowing: false,
    }),
  ).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });

  expect(studioFrameScript({ top: 0, bottom: 34, left: 0, right: 0 }, theme, true)).toContain(
    'root.classList.toggle("thread",true)',
  );
  expect(studioFrameScript(safeArea, theme, false)).toContain(
    'root.classList.toggle("thread",false)',
  );
});

it("repaints the open Studio page only when the palette changed", () => {
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  const values = new Map<string, string>();
  let repaints = 0;
  const root = {
    dataset: {} as Record<string, string>,
    classList: { toggle: () => undefined },
    style: { colorScheme: "", setProperty: (k: string, v: string) => void values.set(k, v) },
  };
  const page = { documentElement: root, dispatchEvent: () => (repaints += 1) };
  const inject = (id: "grove" | "ocean") =>
    new Function(
      "document",
      "CustomEvent",
      studioFrameScript(
        insets,
        studioThemeFromMobile("dark", getMobileThemeVariables(id, "dark")),
        true,
      ),
    )(page, Object);

  inject("grove");
  const grove = values.get("--background");
  inject("grove");
  expect(repaints).toBe(1);
  // The same appearance with another palette is a change too.
  inject("ocean");
  expect(repaints).toBe(2);
  expect(values.get("--background")).not.toBe(grove);
  expect(root.style.colorScheme).toBe("dark");
});
