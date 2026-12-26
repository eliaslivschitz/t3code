import * as NodeModule from "node:module";
import { expect, it } from "vite-plus/test";
import { defaultThreadStudioPlace, studioThread } from "@t3tools/client-runtime/studio/thread";

const native = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
);
const { StackRouter, CommonActions, StackActions } = native(
  "@react-navigation/routers",
) as typeof import("@react-navigation/native");

it("reuses the exact chat route for microphone and settings shortcuts", () => {
  const router = StackRouter({});
  const options = {
    routeNames: ["Home", "Thread", "Settings", "Studio"],
    routeParamList: {},
    routeGetIdList: {},
  };
  const chat = router.getStateForAction(
    router.getInitialState(options),
    CommonActions.navigate("Thread", { environmentId: "pc", threadId: "a" }),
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
      threadId: "a",
      studio: { feature: "dictation", env: "pc" },
    });
  }
  expect(studioThread(settings, { feature: "tasks", env: "vps" })).toBeUndefined();
});

it("scopes thread Studio opens to the thread instead of an unrelated global canvas", () => {
  expect(defaultThreadStudioPlace({ threadId: "abc-123", env: "pc" })).toEqual({
    feature: "threads",
    env: "pc",
  });
  expect(defaultThreadStudioPlace({ threadId: "camera:take:clip-1", env: "pc" })).toEqual({
    feature: "camera",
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
    feature: "development",
    at: "adaptive-development",
    env: "pc",
  });
});
