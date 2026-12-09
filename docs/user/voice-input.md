# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Transcripts land in your draft for review—nothing is sent to an agent until you submit.

## Choose where audio goes

- **Web and desktop**: Nothing is recorded or sent until you choose a destination in **Settings → Voice → Transcribe with**:
  - **On this Mac (Apple Speech)** (macOS 26+ desktop): Transcribes locally on your Mac (silence filtering and filler removal unavailable; dictionary applies only with cleanup enabled).
  - **A connected environment**: Sends audio over your authenticated connection to transcribe locally on that host and discards the audio. Never silently fails over to another host.
  - **Cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter)**: Configure an API key (or [secret reference](./secrets.md)) on an environment to forward recordings to that provider. OpenRouter lets each user pick a model from its live STT catalog and requests zero data retention.
- **Mobile (iOS and Android)**: Transcribes on-device by default (iOS 26+ or Android 12+ with compatible Google speech services; first use may download a speech model, then works offline). To transcribe on a paired environment or cloud provider instead, configure **Settings → Voice → Transcribe on**. Keep T3 Code open while dictating on Android.

## Set up a local transcription model

In **Settings → Voice → Transcription**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (disable if live preview lags).

## Hex live dictation (local)

When transcribing on a connected environment, you can switch **Settings → Voice → Speech engine** to **Hex (local)** to run stock [Hex](https://anoma.ly/hex/) (`hex service --embedded`) on that host:

- **Live dictation** (on by default): Words appear directly in the composer at your cursor as you speak, distinguishing tentative words from finalized phrases while letting you edit manually without losing edits. Undo reverses the dictated text in one step while keeping manual edits separate. Turning **Live dictation** off keeps Hex active in batch mode (transcribing after you stop).
- **Bilingual routing**: Defaults to `ivrit_whisper_large_v3_turbo` (Hebrew) paired with `whisper_large_v3_turbo` (**Model for other languages**) under **Language: Auto**, routing each phrase to the right model automatically.
- **Quick menu**: Right-click (or long-press on touch, or `Shift+F10`) the composer microphone button to toggle **Live dictation**, **Model for other languages**, or switch **Language** mid-session.
- **Hex program**: Auto-detects official and portable Hex installs on Windows (and `PATH` on macOS/Linux), or accepts an explicit executable path (requires provider-management permission).
- **Switching back**: Changing **Speech engine** back to **Built-in** stops Hex and restores your built-in model selection.

## Dictate and shortcuts

- Press the microphone button or `mod+shift+d` to start/stop (`Esc` discards; max recording length: **5 minutes**).
- Configure tap vs. hold behavior in **Settings → Voice → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases in **Settings → Voice** (device-level) or scoped to a project/environment (up to 100 combined entries; project entries take priority).
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Transcript cleanup** (off by default): Sends the finished transcript and surrounding draft text (never audio) to your [text generation model](./text-generation.md) (or a dedicated **Cleanup model**) to fix punctuation, numbers, and spoken self-corrections (optionally using a custom **Correction cue** like "scratch that"). Press **Skip** during cleanup to insert raw text.
- **Fix dictated phrases** (off by default, chat composer): After a live dictation phrase settles, a direct model API may replace one mistaken word in place. The unsent phrase and a little of the draft around it are sent. It does nothing when the cleanup model is a coding agent, when you edited that phrase, or when the phrase is split around something you typed. A short highlight marks the change, and Undo removes it.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices in **Settings → Voice**—T3 Code uses the first connected device in the list.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.

## Talk with Gemini Live or ChatGPT Live

For Gemini, set `GEMINI_API_KEY` on the server hosting your thread and restart that server. For ChatGPT Live, configure the OpenAI speech key in the environment. Tap the phone beside the composer to start or end a call. The call indicator grows with the sound level. Blue follows your microphone and purple follows Gemini. Hold the phone button before starting to choose your voice provider. Ask what the agent is doing, have it send a message or delegate a coding task to the current thread, or ask it to stop the running agent. It only sends to the thread when you ask for work, so status questions never start a new run. You can keep talking while the thread agent works: the call tells you when a run finishes or waits for your approval. Captions above the composer show what you said, the reply, and what the call just did. Your existing draft stays in the composer. If the connection drops, a Gemini call reconnects and picks up where it left off.

During a call, hold the phone button for sharing options. On desktop, hold the left mouse button. With a keyboard, focus the button and press Down Arrow. Share an image or the T3 screen, or turn on your camera. Browsers offer their own tab, window, or display picker. Stop sharing from the same menu. Audio and selected visuals go to the voice provider you chose.

Open **Settings / Voice** and choose the provider. The page lets you choose a voice, language and thinking level, set custom instructions, and control interruptions. Enable **Proactive vision** to let Gemini speak when something changes in the camera or screen you choose to share. Settings apply to the next call. Open the setup details to inspect the model, instructions, and available thread tool. When you start a call, Gemini receives the thread title and an excerpt of the recent readable discussion. During the call it reads the thread as it changes and can search the loaded thread rows. Expand a folded section or load older history if you want to discuss it. **Wait before answering** sets how long a pause it waits for before replying: Balanced and Patient let you stop to think mid-sentence. Agent MCP servers are not attached to Live calls.

Open a call in history to read its transcript and see its duration, token counts and estimated cost for the selected provider. When Google omits the input or output breakdown, the estimate shows a range. Calls are stored on the device that placed them, together across connected environments.
