import { expect, it } from "vite-plus/test";
import { standingStudioThread, studioThread } from "./thread.ts";

const chat = { name: "Thread", params: { environmentId: "pc", threadId: "studio:alpha" } };
const place = { feature: "dictation", at: "step" };

it("keeps the open studio chat, server and requested destination through settings", () => {
  expect(studioThread({ index: 1, routes: [chat, { name: "Settings" }] }, place)).toEqual({
    ...chat.params,
    studio: { ...place, env: "pc" },
  });
  expect(studioThread({ index: 0, routes: [chat] })).toEqual({
    ...chat.params,
    studio: { env: "pc" },
  });
});
it("never redirects a shortcut into another server, draft, inspector, ordinary or hidden chat", () => {
  expect(studioThread({ index: 0, routes: [chat] }, { ...place, env: "vps" })).toBeUndefined();
  for (const top of [
    { name: "Home" },
    { name: "Studio" },
    { name: "Thread", params: { draft: {} } },
    { name: "Thread", params: { ...chat.params, inspector: {} } },
    { name: "Thread", params: {} },
    { name: "Thread", params: { ...chat.params, threadId: "alpha" } },
    { name: "Thread", params: { ...chat.params, threadId: "camera:take:clip" } },
  ]) {
    expect(studioThread({ index: 1, routes: [chat, top] }, place)).toBeUndefined();
  }
  expect(studioThread(undefined, place)).toBeUndefined();
});
it("opens in the chat of a video only that video and the settings of the camera", () => {
  const threadId = "camera:take:clip-one";
  const open = (place: object) =>
    studioThread(
      { index: 0, routes: [{ name: "Thread", params: { environmentId: "pc", threadId } }] },
      place,
    )?.studio;
  expect(open({ feature: "camera" })).toEqual({ feature: "camera", env: "pc" });
  expect(open({ feature: "video", at: "clip-one", env: "pc" })).toEqual({
    feature: "video",
    at: "clip-one",
    env: "pc",
  });
  for (const elsewhere of [
    { feature: "video" },
    { feature: "video", at: "clip-two" },
    { feature: "video", at: "clip-one", env: "vps" },
    { feature: "dictation" },
  ])
    expect(open(elsewhere)).toBeUndefined();
});
it("comes back to the newest studio chat until it is archived", () => {
  const thread = (id: string, environmentId: string, day: number, archivedAt: string | null) => ({
    id,
    environmentId,
    createdAt: `2026-12-0${day}T00:00:00.000Z`,
    archivedAt,
  });
  const threads = [
    thread("studio:new", "pc", 3, null),
    thread("studio:old", "pc", 1, null),
    thread("studio:gone", "pc", 5, "2026-12-06T00:00:00.000Z"),
    thread("studio:remote", "vps", 2, null),
    thread("chat", "pc", 6, null),
  ];
  expect(standingStudioThread(threads)?.id).toBe("studio:new");
  expect(standingStudioThread(threads, "vps")?.id).toBe("studio:remote");
  expect(standingStudioThread(threads, "laptop")).toBeUndefined();
});
