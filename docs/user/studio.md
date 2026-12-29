# Studio

See how T3 Code does something from start to end on one canvas, and change it there. The studio's own text is in Hebrew.

- **Web and desktop**: Open **Studio** from the sidebar or the command palette.
- **Mobile**: Open **Studio** from the apps menu or the command palette.

On mobile, Studio always returns to its own thread, with the conversation you had there, whichever chat you came from. Archive that thread to start a new one. Shortcuts to a pipeline, such as the one in the dictation menu, open there too. In T3Code+ with no matching chat open, choose a thread by name and server, or choose **Open the canvas** to work alone.

## Settings of one thread

**Studio** inside a thread is something else: a small canvas with what belongs to that thread only. It has its model, what its agent may do without asking, whether it opens on its page, whether it settles by itself, and Gortex where that is installed. Saving there changes no other thread and none of your general settings, and the pipelines below are not offered. To move the thread to another provider, use its composer.

On web and desktop, choose **Studio** in the thread header and **Messages** to return. On mobile, open the thread's actions and choose **Thread pipeline**, then **Edit in Studio**. Tap the chat icon to return. Your draft stays in the composer throughout.

## The pipelines

Tap the name at the top to choose what to work on:

- **אולפן קול** (sound): Your own paths for recording, noise removal, speakers, and transcription. See [Sound studio](./sound-studio.md).
- **מצלמה ותוכן** (camera and content): What the camera does with the picture while you record, and what happens to a take after it reaches your computer. The pipelines that the camera runs are the same on all your devices, so you can also build them on a computer. On the phone that films, tap **AI** in the camera to see them all and turn them on or off.
- **Magic Composer**: How a message is split into tasks, and how the destination and the model of each one are chosen. See [Magic Composer](./composer.md#magic-composer).
- **שיטת הפיתוח** (development method) lets you edit the adaptive pipeline or start another one. Connect **המשך** to the next step or the finish. For a revision that goes back to an earlier step, connect **נדרש תיקון** to **חזרה לשלב** and choose the destination. Use **ניסוי מקומי** to walk the route without running tools. Choose **פרסום גרסה** to make the change available to new runs on the selected server. Existing runs keep their version. Under **גרסאות**, choose an earlier version to try or edit it, then publish to restore it as a new version.
- **שיחות והוקים** (threads and hooks): What happens by itself during a thread, which model a new thread starts with and what happens when its usage runs out or an agent stops moving, and your own rules: at which moment they start, what is asked first, and what they do one after another. Rules that start at other moments or take several steps show only here, not in **Settings → Hooks**.
- **משימות מתוזמנות** (scheduled tasks): What starts each task, what is checked first, and where the result goes. See [Scheduled tasks](./project-settings.md).
- **זיכרון** (memory): What is remembered, where it is kept, and what reaches a new message. See [Continuity memory](./continuity-memory.md).
- **פעולות של פרויקט** (project actions): The commands you can run by hand, which one prepares a new worktree, and which one runs when a thread settles. A project follows the general list until you change an action there. Saving never runs anything. See [Project settings](./project-settings.md).
- **מעקב אחרי משימות** (task tracking with Beads): Who records a task, what moves it, and what closes it. Choose what happens to a task when its thread closes or its branch merges, whether agents may close one, and how sure the judge has to be.
- **הכתבה** (dictation): Play tries the canvas with your voice for up to a minute. Where the listening device can do it live, the cards light up as the sound reaches them and the text appears as you speak. Stop ends the trial and shows what each card did. If the canvas can't run here, Play opens **ניסיון**, which says why. The cards show the way from your voice to the text in the message, and when a model corrects it. Where your voice goes and what a model may see stay choices of each device. On the last card you choose how the text enters: as you speak, all at once at the end, or as you speak with a model that replaces it at the end. See [Voice input](./voice-input.md).
- **הקראה** (read aloud): What is read from a reply, whose voice reads it, how fast, and whether a finished answer in the open thread is read by itself. This belongs to the device you hold, and you can play a sample before you save. A cloud voice is still chosen in settings, because the text leaves your devices. Not in every app. See [Composer](./composer.md).
- **מה נכנס לשיחה** (what an agent gets): Your own instructions for every agent, and the memory, skills, and MCP servers that a new thread starts with, what an agent fetches only when it needs it, and what stays out. Set it for all projects, or differently for one. See [MCP servers and skills](./tools.md).

What you choose here is yours, and the same on all your computers. Only what belongs to one place stays there: a scheduled task runs on the computer that has its project, the speech engine is the one that is installed on each computer, and a phone keeps its own choice of which camera pipelines run.

## Change a pipeline

In **בדיקה וניטור** you can see when each settings source last answered and which cards are idle or blocked. **בדיקת שמירה ללא הפעלה** reopens a copy of the draft locally and checks whether its settings change in the process. This leaves the saved version untouched. In a collection of canvases you can also choose the canvas that opens first on this device. That choice affects navigation only.

### Voice and file trials

- In **הכתבה**, record a trial. Select a card and move the time slider to compare the sound, threshold and decision at the same instant. An open gate means that audio passed through. The engine may still be waiting for words.
- While a trial runs on this device, the **ניסיון** tab shows how soon the first words came, the longest wait for new ones, and how long each model took and where it ran. On a phone the bar at the bottom shows the first of these while you speak. **ההכתבות האחרונות במכשיר הזה** keeps the same numbers for the last 50 real dictations on this device. It never keeps words or sound, and **ניקוי הרשימה** empties it.
- The recognizers that run in the canvas, Zipformer and Whisper Turbo, give each word a raw score (**ציון גולמי**) from 0 to 1 for how sure they were. After the first finished sentence, the trial and the list of recent dictations show how many words had a score and how the scores spread. **אין ציונים מהמנוע** means that the words came without scores, such as after a model rewrote or translated the text. To mark weak words in the text of a trial, set **לסמן מילים שהמודל בטוח בהן פחות מ** on the card of the recognizer. It is in percent, so 40 marks words that scored under 0.40, and 0 marks nothing. Marking never changes the text, and trials show it only where this device runs the canvas. Such a trial also counts the draft words that were replaced.
- The score multiplies how sure the model was of each piece of the word, so long words score lower and 0.70 isn't a low score. In a test of Zipformer alone on about 300 words from three recordings of one speaker, a mark of 40 marked 36 words, 19 of them wrong. A mark of 70 marked 131 words, 34 of them wrong. The cards before the recognizer change this: with noise cleanup before it, a mark of 40 marked 35 words, 26 of them wrong. Your recordings can differ too, and the lab below measures them. Whisper Turbo scores higher, so don't compare its scores or marks with those of Zipformer. Alone on the same recordings, a mark of 60 marked 45 of its 296 words, 35 of them wrong.
- A raw score isn't the chance that a word is right. It also says nothing about words that were spoken and never written, because they have no score.
- To find a better way to dictate, open **מעבדת רגרסיה** in the **ניסיון** tab. Choose recordings, open each one and write what was really said, and choose **להשוות**. T3 Code takes the first minute of each through up to 100 variations of your saved pipeline on this device and compares them with it. Mark when somebody else speaks, such as `0:12-0:18`, to also see how much of them got through. It never changes your pipeline. It names a better one only when at least three different recordings and 150 words show a clear difference. If your saved pipeline lets in only your voice, every variation keeps that check, and T3 Code names a better one only after it also measured at least ten seconds of marked speech by somebody else.
- The lab also checks what the scores are worth on your recordings. **ציון גולמי מול טעויות** counts the words and the wrong ones in each range of scores. **מה סימון היה מוצא** tries different marks: how many words each would mark, how many of those were really wrong, and how much of all the errors that finds. Words that were never written count as errors there, and no mark can find them. **שיעור הטעויות שנמדד בהקלטות האלה** is the error rate that was measured, with a 95% range. It holds for these recordings only, and marking doesn't use it. Groups of fewer than 30 words show counts without a percentage. The lab says how well the score separates wrong words from right ones only when it has at least ten of each. The last two tables compare the draft with the final text: how often a word with a low score was replaced. None of this affects which pipeline the lab prefers.
- In a trial with **קולות אחרים**, choose **פיצול דוברים וחפיפות** to hear the original overlap and an estimate with your own voice reduced. A voice reference is required. Models can take time to download. Separation can leave some of each voice in the other track. Only clips you choose to save appear in the local archive. Tap delete twice to remove a clip.
- In **תמלול קבצים והקלטות**, choose a recording to test its first minute locally. Some formats take a minute to play through silently. The trial stops before external summarization. Choose the default transcription canvas on the source card.
- In **אסיסטנט קולי**, saving a change keeps the current call settings. Use **פייפליין לשיחה** to apply the edited version to future calls on this device. A previously activated copy can differ from the canvas.

### Safe previews

In the voice assistant, **ניסוי עם קובץ** substitutes a local recording for the microphone. It shows the text or audio level at the assistant input without contacting a provider, changing your active choice or starting a conversation.

Use **ניסוי החלטה** in Beads to compare the current and proposed completion thresholds without closing a task. In a thread, **הגדרות בפועל** shows which choices will change. You can remember navigation, code map and auto-close preferences on the device and apply them to another draft. Permissions and model choices stay with their original thread.

In **קנבס כללי**, try the local text and gate example. Flip the condition and repeat the run to see where the text stops. Text, switches, logic, text gates, routing and draft previews run locally. Other cards describe a plan. The trial sends no message and starts no automation.

The project actions preview shows the proposed commands and which ones would run automatically. The context preview shows inherited settings, server modes and skill choices. Both use the current draft and leave projects and agent sessions unchanged.

### Edit cards and wires

Tap a step to see what it does and change it. To add one, tap a connection point or a wire, and choose from the steps that can take what comes out there. Drag from one point to another to connect them, or cut a wire to take a step out of the way. What goes in at the start and what comes out at the end stay; what happens between them is yours. A few steps always happen, and those can't be removed.

You don't have to begin with an empty canvas. The button in the corner lists ready ways to work, such as a Magic Composer that corrects your words before it decides, or a dictation that hears only your voice. Choosing one changes nothing until you save, so look around first. In both of them **הרגיל** (the usual) is how it works from the start. To keep a canvas of your own for later, give it a name in the same list. It is then in that list on all your devices.

To change the recognizer while keeping the rest of a dictation pipeline, open its transcription card and use **מנוע התמלול בפייפליין**. Choose **Zipformer** for live Hebrew or **Whisper Turbo** for transcription after a pause. The regular card uses the computer's Hex or built-in settings when the computer listens. On phones that support running the canvas, **This device** uses system dictation for the plain microphone-to-regular-recognizer path and Zipformer for the regular card when other processing steps are connected. An explicit recognizer card selects that model. Try a short recording before saving. The pipeline is shared, and the listening destination remains a per-device choice.

On a supported T3Code+ phone, choose **תמלול מדויק → על מה לרוץ → NPU בניסיון** to try Hebrew Whisper Turbo. The first run downloads about 1.4 GB from the configured mirror. Use Wi-Fi and keep the private network connected. The encoder runs on the NPU and the decoder runs on the CPU. If the encoder cannot use the NPU, the trial stops and displays the failure. Regular dictation keeps its existing processor choice.

To run Zipformer on the phone's NPU, open its card in T3Code+ on an Android phone with a Snapdragon chip and tap **בדיקת NPU מול CPU**. The first check downloads about 200 MB. It runs a built-in example on both processors, compares the numbers and the words, then shows the time per piece, heat and battery readings. Unplug the charger first to compare the battery readings. When the check passes, set **על מה לרוץ** to **NPU**. Until then, and on every other device, Zipformer stays on the CPU. An update of the app or of Android needs a new check. If the NPU stops in the middle of a dictation, the CPU continues from the same place, and the phone keeps using the CPU until another check passes. The same happens if the app breaks down while Zipformer is open on the NPU: the next dictation starts on the CPU, and the card says why. A check that you stop in the middle stores no result. **למחוק את המודל של ה־NPU** removes the downloaded and prepared files.

To see the first words sooner with Zipformer, open its card and turn on **טיוטה מוקדמת**. Zipformer normally writes each time about 1.3 seconds of sound are complete. With this on, it also reads the sound that is still coming in, about three times a second, and shows what it hears as a guess that the regular transcription then replaces. On a computer the first words appear about a second sooner. The words that stay in the draft are the same as without it, and a guess can be wrong for a moment. A card that acts on words, such as **נאמר משפט**, waits for the regular transcription and never acts on a guess. This takes about four times the recognizer's usual processing, so the guesses stop whenever the device falls behind, and a recording that runs through faster than it was spoken shows hardly any. While the recognizer is still loading, as in the first dictation after a restart, the first words come with the regular transcription. If a guess fails, the guesses stop until the next dictation and the regular transcription goes on. **כל כמה זמן לנחש** sets how often it guesses. With a voice check in the pipeline, the first words still wait for the check, which judges half a second at a time.

Personal Android builds can set the Gradle property `t3WhisperTrialFolder` to an HTTPS directory containing the pinned SM8850 encoder files named by their SHA-256 hashes with `.onnx` and `.bin` extensions. The trial stays disabled without a mirror or on a different chip.

**When something isn't there yet**: Add **צעד משלך** (a step of your own) anywhere, and write what should happen there. It is marked as not working yet, and the rest goes on as if it weren't there. **לשלוח סוכן** opens a thread with an agent that builds it. On every other step, **לבקש שינוי** asks an agent for what its settings can't do.

Nothing takes effect until you save. Until then your changes stay in a draft, also when you close the studio. Tap **טיוטה · מה השתנה?** to review or undo them. **סידור הכרטיסים** moves the cards, and **תבניות ושמירות** opens the presets and saved layouts. If something else was changed meanwhile, on another device or by an agent, the studio keeps both changes. When both changed the same thing, it asks which one to keep.

On the phone that films, add a **תצוגה** (view) step to a camera pipeline to see the live picture on the canvas, before a step changes it or after. Add several to compare them, and tap one to fill the screen. Changes show in the picture before you save, and the camera stops when you leave the canvas.

**An effect that doesn't exist yet**: Describe it in a thread, such as "make the background black and white and let the edges glow when I speak". The agent writes it into the **פילטר** (filter) step of a pipeline, as **אפקט משלך** (your own effect), and you see it in the camera's picture and in the saved video. Connect **זיהוי בתמונה** (find in the picture) to the filter when the effect should tell a person from the background. If your phone can't run an effect, the camera stays open without it and says why.

**From a take to Instagram**: Add **אינסטגרם** to the camera canvas, or pick the ready-made way **עד אינסטגרם**. Write which account posts and which phone uploads. For every new take, an agent then writes the post in the take's thread and shows you the text and the video. Nothing goes out until you approve that post, with the button or by answering "yes". Any other answer is a change request, and you are asked again about the new text. To post a take that is already there, ask in its thread.

- The upload uses the Instagram app on a phone that is connected to the computer that received the take, the way you would do it by hand. Set the phone up first under [Devices](./devices.md), and sign in to the account yourself. The phone's screen is busy for a few minutes, and it has to be unlocked.
- Turn off **לשתף לבד אחרי האישור** (share by itself after approval) to keep the last tap for yourself.
- **הטקסט של הפוסט** (the text of the post) says how to write, such as length, tone, and hashtags.

A camera pipeline that you save on a computer is on a connected phone within seconds. A phone that was off gets it the next time it connects. If the same pipeline was changed in two places meanwhile, both stay: the newest one keeps its place, and the other becomes a copy named after the device it came from. Which pipelines run, and which models are installed, stay choices of each phone.

## Try it and follow it

In Magic Composer, open **קלט לניסיון** (trial input) or the **ניסיון** tab. Enter a message and choose an existing chat or a project for a new chat. Each **ברירת מחדל** button resets just its field. The trial starts with a blank message and a new chat draft in the most recently used project. Choosing a chat uses its project until you reset the chat. **לנסות** asks real models to assess the message using your unsaved canvas. It doesn't send the message to a chat or save the sample with the canvas.

Dictation can take a sentence you type, or a short recording, through the steps you drew, saved or not. While a message is being judged, and for past runs, each step shows what it chose, how sure it was, and how long it took. Threads, scheduled tasks, memory, and camera takes show their own past runs the same way.

## Ask an agent

In a thread, say what you want to change, such as "add a second reviewer to that hook" or "make a task that runs every morning". The agent changes the same canvas that you see here, by the same rules, and tells you what changed. Ask for a preview to hear what a change would do before it is saved.

An agent can't save a rule that starts work by itself, a change to a step in your own words, or a setting it could not change before, without your yes. The question in the thread lists what changes. Subagents, and threads that a hook, a workflow, or a schedule started, can look and suggest, and never save. Sound can be changed only in the studio.
