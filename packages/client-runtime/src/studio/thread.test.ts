import { expect, it } from "vite-plus/test";
import { studioThread } from "./thread.ts";

const chat = { name: "Thread", params: { environmentId: "pc", threadId: "alpha" } };
const place = { feature: "dictation", at: "step" };

it("keeps the open chat, server and requested destination through settings", () => {
  expect(studioThread({ index: 1, routes: [chat, { name: "Settings" }] }, place)).toEqual({
    ...chat.params,
    studio: { ...place, env: "pc" },
  });
  expect(studioThread({ index: 0, routes: [chat] })).toEqual({
    ...chat.params,
    studio: { env: "pc" },
  });
});
it("never redirects a shortcut into another server, draft, inspector or hidden chat", () => {
  expect(studioThread({ index: 0, routes: [chat] }, { ...place, env: "vps" })).toBeUndefined();
  for (const top of [
    { name: "Home" },
    { name: "Studio" },
    { name: "Thread", params: { draft: {} } },
    { name: "Thread", params: { ...chat.params, inspector: {} } },
    { name: "Thread", params: {} },
  ]) {
    expect(studioThread({ index: 1, routes: [chat, top] }, place)).toBeUndefined();
  }
  expect(studioThread(undefined, place)).toBeUndefined();
});
