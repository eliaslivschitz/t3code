# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Transcripts land in your draft for review—nothing is sent to an agent until you submit.

## Dictate without opening a thread

Hold **New thread** or **T3 Assistant** for half a second, then let go and speak. A bar shows where your words go. Press **Send** to stop and send, or **Stop** to read the transcript first. **Review** opens it in the composer.

- Every hold on **New thread** starts a separate thread, with the project and model a new thread would use.
- Holding **T3 Assistant** adds a message to your Assistant thread. What you had already typed there stays as it was.
- Inside an open thread, the floating **Development Assistant** button works the same way (tap for a live assistant call or open, hold to dictate), routing to that project's continuous Development Assistant thread with a link to the open thread—creating one on first use or using the thread chosen in Project settings.
- Nothing is sent until you press **Send**. A transcript you leave waiting stays as an unsent draft.

## Send a recording

Set **Settings → Dictation → Output** to **Audio recording** on this device to record a message for a model that accepts audio. Press **Send** while recording to stop and send in one step. To review the recording first, press **Stop**. You can remove it or keep typing. When you send, your typed text and recording go together in one message. Once sent, the recording stays in the thread for playback.

On Android, the phone shows a private live caption above the composer when the local speech model is ready. The last visible words stay with the recording on this phone. They are never added to your typed message or sent to the agent. The phone skips the caption if the model is unavailable and does not transcribe the file again after sending. The recording goes on while you use another thread or another app.

Dictation is the default. It still applies to other editors and models that don’t advertise audio support. You can also attach an existing `.wav` or `.m4a` file.

- With a ChatGPT sharing connection, Codex uses dictation even when **Output** is **Audio recording**. With a Codex CLI connection, you can send recordings to models that support audio.
- [Antigravity](./providers-antigravity.md#skills-and-attachments) supports WAV and other audio formats up to 20 MiB per file.
- [ACP Registry and local ACP agents](./providers-acp.md) that advertise audio prompts receive up to 10 MiB of WAV audio per message. If FFmpeg is available on the host, T3 Code can convert AAC recordings in M4A files to WAV within that limit. Other files remain available by path.

## Choose where audio goes

These destinations apply to dictation. With **Audio recording**, the recording can upload to the thread’s environment as soon as it’s attached. The agent receives it when you send the message.

Dictation runs through the pipeline in [Studio](./studio.md). Pick where it runs in **Settings → Dictation** and choose the recognizer on the canvas.

- On **web and desktop**, choose a connected computer under **Transcribe on**. When T3 Code runs on the computer you are using, the first microphone press can set up that computer automatically. A previous Apple Speech or direct cloud selection stays off until you choose a computer.
- On **iOS and Android**, **Transcribe on → This device** keeps microphone audio on the phone. The initial pipeline connects the microphone to Zipformer and then to your draft. The first use downloads the model. Open Studio to choose a different local pipeline. A text rewrite or draft correction can send words to a connected computer. Only a pipeline with [background correction](#improve-recognition-and-cleanup) also sends the audio, to your computer with Hex.
- To use a computer from your phone, choose it under **Transcribe on** and confirm that T3 Code may send it recordings. A previous direct cloud selection needs a new choice. If its connection drops while you speak, keep going: T3 Code records on, and the words follow when the computer is back.

A host that receives M4A recordings needs FFmpeg on its PATH to decode them.

## Where settings live

To hide the microphone and disable the shortcut, open **Settings → Dictation**. On web and desktop, set **Transcribe on** to **Off** and **Output** to **Text**. If you leave **Output** on **Audio recording**, you can still record for supported models. On mobile, turning off **Enable dictation** disables both modes. Read aloud stays available.

Open the dictation pipeline from **Settings → Dictation** to change the recognizer or connect processing steps. Microphones and local model downloads are under **Advanced**.

## Set up a local transcription model

The **Model** line downloads the selected model. To pick another, open **Advanced → Models**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced → Recognition**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (transcribes while you record so the text is ready sooner; turn it off if your machine falls behind).
- **Unload now** in **Advanced → Recognition** (on mobile, **Settings → Dictation → Advanced → Model memory**) frees the loaded model from memory while the engine is idle. The model stays downloaded and selected. Hovering over or focusing the microphone, or returning to a mobile composer, can load it again before you record. Choose **Immediately** to skip automatic preloading.

## Hex live dictation (local)

Choose a connected computer for dictation, then open the dictation pipeline in Studio. Select [Hex](https://anoma.ly/hex/) on the recognition node. Connect the microphone to that node and its text output to the draft.

With live dictation enabled, words appear at the cursor as you speak. You can edit them as you go. Turning live dictation off keeps Hex active and transcribes after you stop. To switch back, select the computer’s built-in model on the node.

## Dictate and shortcuts

- You can keep typing, paste text, or mention files in the chat composer while you dictate. Cancelling dictation keeps your edits.
- Press the microphone button or `mod+shift+d` to start (`Esc` discards). While you record, the microphone becomes **Stop**: press it or the shortcut again to put the transcript in your draft without sending.
- Configure tap vs. hold behavior in **Settings → Dictation → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- To dictate through another pipeline from the [studio](./studio.md), long-press the microphone (or right-click it on web and desktop), open **Dictation pipeline** and choose one. With a model that accepts audio, the same menu switches between **Text** and **Audio recording**. Your saved canvases come first. T3 Code saves an unsaved canvas under a new name before switching.
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Keep dictating while you move around

Dictation goes on until you stop it. Open another thread, a settings page or, on Android, another app or the lock screen: the words still go into the draft you started in. On Android a notification stays visible with a **Stop** button. On web and desktop a small pill names the thread, with **Stop** beside it. If the connection to a computer that runs Hex drops, keep talking for up to ten minutes. The words follow when it is back.

During a phone call, Android gives the microphone to the call. T3 Code pauses and goes on after it.

If something still interrupts a dictation on Android, such as a voice call in T3 Code or Android closing the app, the recording waits above the composer of its thread. Choose **Transcribe** to add the words to your draft, or **Delete**. T3 Code never sends it for you. **Settings → Dictation** lists every saved recording with their total size, and you can share one as an audio file. When the phone's storage is almost full, dictation stops and says so, and what you said is kept. Recordings for a T3 Connect computer are hidden when you sign out and come back when you sign in again.

### Show what you are talking about (T3 Plus)

When a dictation goes on in another app, two buttons float above it: **Stop** and a camera. The buttons do not show until T3Code+ accessibility is on, which **Settings → Dictation** opens for you. On other T3 screens, the camera is in the small dictation pill.

- **Tap the camera** for a screenshot. It lands in your draft at the point you had reached.
- **Hold the camera while you talk** to say what the screenshot shows. The words you say until you let go follow the picture in brackets.

Take as many as the message can hold. Each one is in your draft as soon as you take it, and you can remove any of them before you send. Cancelling the dictation removes them too. With **Audio recording** on, each screenshot shows its time in the recording instead.

T3 Code takes a picture only when you press the camera. It takes none of a screen with a password field, and it tells you when an app blocks screenshots. Screenshots of other apps need Android 11 or later.

Turn the buttons off under **Settings → Dictation → Floating button while dictating**, or only the camera under **Screenshots while dictating**.

## Dictate in another Android app

- **Floating dictation bubble (T3 Plus)**: Open **Settings → Dictation → Floating dictation bubble** and enable T3Code+ accessibility when prompted. A draggable microphone appears above your current keyboard whenever a non-password text field is focused in another app, without switching keyboards. T3 remembers its position separately per screen size (including folded and unfolded screens).
- **Dictation keyboard (Android 13+, not in T3 Lite)**: Open **Settings → Dictation → Dictation keyboard** and enable **T3 Plus Dictation** (or **T3 Dictation** on standard builds) in Android’s keyboard list. No accessibility service is needed. In the other app, tap a text field and use the system keyboard switcher to choose it. On Samsung phones, turn on **Keyboard button on navigation bar** if the switcher is hidden.

Tap the floating microphone to start. Drag the circle to move it, even while recording. With a streaming pipeline, words appear at the cursor while you speak. Tap the red stop button to apply the final wording or the small × to discard the preview. If text is selected, T3 waits until you stop before replacing it. Batch transcription also waits until you stop. T3 uses the same dictation settings as your threads.

With the dictation keyboard active, tap the keyboard icon to type. Tap **EN** or **עב** to switch between English and Hebrew. The microphone uses your usual dictation settings and returns you to typing when you finish. Tap the down arrow to go back to just the floating microphone. In password fields and in T3 itself, dictation is unavailable.

Tap the window icon to float or dock the keyboard. Drag the middle handle to move it, drag the diagonal arrow to resize it, and tap the percentage to change opacity. T3 remembers the layout separately for each screen size and orientation, including the cover and inner screens of foldables when Android reports different dimensions.

To choose another keyboard, tap the globe or hold the keyboard icon beside the floating microphone. To turn off the keyboard method, disable **T3 Plus Dictation** (or **T3 Dictation**) in the keyboard list.

## Make T3 your phone's assistant (Android 12 and later)

T3Code+ and T3 Lite can each be the phone's digital assistant. Then the assistant button or gesture opens T3 over the app you are in, without leaving it. iOS does not let an app take that place.

1. In T3Code+, open **Settings → Dictation → Phone assistant**. In T3 Lite, open **Phone assistant** from the thread menu.
2. Choose the app in Android's list of digital assistants.
3. On Galaxy phones the side button is a separate setting. Open the phone's **Settings → Advanced features → Side button → Long press** and choose **Digital assistant**.

What the button does depends on what is in front of you:

- **You are typing with the T3 dictation keyboard, or its floating microphone shows:** dictation starts in that field.
- **A dictation is running:** it stops and keeps the text. This works on a locked phone too.
- **Anything else:** a T3 Assistant call opens at the bottom of the screen, with the voice and provider from [Live voice](#talk-with-gemini-live-or-chatgpt-live). **Open in T3** goes on in the app. If your assistant uses a Studio pipeline, the call ends there and its thread opens.
- **The phone is locked:** Android asks you to unlock it first, and T3 answers the press after that. Nothing is recorded before.

T3 does not listen in a password field that its own keyboard serves. It cannot see which field another keyboard is in. To dictate where another keyboard is open, switch to the T3 dictation keyboard first. Closing the window, locking the phone or going to another app ends the call.

The phone vibrates when the microphone opens. T3 listens only after you press the button or tap **Talk**, and a press counts for 30 seconds. If unlocking or connecting takes longer, press again. It has no wake word and never reads the screen behind it. When another app opens the assistant, T3 waits for your tap.

Android by itself gives its assistant access to messages and the call log when the app declares them, even if you refused before. T3Code+ declares them and T3 Lite does not. The assistant needs neither, and you can take the access away in Android's permissions for the app.

If Samsung Keyboard takes over the button, turn off **Use Side button for voice input when keyboard is open** in its settings. To go back, choose your previous assistant in the same Android list. For Bixby on the side button, choose **Bixby** under **Side button → Long press**.

## Try speaker checks on a phone

First [save your voice and test the event canvases in Sound studio](./sound-studio.md#try-hebrew-dictation-in-a-crowd). Select **This device** for transcription, set **Output** to **Text**, then choose the event canvas in the dictation studio and save it. This syncs up to eight seconds of the reference recording to your settings. Hold the microphone to switch pipelines or return to your previous choice.

Before you rely on it, press Play in the dictation studio and speak. If the speaker check card then shows that it matched your voice only a small part of the time, most of what you say is blocked. Record your voice again under **קולות** in Sound studio, on the device you dictate with, and try once more.

The event canvases can refine a voice profile locally after a quiet, confidently matched dictation is sent from chat. The profile uses voice features. You can turn learning off on the speaker check cards or reset the profile under **קולות** in Sound studio.

Tap the microphone to review a draft. With the double check selected and an empty chat draft, hold the microphone to opt into sending once after two seconds of silence. Stay in the chat. If there is too much noise, stop manually and review the draft. Speaker checks can make mistakes, especially with overlapping voices.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases under **Settings → Dictation → Advanced → Dictionary**, for this device or for a project or environment (up to 100 combined entries; project entries take priority).
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Spoken punctuation** is off by default. In the dictation [studio](./studio.md), add **פיסוק בקול** between the transcription and the draft and save. Then say marks in Hebrew or English, such as “פסיק”, “question mark” or “new line”. A word that sounds like part of the sentence, as in “a long period”, stays a word. In the middle of a sentence a mark is written only when a new clause or list item clearly follows, so pause after it if it stays a word. At the end of a phrase the mark is nearly always written, so a sentence that ends with the name of a mark, such as “the client asked for a comma”, can lose that word. “New line” as the very last words of a dictation is not kept.
- **Background correction** is off by default. In the dictation [studio](./studio.md), choose the ready-made **עברית חיה ותיקון ברקע מ־Hex**, or add **תיקון ברקע מהמחשב** after the draft, and save. Words still appear as you speak. Every few sentences, a connected computer that transcribes with Hex listens to them again and replaces what it heard differently. Once you change a dictated word by hand, everything you dictated up to then stays as it is. A message you already sent never changes. When no such computer is connected, the text stays as it was written. It works after Zipformer or Whisper Turbo. On the card you choose how long the end of a dictation waits for the last correction.
- **Transcript cleanup** is off by default. On web and desktop, open the dictation [studio](./studio.md), add **ניקוי תמלול** before the draft and save. Remove the card and save to turn it off on this device. For recordings transcribed at the end, the model receives the transcript and nearby draft text to fix punctuation, numbers and spoken corrections. Choose a model, instructions and an optional correction cue on the card. Press **Skip** to insert the original transcript.
- **Live phrase correction** is off by default. Open the dictation [studio](./studio.md) from Settings and turn on the correction card for this device. The check card controls how likely a mistake must be before a phrase goes to the model. After a phrase settles, the model receives the unsent phrase and nearby draft text and can replace misheard words. It does nothing when the cleanup model is a coding agent, when you edited that phrase, or when the phrase is split around something you typed. A short highlight marks the change, and Undo removes it.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices—T3 Code uses the first connected device in the list. On web and desktop the list is in **Settings → Dictation → Advanced → Microphone**; on mobile it is in **Settings → Dictation → Advanced**.
- **A microphone that sends no sound**: T3 Code tells you, keeps recording, and takes the notice away when sound returns. In another Android app, the dictation notification says it. **Try again** opens the microphone again within the same dictation, and you can choose another one (not in T3 Lite). A phone recording that is transcribed at the end only shows the notice. Stop and start again if the sound does not return.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.

## Talk with Gemini Live or ChatGPT Live

Tap the phone beside the composer to call about the thread you are in, and tap it again to hang up. Hold it before you start to choose the voice provider.

Every machine that hosts your threads needs its own key for the provider you call. **Settings → Live voice** checks each machine and saves a key on one or all of them. It is the same key as in [**Settings → API keys**](./secrets.md#save-api-keys-once), so Decision Engine uses the same Gemini key. ChatGPT Live also needs a Gemini key to look up earlier messages in the thread. Without a saved Gemini key, T3 Code uses `GEMINI_API_KEY` from that server's environment, which every agent and terminal on the server can also read.

Ask what the agent is doing, send a message, or stop a run. To change the queue directly, try “Remove the second message from the queue” or “Move the last message to the front.” You can also edit a queued message, send it to the running agent now, or resume a held queue. Asking for status or editing the queue does not send a message to the agent.

Ask the call to open a thread, project, machine, or settings page. It can also look up the agent tools available to you. During an active run, you can ask it to delegate a task in the background, check the task’s progress, or cancel it. When the thread is idle, ask for a separate thread if you want one. Actions depend on your permissions and the tools available on the host.

You can keep talking while the agent works. The call tells you when a run finishes or waits for your approval. Captions above the composer show what you said, the reply, and what the call just did. The call indicator grows with the sound level. Blue follows your microphone and purple follows the reply.

A call stays about the thread it started in, wherever you go in T3 Code. Away from that thread, a small pill shows its name: tap it to go back, or hang up there. Tapping the phone in another thread ends the call and starts a new one. Dictation waits until you hang up. If the connection drops, the call reconnects and picks up where it left off. On Android the call also continues while you use another app or lock the phone. A call nobody speaks in ends after 15 minutes, unless the agent is still working.

During a call, hold the phone button for sharing options. On desktop, hold the left mouse button. With a keyboard, focus the button and press Down Arrow. Share an image or the T3 screen, or turn on your camera. Browsers offer their own tab, window, or display picker. Stop sharing from the same menu, or with the button that appears beside the phone while you share. Audio and selected visuals go to the voice provider you chose.

**Settings → Live voice** also lets you choose a voice and language, set custom instructions, and control interruptions. Enable **Proactive vision** to let Gemini speak when something changes in the camera or screen you choose to share. Settings apply to the next call. **Assistant pipeline** shows which [Studio](./studio.md) pipeline Assistant calls go through, and **Use default** goes back to a call without one. A pipeline can bring its own voice provider. Past calls and what they cost are under **Call history**. Open the setup details under **Advanced** to inspect the model, instructions, and available thread tools. When you start a call, it receives the thread title, what the agent is doing now, and the last exchange. A folded message contributes its preview until you expand it. During the call it checks the thread for status and can answer questions about earlier discussion. **Wait before answering** sets how long a pause it waits for before replying: Balanced and Patient let you stop to think mid-sentence. Agent MCP servers are not attached to Live calls.

Open a call in history to read its transcript and see its duration, token counts and estimated cost for the selected provider. When Google omits the input or output breakdown, the estimate shows a range. Calls are stored on the device that placed them, together across connected environments.
