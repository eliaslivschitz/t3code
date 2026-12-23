# Studio

See how T3 Code does something from start to end on one canvas, and change it there. The studio's own text is in Hebrew.

- **Web and desktop**: Open **Studio** from the sidebar or the command palette.
- **Mobile**: Open **Studio** from the apps menu or the command palette.

Tap the name at the top to choose what to work on:

- **אולפן קול** (sound): Your own paths for recording, noise removal, speakers, and transcription. See [Sound studio](./sound-studio.md).
- **מצלמה ותוכן** (camera and content): What the camera does with the picture while you record, and what happens to a take after it reaches your computer. The part that runs on the phone appears only in the mobile app.
- **Magic Composer**: How a message is split into tasks, and how the destination and the model of each one are chosen. See [Magic Composer](./composer.md#magic-composer).
- **שיחות והוקים** (threads and hooks): What happens by itself during a thread, and your rules for the moment an agent finishes.
- **משימות מתוזמנות** (scheduled tasks): What starts each task, what is checked first, and where the result goes. See [Scheduled tasks](./project-settings.md).
- **זיכרון** (memory): What is remembered, where it is kept, and what reaches a new message. See [Continuity memory](./continuity-memory.md).
- **הכתבה** (dictation): The way from your voice to the text in the message, and when a model corrects it. Where your voice goes and what a model may see stay choices of each device. See [Voice input](./voice-input.md).
- **מה נכנס לשיחה** (what an agent gets): The instructions, memory, skills, and MCP servers that a new thread starts with, what an agent fetches only when it needs it, and what stays out. Set it for all projects, or differently for one. See [MCP servers and skills](./tools.md).

With several connected computers, choose one at the top. Each has settings of its own, except Magic Composer's rules: those are yours, and the same on all of them.

## Change a pipeline

Tap a step to see what it does and change it. Tap a connection point or a wire to add a step where one can go. A step that always happens has a lock and can't be removed.

Nothing takes effect until you save. Until then your changes stay in a draft, also when you close the studio. If something else was changed meanwhile, on another device or by an agent, the studio keeps both changes. When both changed the same thing, it asks which one to keep.

## Try it and follow it

Magic Composer can run a message through your unsaved draft. Nothing is sent. Dictation can correct a sentence you type, with the settings that are saved. While a message is being judged, and for past runs, each step shows what it chose, how sure it was, and how long it took. Threads, scheduled tasks, memory, and camera takes show their own past runs the same way.
