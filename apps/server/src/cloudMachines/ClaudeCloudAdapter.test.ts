import { assert, describe, it } from "@effect/vitest";

import { readClaudeCloudAnswer } from "./ClaudeCloudAdapter.ts";

const MARKER = '<t3_code_message id="two"/>';
const user = (text: string) => ({ type: "user", uuid: "user", message: { content: text } });
const claude = (text: string, stop_reason: string, model = "claude-opus-5-6") => ({
  type: "assistant",
  uuid: text,
  message: { model, stop_reason, content: [{ type: "text", text }] },
});
const answer = (text: string, phase: string) => ({ id: `${text}:0`, text, phase });
// Claude ends a copy of an unfinished conversation with these two entries of its own.
const copied = [
  claude("No response requested.", "stop_sequence", "<synthetic>"),
  user("<command-name>/context</command-name>"),
];

describe("readClaudeCloudAnswer", () => {
  it("reports only what answers this message, and waits until Claude is done", () => {
    const read = (history: Parameters<typeof readClaudeCloudAnswer>[0], found?: boolean) =>
      readClaudeCloudAnswer([...history, ...copied], MARKER, found);
    const earlier = [user("first"), claude("Earlier answer.", "end_turn")];
    const nothing = { found: false, answers: [], done: false, failure: undefined };
    assert.deepEqual(read(earlier), nothing);

    const working = [...earlier, user(`second ${MARKER}`), claude("Looking.", "tool_use")];
    const first = answer("Looking.", "commentary");
    const last = claude("Done.", "end_turn");
    assert.deepEqual(read(working), { ...nothing, found: true, answers: [first] });
    const complete = {
      found: true,
      answers: [first, answer("Done.", "final_answer")],
      done: true,
      failure: undefined,
    };
    assert.deepEqual(read([...working, last]), complete);
    // The machine's own reminder to commit, and what Claude says to it, are not for the user.
    const reminder = [user("Stop hook feedback:\nCommit."), claude("Committed.", "end_turn")];
    assert.deepEqual(read([...working, last, ...reminder]), complete);
    // A long conversation was shortened on the machine, and the message is no longer in it.
    assert.deepEqual(read([user("Summary"), claude("Looking.", "tool_use"), last], true), complete);

    const thought = {
      ...last,
      message: { ...last.message, content: [{ type: "thinking", thinking: "" }] },
    };
    assert.equal(read([...working, thought]).done, "without words");
    assert.equal(read([...working, thought, last]).done, true);
    assert.equal(
      read([...working, claude("You've hit your limit.", "stop_sequence", "<synthetic>")]).failure,
      "You've hit your limit.",
    );
  });
});
