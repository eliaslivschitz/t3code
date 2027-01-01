import { expect, it } from "vite-plus/test";

import { readerHeading, readsHistory, rideConversation } from "./scrollChrome.ts";

const SIZE = 60;

function reader(end: number) {
  const position = { offset: end, end };
  let out = 0;
  let heading = 0;
  let reading = false;
  const update = () => {
    reading = readsHistory(reading, out, SIZE, heading, position);
    return reading;
  };
  return {
    scroll(travel: number) {
      for (let left = Math.abs(travel); left > 0; left -= 10) {
        const step = Math.sign(travel) * Math.min(10, left);
        position.offset = Math.max(0, Math.min(position.end, position.offset + step));
        heading = readerHeading(heading, step);
        out = rideConversation(out, SIZE, step, position);
        update();
      }
      return reading;
    },
    /** New text below, or a resize that puts the bars back: the reader did not scroll. */
    without(change: { readonly grow?: number; readonly barsBack?: boolean }) {
      heading = 0;
      position.end += change.grow ?? 0;
      if (change.barsBack) out = 0;
      return update();
    },
  };
}

it("keeps a reader in the history until they turn back or reach the newest message", () => {
  const conversation = reader(1000);
  expect(conversation.scroll(-40)).toBe(false);
  expect(conversation.scroll(-100)).toBe(true);
  expect(conversation.without({ grow: 500 })).toBe(true);
  expect(conversation.without({ barsBack: true })).toBe(true);
  expect(conversation.scroll(-2000)).toBe(true);
  expect(conversation.scroll(30)).toBe(true);
  expect(conversation.scroll(200)).toBe(false);
  expect(conversation.scroll(-100)).toBe(true);
  expect(conversation.scroll(5000)).toBe(false);
});
