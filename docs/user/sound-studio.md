# Sound studio

Wire sound tools together on a canvas and hear, see, and compare what each one does with your voice. The studio's own text is in Hebrew, and so is its live transcription.

Sound is one part of the [studio](./studio.md). Open **Studio**, then choose **אולפן קול** (sound) at the top:

- **Web and desktop**: From the sidebar or the command palette.
- **T3Code+ on Android**: From the apps menu or the command palette.

## Record for as long as you like

A recording ends when you stop it. There is no time limit other than free storage. In T3Code+, the phone itself keeps recording when you leave the studio, with a notification that can stop it. Opening the studio again picks up the same recording. In a browser, closing the page ends the recording.

If processing falls behind, the recording is not affected. The remaining work finishes after you stop.

## Try different paths

Tap a connection point to continue it with another node, or tap a wire to put a node in the middle. **קנבסים** (canvases) has ready-made paths for live transcription, noise removal, speaker labels, transcribing one saved voice, and a spoken password. To compare paths, open the **ניסוי** (test) tab, type the sentence that was read, and see which path came closest.

Some nodes answer a question, such as **זה הקול?** (is it this voice?). To transcribe only while the answer is yes, connect it straight to the transcription. The studio adds the node that stops everything else on the way.

Each node can run on the CPU, GPU, or NPU where its model supports it. The NPU is available only in T3Code+ on a phone that has one.

## What stays on the device

Recordings, saved voices, and results stay in the browser or on the phone. A node downloads its model once, when you first use it. Recognizing a voice is an experiment for your own use. Don't rely on it as a lock: a recording of your voice can open it.
