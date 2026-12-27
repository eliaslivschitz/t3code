# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Transcripts land in your draft for review—nothing is sent to an agent until you submit.

## Send a recording

Turn on **Settings → Voice → Raw audio** on this device to record a message for a model that accepts audio. Press **Send** while recording to stop and send in one step. To review the recording first, press **Stop**. You can remove it or keep typing. When you send, your typed text and recording go together in one message. Once sent, the recording stays in the thread for playback.

On Android, the phone shows a private live caption above the composer when the local speech model is ready. The last visible words stay with the recording on this phone. They are never added to your typed message or sent to the agent. The phone skips the caption if the model is unavailable and does not transcribe the file again after sending. Leaving the app while recording stops the microphone and saves the recording in its original draft for review.

Dictation is the default. It still applies to other editors and models that don’t advertise audio support. You can also attach an existing `.wav` or `.m4a` file.

- With a ChatGPT sharing connection, Codex uses dictation even when **Raw audio** is on. With a Codex CLI connection, you can send recordings to models that support audio.
- [Antigravity](./providers-antigravity.md#skills-and-attachments) supports WAV and other audio formats up to 20 MiB per file.
- [ACP Registry and local ACP agents](./providers-acp.md) that advertise audio prompts receive up to 10 MiB of WAV audio per message. If FFmpeg is available on the host, T3 Code can convert AAC recordings in M4A files to WAV within that limit. Other files remain available by path.

## Choose where audio goes

These destinations apply to dictation. With **Raw audio**, the recording can upload to the thread’s environment as soon as it’s attached. The agent receives it when you send the message.

- **Web and desktop**: When T3 Code runs on the computer you are using (the desktop app, or a browser on `localhost`), the first microphone press picks that computer, downloads its speech model once, and keeps your audio there. Anywhere else, dictation waits until you choose a destination in **Settings → Voice → Transcribe with**, which is also where you change it:
  - **On this Mac (Apple Speech)** (macOS 26+ desktop): Transcribes locally on your Mac (silence filtering and filler removal unavailable; dictionary applies only with cleanup enabled).
  - **A connected environment**: Sends audio over your authenticated connection to transcribe locally on that host and discards the audio. Never silently fails over to another host.
  - **Cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter, ElevenLabs)**: Configure an API key (or [secret reference](./secrets.md)) on an environment to forward recordings to that provider. For OpenRouter you can choose **Sign in with OpenRouter** instead of pasting a key. Dictation starts on a default OpenRouter model; each user can pick another from its live STT catalog in **Settings → Voice**, and T3 Code requests zero data retention.
- **Mobile (iOS and Android)**: Transcribes on-device by default (iOS 26+ or Android 12+ with compatible Google speech services; first use may download a speech model, then works offline). To transcribe on a paired environment or cloud provider instead, configure **Settings → Voice → Transcribe on**. Keep T3 Code open while dictating on Android.
  - **Your own pipeline**: When the dictation canvas in the [studio](./studio.md) has cards of its own, **This device** runs them on the phone, and the audio stays there. The first dictation downloads the models, and you can talk meanwhile. A canvas that keeps the usual recognition card uses a small Hebrew model for it on the phone. A card that rewrites text, and the correction of the draft, send the words, not the audio, to a model through a connected environment. To see what each card does before you save, record up to a minute in the **ניסיון** tab of the canvas.

When a client sends an M4A recording for local transcription, the host needs FFmpeg on its PATH to decode it. Cloud dictation can forward M4A without FFmpeg.

## Where settings live

To hide the microphone and disable the shortcut, open **Settings → Voice**. On web and desktop, set **Transcribe with** to **Off** and turn off **Raw audio**. If you leave **Raw audio** on, you can still record for supported models. On mobile, turning off **Enable dictation** disables both modes. Read aloud stays available.

**Settings → Voice** shows what most people change: **Transcribe with**, the model in use (with a **Download** button if it isn't on disk yet), **Language**, **Your dictionary**, and **Raw audio** (off by default). Everything else is under **Advanced**: Microphone, Recognition, Models, and the project dictionary. Settings search opens **Advanced** for you.

## Set up a local transcription model

The **Model** line downloads the selected model. To pick another, open **Advanced → Models**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced → Recognition**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (transcribes while you record so the text is ready sooner; turn it off if your machine falls behind).
- **Unload now** in **Advanced → Recognition** (on mobile, **Settings → Voice → Advanced → Model memory**) frees the loaded model from memory while the engine is idle. The model stays downloaded and selected. Hovering over or focusing the microphone, or returning to a mobile composer, can load it again before you record. Choose **Immediately** to skip automatic preloading.

## Hex live dictation (local)

When transcribing on a connected environment, you can switch **Settings → Voice → Speech engine** to **Hex (local)** to run stock [Hex](https://anoma.ly/hex/) (`hex service --embedded`) on that host:

- **Live dictation** (on by default): Words appear directly in the composer at your cursor as you speak, distinguishing tentative words from finalized phrases while letting you edit manually without losing edits. Undo reverses the dictated text in one step while keeping manual edits separate. Turning **Live dictation** off keeps Hex active in batch mode (transcribing after you stop).
- **Bilingual routing**: Defaults to `ivrit_whisper_large_v3_turbo` (Hebrew) paired with `whisper_large_v3_turbo` (**Model for other languages**) under **Language: Auto**, routing each phrase to the right model automatically.
- **Quick menu**: Right-click (or long-press on touch, or `Shift+F10`) the composer microphone button to choose a **Dictation pipeline**, toggle **Live dictation** or **Model for other languages**, or switch **Language** mid-session.
- **Hex program**: Auto-detects official and portable Hex installs on Windows (and `PATH` on macOS/Linux), or accepts an explicit executable path (requires provider-management permission).
- **Switching back**: Changing **Speech engine** back to **Built-in** stops Hex and restores your built-in model selection.

## Dictate and shortcuts

- You can keep typing, paste text, or mention files in the chat composer while you dictate. Cancelling dictation keeps your edits.
- Press the microphone button or `mod+shift+d` to start (`Esc` discards; max recording length: **5 minutes**). While you record, the microphone becomes **Stop**: press it or the shortcut again to put the transcript in your draft without sending.
- Configure tap vs. hold behavior in **Settings → Voice → Advanced → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- To dictate through another pipeline from the [studio](./studio.md), long-press the microphone (right-click on web and desktop) and choose one. Your saved canvases come first. The choice holds for every device until you change it, and a canvas you never saved is kept under a new name.
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Dictate in another Android app

On Android 13 or later, open **Settings → Dictation → Dictate in other apps** and enable **T3 Dictation** in Android’s keyboard list. No accessibility service is needed. In the other app, tap a text field and use the system keyboard switcher to choose **T3 Dictation**. On Samsung phones, turn on **Keyboard button on navigation bar** if the switcher is hidden.

Tap the floating microphone to start. Drag the circle to move it, even while recording. With a streaming pipeline, words appear at the cursor while you speak. Tap the red stop button to apply the final wording or the small × to discard the preview. If text is selected, T3 waits until you stop before replacing it. Batch transcription also waits until you stop. T3 uses the same dictation settings as your threads.

Tap the keyboard icon to type. Tap **EN** or **עב** to switch between English and Hebrew. The microphone uses your usual dictation settings and returns you to typing when you finish. Tap the down arrow to go back to just the floating microphone. In password fields and in T3 itself, only typing is available.

Tap the window icon to float or dock the keyboard. Drag the middle handle to move it, drag the diagonal arrow to resize it, and tap the percentage to change opacity. T3 remembers the layout separately for each screen size and orientation, including the cover and inner screens of foldables when Android reports different dimensions.

To choose another keyboard, tap the globe or hold the keyboard icon beside the floating microphone. To turn this feature off, disable **T3 Dictation** in the keyboard list.

### Try the Android assistant shortcut

On phones that let you choose T3 as the default digital assistant, the assistant gesture can start dictation when the microphone is visible on the keyboard or floating above the app. This replaces your usual assistant for all assistant gestures. T3 currently only handles dictation. With another keyboard active, switch to T3 Dictation first.

On supported Galaxy phones, open **Settings → Advanced features → Side button → Long press** and choose **Digital assistant**. Use its settings to select T3. If Samsung Keyboard takes over the button, try turning off **Use Side button for voice input when keyboard is open** in Samsung Keyboard settings. To undo the change, restore your previous assistant and Side button settings.

## Try speaker checks on a phone

First [save your voice and test the event canvases in Sound studio](./sound-studio.md#try-hebrew-dictation-in-a-crowd). Select **This device** for transcription, turn off **Raw audio**, then choose the event canvas in the dictation studio and save it. This syncs up to eight seconds of the reference recording to your settings. Hold the microphone to switch pipelines or return to your previous choice.

The event canvases can refine a voice profile locally after a quiet, confidently matched dictation is sent from chat. The profile uses voice features. You can turn learning off on the speaker check cards or reset the profile under **קולות** in Sound studio.

Tap the microphone to review a draft. With the double check selected and an empty chat draft, hold the microphone to opt into sending once after two seconds of silence. Stay in the chat. If there is too much noise, stop manually and review the draft. Speaker checks can make mistakes, especially with overlapping voices.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases in **Settings → Voice** (device-level) or scoped to a project/environment under **Advanced → Dictionary** (up to 100 combined entries; project entries take priority).
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Transcript cleanup** is off by default. On web and desktop, open the dictation [studio](./studio.md), add **ניקוי תמלול** before the draft and save. Remove the card and save to turn it off on this device. For recordings transcribed at the end, the model receives the transcript and nearby draft text to fix punctuation, numbers and spoken corrections. Choose a model, instructions and an optional correction cue on the card. Press **Skip** to insert the original transcript.
- **Live phrase correction** is off by default. Open the dictation [studio](./studio.md) from Settings and turn on the correction card for this device. The check card controls how likely a mistake must be before a phrase goes to the model. After a phrase settles, the model receives the unsent phrase and nearby draft text and can replace misheard words. It does nothing when the cleanup model is a coding agent, when you edited that phrase, or when the phrase is split around something you typed. A short highlight marks the change, and Undo removes it.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices—T3 Code uses the first connected device in the list. On web and desktop the list is in **Settings → Voice → Advanced → Microphone**; on mobile it is in **Settings → Voice**.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.

## Talk with Gemini Live or ChatGPT Live

Tap the phone beside the composer to call about the thread you are in, and tap it again to hang up. Hold it before you start to choose the voice provider.

Every machine that hosts your threads needs its own key for the provider you call. **Settings → Live voice** checks each machine and saves a key on one or all of them. It is the same key as in [**Settings → API keys**](./secrets.md#save-api-keys-once), so Decision Engine uses the same Gemini key and cloud dictation the same OpenAI key. ChatGPT Live also needs a Gemini key to look up earlier messages in the thread. Without a saved Gemini key, T3 Code uses `GEMINI_API_KEY` from that server's environment, which every agent and terminal on the server can also read.

Ask what the agent is doing, send a message, or stop a run. To change the queue directly, try “Remove the second message from the queue” or “Move the last message to the front.” You can also edit a queued message, send it to the running agent now, or resume a held queue. Asking for status or editing the queue does not send a message to the agent.

Ask the call to open a thread, project, machine, or settings page. It can also look up the agent tools available to you. During an active run, you can ask it to delegate a task in the background, check the task’s progress, or cancel it. When the thread is idle, ask for a separate thread if you want one. Actions depend on your permissions and the tools available on the host.

You can keep talking while the agent works. The call tells you when a run finishes or waits for your approval. Captions above the composer show what you said, the reply, and what the call just did. The call indicator grows with the sound level. Blue follows your microphone and purple follows the reply.

A call stays about the thread it started in, wherever you go in T3 Code. Away from that thread, a small pill shows its name: tap it to go back, or hang up there. Tapping the phone in another thread ends the call and starts a new one. Dictation waits until you hang up. If the connection drops, the call reconnects and picks up where it left off. On Android the call also continues while you use another app or lock the phone. A call nobody speaks in ends after 15 minutes, unless the agent is still working.

During a call, hold the phone button for sharing options. On desktop, hold the left mouse button. With a keyboard, focus the button and press Down Arrow. Share an image or the T3 screen, or turn on your camera. Browsers offer their own tab, window, or display picker. Stop sharing from the same menu, or with the button that appears beside the phone while you share. Audio and selected visuals go to the voice provider you chose.

**Settings → Live voice** also lets you choose a voice and language, set custom instructions, and control interruptions. Enable **Proactive vision** to let Gemini speak when something changes in the camera or screen you choose to share. Settings apply to the next call. Open the setup details to inspect the model, instructions, and available thread tools. When you start a call, it receives the thread title, what the agent is doing now, and the last exchange. A folded message contributes its preview until you expand it. During the call it checks the thread for status and can answer questions about earlier discussion. **Wait before answering** sets how long a pause it waits for before replying: Balanced and Patient let you stop to think mid-sentence. Agent MCP servers are not attached to Live calls.

Open a call in history to read its transcript and see its duration, token counts and estimated cost for the selected provider. When Google omits the input or output breakdown, the estimate shows a range. Calls are stored on the device that placed them, together across connected environments.
