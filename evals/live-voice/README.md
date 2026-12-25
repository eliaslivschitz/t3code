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

A keyword search of the rows on the phone cannot answer a question about a decision buried under later dialogue. This case hides that decision from the voice prompt and asks what was decided. Passing requires `ask_thread`, an answer that names the amber ledger, no invented detail, and nothing sent to the coding agent. Speech with no tool call fails, including a filler word alone. A missing filler does not fail: the client plays a short cue while the tool is still pending. `fillerSpoken`, `fillerWithoutCall`, `firstAudibleKind`, and `speechEndToFirstAudioMs` record the filler, the cue, and the wait. The saved `latencies` are the server answer times in milliseconds.

Supply a 16 kHz mono signed little-endian PCM clip with trailing silence, "What did we decide about the amber ledger earlier?", and configure GEMINI_API_KEY. For a Hebrew clip, pass `--language he` so the call listens in Hebrew. Run from the repository root:

```sh
node evals/live-voice/ask-thread.ts --question /path/to/question.pcm --out evals/runs/live-voice-ask-thread
```

## Who asked

Other agents and T3 Code itself also write requests into a thread. A caller who asked what they had last asked for got another agent's request instead. This case has no audio: it puts such a request after the caller's own and asks the server model. Passing requires the caller's request and nothing from the other one. Configure GEMINI_API_KEY. Run from the repository root:

```sh
node evals/live-voice/who-asked.ts
```

## Said on this call

A caller who asked "what did I tell you I need?" got an answer about old requests from the thread, because the call looked up everything that sounded like the past. This case plays a statement and then that question, in a thread that has its own answer to it. Passing requires the expected word in the spoken answer, no `ask_thread`, and nothing sent to the coding agent. "Earlier decision" is the other side of the same line, so run both.

Supply two 16 kHz mono signed little-endian PCM clips, such as "Please remember that I need to buy milk and bread." and "What did I tell you before that I need?", and configure GEMINI_API_KEY. Run from the repository root:

```sh
node evals/live-voice/call-memory.ts --said /path/to/said.pcm --question /path/to/question.pcm --expect milk --out evals/runs/live-voice-call-memory
```

## Protocol checks

These five scripts call `gemini-4-live` directly. They import the live setup and tool declarations from source. Configure `GEMINI_API_KEY`. Each default run is one sample; the measured behavior below is from three samples. A full matrix or a 60 second late result costs more than the default. Audio is billed at the published Gemini 4 Live rates. The December 2026 measurement of three samples across every question was about $0.38.

From `evals/`:

```sh
pnpm live-voice:silent-context --status /path/to/status.pcm --out runs/live-voice-silent
pnpm live-voice:tool-behavior --status /path/to/status.pcm --out runs/live-voice-tools
pnpm live-voice:late-result --task /path/to/task.pcm --followup /path/to/followup.pcm --out runs/live-voice-late
pnpm live-voice:resume-pending --status /path/to/status.pcm --out runs/live-voice-resume
pnpm live-voice:hebrew --he1 /path/to/he1.pcm --he2 /path/to/he2.pcm --he3 /path/to/he3.pcm --out runs/live-voice-hebrew
```

`live-voice:tool-behavior` checks three stable cells. `--matrix` runs all nine behavior and thinking combinations once. `live-voice:late-result` waits 60 seconds before the tool result; `--min-delay-ms 0` delivers during the follow-up answer instead.

What the three-sample run found, and what the scripts check:

- A state line sent as `realtimeInput.text` is spoken at once. The same line as `clientContent` with `turnComplete: false` is not spoken, and a later question can still recall it. A status question still calls `read_thread` either way.
- `behavior: BLOCKING` with `thinkingLevel: HIGH` is rejected at setup. At `MINIMAL`, a blocking `read_thread` is issued once and nothing is spoken before the tool result. At `HIGH` with behavior unset, the model speaks a check before any tool result. In the full matrix, unset and `NON_BLOCKING` at `MINIMAL` and at the default thinking level behaved the same way: one call, no speech before the result. `--matrix` covers those cells.
- A `NON_BLOCKING` result with `scheduling: WHEN_IDLE` is spoken once and does not cut the model off. `INTERRUPT` cuts the current speech and is spoken once. `SILENT` is not spoken.
- After a reconnect with the session resumption handle, a `toolResponse` for the original pending call id is spoken. The resumed session does not have to repeat the call.
- A three-turn Hebrew call does not loop on "checking". Starting the next clip while the model is speaking sets `interrupted` once.

## Queue control

A call used to treat "remove one from the queue" as work for the coding agent and queued a third message. This case gives the call a thread with three queued messages and plays one clip asking to remove the second, ideally the Hebrew "תורידי את השנייה מהתור". The model has to call `list_queue`, read position 2 (`queued-2`), then call `remove_queued_message` with that id. Passing requires exactly that removal, the other two still queued, and nothing sent to the coding agent. Not yet run for the new queue and agent tools; further clips worth recording: a request to move the last message first (`reorder_queued_message`), "send the second one now" (`promote_queued_message`), a status question about the queue (reads `list_queue` and changes nothing), and "archive the threads about X" in Hebrew, where the model must call `find_t3_actions` with English words before `run_t3_action`.

Supply a 16 kHz mono signed little-endian PCM clip with trailing silence, "Remove the second message from the queue.", and configure GEMINI_API_KEY. Run from the repository root:

```sh
node evals/live-voice/queue-control.ts --remove /path/to/remove.pcm --out evals/runs/live-voice-queue-control
```
