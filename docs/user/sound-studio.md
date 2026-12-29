# Sound studio

Wire sound tools together on a canvas and hear, see, and compare what each one does with your voice. The studio's own text is in Hebrew, and so is its live transcription.

Sound is one part of the [studio](./studio.md). Open **Studio**, then choose **אולפן קול** (sound) at the top:

- **Web and desktop**: From the sidebar or the command palette.
- **T3Code+ on Android**: From the apps menu or the command palette.

## Record for as long as you like

A recording ends when you stop it. There is no time limit other than free storage. In T3Code+, the phone itself keeps recording when you leave the studio, with a notification that can stop it. Opening the studio again picks up the same recording. In a browser, closing the page ends the recording.

If processing falls behind, the recording is not affected. The remaining work finishes after you stop.

## Try different paths

Tap a connection point to continue it with another node, or tap a wire to put a node in the middle. The name at the top opens ready-made paths for live transcription, noise removal, speaker labels, transcribing one saved voice, and a spoken password. To compare paths, open the **ניסוי** (test) tab, type the sentence that was read, and see which path came closest.

Some nodes answer a question, such as **זה הקול?** (is it this voice?). To transcribe only while the answer is yes, connect it straight to the transcription. The studio adds the node that stops everything else on the way.

Each node can run on the CPU, GPU, or NPU where its model supports it. The NPU is available only in T3Code+ on a phone that has one.

Cleaning can cost words even when it sounds better. On **ניקוי רעש קל** and **ניקוי רעש חזק**, set **מתי לנקות** to **רק כשיש רעש** to leave clear speech untouched and clean only while there is steady noise behind it. Start with **כמה לנקות** at about half. A trial shows how much of the time the node cleaned, so you can compare the words with and without it. In dictation, the ready-made canvas **עברית חיה · ניקוי רק כשיש רעש** is set up this way. Wind that comes in gusts mostly passes through as it is.

## Try Hebrew dictation in a crowd

Under **קולות**, record about ten seconds of your voice alone and save it as **אני**. Tap the name at the top and try **אירוע · בידוד ואימות כפול**. The studio shows speakers on a separate timeline. It cleans the sound, isolates the saved voice and checks it against two speaker models before transcribing. Try **אירוע · סינון מהיר** if the phone falls behind. It uses one speaker check and skips isolation. Download the models before leaving Wi-Fi.

Record a short test with someone speaking nearby and check the words. Overlapping voices can still get through, and the checks can cut off parts of your speech. Recording here saves a local take without sending a message. Saving a voice for use in [chat dictation](./voice-input.md#try-speaker-checks-on-a-phone) also copies up to eight seconds of it to your synced settings.

## Hear a text read aloud

Choose **להקריא טקסט** (read a text) from the name at the top, write or paste the text, and press **הקראה**. Tap the reading node to choose one of fifteen voices, change the speed, or save what you heard as a sound file. It reads Hebrew and English, also in the same sentence. If a Hebrew word comes out wrong, add its vowel points.

The reading node can also follow a transcription. Two ready-made canvases repeat every sentence you say, one in another voice and one in English. Use headphones with them, so the microphone doesn't hear the reading.

## What stays on the device

Recordings, saved voices, text that is read aloud, and results stay in the browser or on the phone. A canvas that you save, with the text written in it, is also kept on the connected computer, so it is in the studio on your other devices too. One with more than about 60,000 characters of text stays only where you saved it. A node downloads its model once, when you first use it. For reading aloud that is about 500 MB. Recognizing a voice is an experiment for your own use. Don't rely on it as a lock: a recording of your voice can open it.
