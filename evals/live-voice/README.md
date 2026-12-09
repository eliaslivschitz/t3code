# Live voice delegation

Run both voice providers against the shared call protocol. The fixture runs a fixed local program with a fresh numeric output. The model's text is recorded as the task and is never executed as a command.

Supply two 16 kHz mono signed 16-bit little-endian raw PCM clips, each ending with at least one second of silence. The first asks to run the local verification script in the thread and report its output. The second asks for the capital of France while it runs. Supply a short-lived local T3 session with permission to use both Live endpoints in T3_VOICE_EVAL_SESSION.

From the repository root, run:

```sh
node evals/live-voice/run.ts --origin http://localhost:3773 --task /path/to/task.pcm --followup /path/to/followup.pcm --out evals/runs/live-voice
```

Review each saved transcript alongside the dispatch count and expected stdout. The automatic check expects a single dispatch, audio, and Paris followed by the exact digits. A provider spelling the number out requires manual review. Audio and model usage are billed by the configured providers. To verify the T3 agent and UI in addition to the protocol, repeat through the composer in a disposable thread and compare the spoken output with the completed run there.

## Next-action lookup

A reported Gemini call answered a next-action question with repeated promises to check. This case places a concrete action before a burst of synthetic tool output. The caller asks for the next action. Passing requires a successful thread lookup, the action in the spoken answer, and zero messages dispatched to the coding agent.

Supply a 16 kHz mono signed little-endian PCM clip asking "So, what's the status? No, not the status. What is the next action?" with trailing silence and configure GEMINI_API_KEY. Run from the repository root:

```sh
node evals/live-voice/next-action.ts --question /path/to/question.pcm --out evals/runs/live-voice-next-action
```

## Thread control

A call used to send status questions and "stop" to the coding agent as new messages. This case gives the call a running thread and plays two clips: one asks what the agent is doing, one asks to stop it. Passing requires the status answer to come from `read_thread` and mention the running tests with nothing sent, and the stop request to call `stop_thread` once with nothing sent.

Supply two 16 kHz mono signed little-endian PCM clips with trailing silence, "Hey, what is the agent doing right now?" and "Stop the agent now, please.", and configure GEMINI_API_KEY. Run from the repository root:

```sh
node evals/live-voice/thread-control.ts --status /path/to/status.pcm --stop /path/to/stop.pcm --out evals/runs/live-voice-thread-control
```

## Earlier decision

A keyword search of the rows on the phone cannot answer a question about a decision buried under later dialogue. This case hides that decision from the voice prompt and asks what was decided. Passing requires `ask_thread`, an answer that names the amber ledger, no invented detail, and nothing sent to the coding agent. The saved `latencies` are the server answer times in milliseconds.

Supply a 16 kHz mono signed little-endian PCM clip with trailing silence, "What did we decide about the amber ledger earlier?", and configure GEMINI_API_KEY. Run from the repository root:

```sh
node evals/live-voice/ask-thread.ts --question /path/to/question.pcm --out evals/runs/live-voice-ask-thread
```
