import { expect, it, vi } from "vite-plus/test";

import { openStepsPageStream } from "./stepsPage.ts";

it("keeps the trial trace and verified silence result across the phone bridge", async () => {
  const post = vi.fn();
  const { stream, receive } = openStepsPageStream({
    key: "trial",
    steps: { nodes: [], wires: [] },
    tried: true,
    stopOnQuiet: true,
    signal: new AbortController().signal,
    post,
    encodeBase64: () => "",
    rewrite: async () => "",
    onUpdate: vi.fn(),
    onQuietLimit: vi.fn(),
    onLoading: vi.fn(),
    onProblem: vi.fn(),
    onError: vi.fn(),
  });
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ op: "open", tried: true, stopOnQuiet: true }),
  );
  const result = stream.finish();
  receive({ op: "finished", key: "trial", add: "ok", verifiedQuiet: true, cards: [] });
  expect(await result).toMatchObject({ text: "ok", verifiedQuiet: true, cards: [] });
});
