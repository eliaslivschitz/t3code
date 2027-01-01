# Messages and context

Use the composer to send prompts, attach files, reference threads or pull requests, invoke skills, and steer or queue follow-ups.

## Limits and large pastes

- **Message length**: Up to 120,000 characters.
- **Large pastes**: Pasting 32 KiB+ of text (or any paste that would exceed the message limit) turns it into a text-file attachment so it doesn't bloat the prompt. Use `Cmd+Shift+V` (Apple) or `Ctrl+Shift+V` (Windows/Linux) to paste inline instead.

## Formatting

The composer renders Markdown live as you type and reveals raw markers when your cursor enters styled text. The agent receives the exact Markdown you typed.

- Disable live styling, list continuation and nesting, and wrapping of selected text in **Settings → Chat → Rich text composer**.
- Standard Markdown triggers (`- `, `1. `, `- [ ] `, `> `, `# `, `---`, and ` ``` ` + Enter) create lists, quotes, headings, rules, and code blocks.
- In lists/quotes, `Shift+Enter` continues (or exits on an empty line), and `Tab` / `Shift+Tab` indents or outdents.
- In code blocks, `Enter` keeps indentation, `Tab` / `Shift+Tab` indents selected lines, and closing ` ``` ` + Enter (or two blank lines) exits the block.

## Attach files

Attach up to **100 files** per message:

- **Images**: Up to 10 MiB each, 80 MiB total per message. HEIC/HEIF photos are converted to JPEG, and oversized photos are resized automatically.
- **Other files (including videos)**: Up to 50 MiB each (subject to environment limits). On web and desktop, you can attach files up to 2 GiB each on this computer or over a direct LAN or Tailscale connection. Video attachments pass a file path. Only [Antigravity](./providers-antigravity.md#skills-and-attachments) sends supported videos natively to Gemini models.

Files upload to the environment's machine as soon as you attach them, and all uploads must finish before sending. Provider and model limits still apply.

- **Web and desktop**: Drag, paste, or pick files. Reloading before an upload finishes requires re-attaching.
- **Mobile**: Pick files, share into T3 Code via the system share sheet, or drag images in Android split screen.

In the desktop app, when the thread's environment runs on this computer, drag a
folder onto the composer or choose **Folder…** from the attach button to add its
path. Nothing is uploaded, so there is no size limit; the agent reads the folder
in place.

See [images and videos](#images-and-videos-in-messages) for previewing and saving media.

## Saved prompts

Keep the prompts you use often in a library, grouped by category. Choose **Prompts** from the attach button, then pick one: its text goes in at your cursor, and nothing is sent until you send it.

Add, edit, and delete prompts in the same place, or ask an agent to. The library is yours, so it is the same on every environment. An environment that was offline catches up when an app of yours connects to it. An app paired without permission to change settings, such as T3 Lite, can use the prompts but not change them.

## Send while the agent is working

Choose your default follow-up behavior in **Settings → Chat → Follow-up behavior** (per client):

- **Queue**: Holds the message on the server for the next turn.
- **Steer**: Injects the message into the running turn (when supported by the agent).

Shortcuts while a turn is running:

- **Opposite action**: `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) uses the non-default action. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`. On mobile, long-press the send button or use `Cmd/Ctrl+Return` on a hardware keyboard.
- **Send oldest queued message now**: `Ctrl+Enter` sends the first queued message immediately outside the terminal and other text inputs (including while typing in the composer on macOS, or when the composer is empty on Windows/Linux). `Cmd+Shift+Enter` (macOS) or `Ctrl+Shift+Enter` (Windows/Linux) works from anywhere outside the terminal, including while typing in the composer. Remap `thread.steerQueuedMessage` in **Settings → Keybindings**.

- **Edit most recently queued message**: `Option+Up` (macOS) or `Alt+Up` (Windows/Linux) at the start of the composer (`thread.editQueuedMessage`).

Slash commands (such as `/compact` or `/context`) wait for the current turn to finish rather than steering into it. [Goal](#goals) commands are the exception.

## What a thread remembers

A thread normally continues its conversation from turn to turn. Its pipeline in the [studio](./studio.md) can change that, with rules that run just before the agent starts. The whole conversation stays on screen either way.

Add a ready rule and change it as you like:

- **Every turn starts fresh, with a note** (also called Loop): the agent begins without the earlier messages and gets a note instead. A small model rewrites the note after each turn, and you can edit it on the **Memory** card.
- **Fresh with a note, only when the conversation is heavy**: the thread works as usual until its session reaches the size you set.
- **Every turn starts fresh** (also called Stateless): for requests that don't depend on each other.
- **A fixed instruction before every turn**: your text goes in front of each message.

Each rule can be limited to messages from you, a guest, another agent, or a scheduled task, to threads that were quiet for a while, or to times when no subagent is working. To use one rule for a whole project or for every thread, add it on the **Threads and hooks** canvas instead.

A turn stays in the same session while the agent still has work running in the background or a question open. The T3 Assistant comes with such a rule, which you can change or turn off. A thread that moves to another computer takes its memory along, but not its own rules.

## Magic Composer

Magic Composer can split a prompt into separate tasks and suggest a destination for each one. Turn on the wand beside **Send** to use it for the current draft, including when your default is off. Your manual project, environment, model, and effort choices stay in control. Steps that build on each other stay one task, because separate tasks all start at the same time.

In the [studio](./studio.md) you can add your own questions about each message, such as "Is this a bug?", and choose what each answer does: limit where the message can go, choose a project or a model, tell the next steps something, or ask you before it is sent. For each question you set how sure the answer has to be, and what happens when it is less sure. The split into tasks is a question like that too, so you can give it a rule of your own, move it, or remove it.

You can also draw the whole way of a message there, by connecting steps:

- Send short messages straight away without asking any model, or treat messages from one project differently.
- Let the cheap engine decide first, and ask a model only when the engine is not sure or does not answer.
- Let an answer lead to steps of its own, or set the project and the model yourself without asking anyone.
- Have a model write your message anew before it is sent, such as to correct what dictation got wrong. You see the new words during the countdown, and **Undo** leaves your own words in the composer.
- Choose what each step knows: open threads, memory, your instructions, projects, and models.

A step knows only what you connect to it. A message is also sent when the model was not sure where it belongs, unless a step on the way checks for that. When the way ends before a step that sends it, the message stays in the composer. A drawn way replaces the settings that say how messages are decided, and **Back to the usual way** in **Settings → Magic Composer** brings them back.

Configure routing rules in **Settings → Magic Composer**, change its steps on a canvas in the [studio](./studio.md), or ask an agent to change them. These general rules are yours, so they are the same on every environment; one that was offline catches up when an app of yours connects to it.

One project or one chat can work differently. Long-press the wand, or open its details, and choose **Rules for this chat** (or **Rules for this project** in a new chat), or tap the place written at the top of the Magic Composer canvas and pick another. A chat follows its project, and a project follows the general rules. Set a rule back to its inherited value to clear it, or clear all the custom rules together.

The same rules apply on your phone and computer. Project rules sync when each connected server has one matching project in the same folder of the same repository. Chat rules follow the chat. You can ask Magic Composer to consider where a message came from when that information is available.

You can combine the Decision Engine with a fast agent, and set confirmation, undo, hold, and dependency behavior. Use **Try it** to preview a prompt without sending. Opening Magic Composer details previews how the current draft would be routed while you type, before you press Send. Open a plan’s details to inspect the decision, and load recent routing history in Settings.

Long-press the wand, or open its details, to inspect the suggested destinations and models. Review uncertain plans before they run. **Cancel** leaves the prompt in the composer. During the countdown, **Undo** either sends the full prompt here or keeps the draft, depending on your rules. You can retry a task marked **Not sent**. For **Unknown**, check delivery status first to avoid sending it twice.

## Queue messages offline on mobile

Mobile keeps local copies of draft attachments so you can preview them and queue messages offline. Uploads resume on reconnect, and drafts/queued messages survive app restarts and T3 Connect sign-out (restored when signing back into the same account).

## Custom models and defaults

- **New thread model**: New threads use the project's default model, or the environment's if the project has none or its provider is turned off. Set either in **Settings → Threads** on web or desktop. With no default set, web and desktop reuse the current thread's model or your last pick, and mobile reuses the last model you picked for a new thread. If there is nothing to reuse, T3 Code chooses a model automatically.
- **Remembered options**: T3 Code remembers the options you last used with a model. Leaving reasoning level or service tier unset uses the provider's default.
- **Custom models**: Add unlisted models under **Models** on a provider's page in **Settings → Providers** (not supported for Antigravity, which uses its account catalog).
- **Rename a built-in model across all clients**: Add an entry in the server's `userdata/settings.json`:

```json
{
  "providerInstances": {
    "codex": {
      "driver": "codex",
      "config": { "customModels": [{ "slug": "gpt-5.5", "name": "Team GPT" }] }
    }
  }
}
```

## Quote an assistant response

- **Web and desktop**: Select text in an assistant message, an HTML preview in the chat or an expanded proposed plan and click **Cite** in the toolbar next to the selection. Click the pencil on the chip to add or edit a comment; click the chip to jump back to the source.
- **Mobile**: Long-press an assistant response or proposed plan, select text, and tap **Cite**. In an HTML preview in the chat, select text and tap the **Cite** button that appears. Tap a quote chip to edit its comment, remove it, or jump to the source.

Quoted text and comments count toward the message length limit and are preserved across copy/paste and [stashed prompts](#prompt-stash).

## Recall a sent prompt

On web and desktop, press `ArrowUp` in an empty composer to recall earlier prompts in the thread. Older prompts load as you reach them. Press `ArrowDown` to move forward. Recall restores prompt text along with thread and machine mentions. Editing a recalled prompt turns it into a normal draft.

## Suggested next prompt

After a turn completes, the empty composer shows a predicted next message (tab complete) for providers that support it. It is on by default. Turn it off in **Settings → Threads → Suggest next prompt** (web and desktop). Each environment keeps its own setting.

- Press `Tab` or `Right Arrow` to accept or `Escape` to dismiss. On mobile, type a space in the empty composer to accept.
- Each suggestion uses one cached request against your plan's usage. Predictions never run tools.
- Open threads may need a restart to pick up a change to the setting. Codex needs CLI version 0.165+ (update in **Settings → Providers**).

## Edit an earlier prompt

On web and desktop, select **Edit from here** under a sent message to rewind the conversation to before that message and return it to the composer:

- **Revert and keep changes**: Rewinds the conversation only.
- **Revert files too**: Restores workspace files to the checkpoint before that message (including your own edits). Only available for worktree threads when no other thread or active session shares that directory.

Rewinding removes later messages from the active thread and provider history (requires provider rewind support), but cannot undo external actions or separate provider memory.

## Prompt stash

On web and desktop, press `Cmd+S` (macOS) or `Ctrl+S` (Windows/Linux) to stash the current draft and its attachments (wait for uploads to finish first). Press the same shortcut in an empty composer to restore the stash (or open the stash menu if you have multiple).

- Holds up to 100 prompts in browser storage; stashes are never auto-deleted.
- Stashes with uploaded files must be restored in their original environment. Uploads expire after 24 hours; use **Attach again** or remove expired files before sending.

## Read replies aloud

Choose a speech provider in **Settings → Dictation → Advanced → Read aloud**, then use **Read aloud**
beside a completed assistant reply. Select it again to stop playback. Leaving the
thread stops it; on mobile, screens opened over the thread, such as a file preview, keep it
reading. Code blocks are skipped by default.

To hear answers without selecting anything, open **הקראה** in the [Studio](./studio.md) and choose to
read a finished answer by itself. Only the thread you have open is read. The same place can leave out
web addresses and the end of long lists.

The paragraph and the word being read are highlighted, and the thread scrolls along until
you scroll away. ElevenLabs reports when each word is spoken. For Grok TTS, OpenRouter and local
models, the highlighted word is an estimate unless you download **Word timing** (about 200 MB) in
**Settings → Dictation → Advanced → Read aloud**. With it, your environment lines the reply's words up with the
audio, and reading picked up at a word starts right on it rather than at its sentence. Words not
written in the Latin alphabet are still estimated.

While a reply is read, a small player above the composer pauses, stops, and changes the speed,
and brings you back to the word being read after you scroll away. Click or tap any word in the
reply to continue reading from it. You can also select text in a reply and choose **Read from
here**.

System voices run on your device. Grok TTS, OpenRouter, and ElevenLabs send the reply text
through your selected environment and use API billing. They share the API keys saved for dictation. Choose a model and
voice, then use the preview to try it. For OpenRouter, you can choose **Sign in with OpenRouter**
instead of pasting a key: OpenRouter creates a key for your environment after you approve it. If
your environment isn't reachable over HTTPS or on this computer, OpenRouter shows a code to paste
back into T3 Code instead.

**Local model** reads replies on your selected environment, so the text never leaves it.
Download a model once from the same settings page. After a T3 Code update, the first playback
may need an internet connection to update the speech engine. It reuses your downloaded models.
The list starts filtered to your language, so clear the filter to see every model.
Kokoro (about 220 MB) is the default, with natural English voices plus Spanish, French, Hindi,
Italian, and Portuguese. Qwen3-TTS 1.7B (about 2.8 GB) sounds the most natural and reads numbers
and units best in ten languages, but needs a GPU and about 7 GB of memory; Qwen3-TTS 0.6B (about
2 GB) is close behind and lighter. Tiny models such as Kale TTS, Piper, Kitten TTS Mini, and
Pocket TTS stay fast without a GPU, while the largest need a GPU and several gigabytes of memory.
Models with recorded voices imitate speakers from LibriTTS-R audiobook recordings. A few models
are licensed for non-commercial use only, and their descriptions say so. Like dictation models,
they reuse a copy already in the Hugging Face cache, and on web or desktop you can paste the path
of a copy elsewhere and choose **Use existing**. Local models use the GPU through Metal on Apple silicon Macs and Vulkan on Windows
and Linux, and run on macOS, Windows, and Linux with glibc 2.28 or newer.

On mobile, **Background playback** allows speech to continue while the app is in the background.

## Voice input

Dictate into the composer with the microphone button or `mod+shift+d` (web and desktop). Audio stays on-device or goes only to an environment/provider you explicitly choose in **Settings → Dictation** or in your dictation pipeline. See [Voice input](./voice-input.md) for setup, mobile dictation, and microphone priority.

## Queued messages

Queued messages appear at the end of the thread (web/desktop) or above the composer (mobile). From a queued message you can:

- **Send now**: Injects it immediately into a running turn (or moves a slash command to the front of the queue).
- **Edit**: Opens the message and its attachments in the composer without losing your existing draft.
- **Remove**: Cancels the queued message.

If you stop the agent, the server restarts, or you use **Edit from here** on a turn that hit a usage limit, queued messages pause in order. Click **Resume** in an empty composer (or send a new message) to continue. When the provider supports native continuation, **Resume** continues without sending a new prompt.

If a restart interrupts `/compact` and [**Continue threads after restarts**](./updating.md#continue-threads-after-restarts) is on, T3 Code retries the compaction. Once it succeeds, messages that were waiting for it send in order. Messages you had already paused stay paused.

## Commands and skills

Type `/` for commands or `$` for skills from the selected environment and provider.

Type `:skill-name` to use the same skill picker as a text expander on web, desktop, or mobile. Choosing a local skill inserts its instructions into your draft, without the YAML metadata. Edit or remove the text before sending; the skill file stays available for reuse. Unreadable or truncated files leave your draft unchanged. Remote-only skills still use `$` invocation.

- Skills also appear in the `/` menu unless you disable **Settings → Chat → Show skills in slash menu** (under Advanced).
- Provider commands must start the message. `/model` and `$` skills work on any line.
- `/fork` opens a new thread with the conversation through the last completed agent reply.
- `/compact` reduces context usage when supported by the provider.
- `/clear` starts a fresh provider session in the same thread (earlier messages and diffs stay visible above a **New session** divider).
- After adding or changing skills, plugins, or MCP servers, run **Restart agent session** from the command palette so your next message picks up the new config.
- Turn on **Settings → Appearance → Thread details → Context window** to view reported context usage. For automatic idle compaction on Claude, see [compact long conversations](./providers-claude.md#compact-long-conversations).

## Goals

With Codex, Claude, and OpenCode 2.2.5+, send `/goal <criteria>` (for example, `/goal all tests in packages/api pass`) so the agent keeps working across turns until the goal is met.

- `/goal` shows the current goal; `/goal clear` removes it.
- Codex and OpenCode support `/goal pause` and `/goal resume` (stopping pauses the goal).
- On Claude, stopping ends the current turn but keeps the goal active for your next message.
- Sending a new goal or `/goal resume` while working interrupts the current turn unless queued; `/goal clear` and `/goal pause` interrupt only when the agent is actively working on the goal.

## Context in your message

Attached context—files, terminal excerpts, diff/file review comments, preview annotations, pull requests, and threads—appears as inline chips at your cursor. Click a chip to inspect or open its source; copy/paste and [Prompt stash](#prompt-stash) preserve chips across drafts.

- **Pull requests (`#`)**: On web and desktop, type `#` to browse recent PRs in the current repository (linked PRs appear first), type digits to match by number, or type a word to search by text.
- **Threads (`@`)**: Type `@` and part of a thread title to reference a thread on the same server (or on a linked machine when Linked environments is enabled). You can also drag threads from the sidebar onto the composer, or paste a copied thread link. The prompt carries only a reference—the agent reads the thread on demand. Dropping a thread from an unlinked environment attaches a snapshot transcript file instead.
- **Projects (`@`)**: Type `@` and part of a project name to insert its folder path. Projects on the thread's machine appear with their full paths, even outside the current workspace. This references the project folder without changing the thread's workspace; the agent's file access permissions still apply.
- **Models (`@`)**: Type `@` and part of a model or provider name (e.g. `@opus` or `@opus:opencode`) to reference a model in your prompt (such as for delegation) without changing the thread's model.
- **Images vs. files**: Images keep a thumbnail shelf above the composer plus optional inline chips; files live only as inline chips (deleting the last chip removes the file).

## Attached files

Select any file chip in a draft or sent message to preview it (syntax-highlighted code/JSON, rendered/raw Markdown/HTML/CSV/TSV, audio playback, and ZIP folder browsing). Select **Load anyway** when a remote attachment exceeds the preview download limit.

When a preview asks for a file password, enter it and select **Unlock**. T3 Code uses the password on your device. Web and desktop can unlock supported PDF, ZIP, Office, and OpenDocument files. The mobile app can unlock ZIP attachments, and Android can unlock PDFs. Ebooks protected by DRM need a compatible reader.

## Images and videos in messages

Select an image or video attachment or link to preview it.

- **Web and desktop**: Right-click media to save it or copy its path/URL.
- **Desktop**: Right-click media or any file link and choose **Copy file** to paste the file itself into Finder, Explorer, or another app. A file on a remote environment is downloaded first. On Linux with Wayland, return to T3 Code if you switched away during the download; the copy finishes then.
- **Mobile**: Long-press a thumbnail and choose **Save or share**.

File links point to the file on the environment's machine, so moving or deleting the original breaks the preview—save a copy if you need to keep it.

## Files outside the workspace

Following an agent's file link to a file outside the workspace opens it read-only. External HTML files cannot load neighboring scripts, styles, or images.

## HTML and PDF files in the file viewer

On web and desktop, HTML and PDF files open rendered (HTML previews are sandboxed from your T3 Code session; line-specific HTML links open source view). On mobile, PDFs open in the native iOS viewer or an installed Android viewer.
