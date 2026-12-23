// oxlint-disable effecttsgo/global-console -- Standalone integration eval.
import { answerEvalThread } from "./answerThread.ts";

const { answer } = await answerEvalThread(
  [
    "user: Add a blue save button to the settings screen.",
    "assistant: The settings screen has a blue save button.",
    "another agent: Rebase on main, run all the tests and report back.",
    "assistant: Rebased on main. 12 tests passed.",
  ],
  "What was the last thing I asked for in this thread?",
);
const passed = /save button/iu.test(answer) && !/rebase|tests/iu.test(answer);
console.log(passed ? "PASS" : "REVIEW ANSWER", answer);
if (!passed) process.exitCode = 1;
