# Visual replies, thread pages, and MCP apps

Agents can render self-contained HTML visuals (charts, diagrams, tables, image collages, mockups) and interactive MCP Apps inline in a thread on web, desktop, and mobile.

## Visual replies (HTML renders)

Ask an agent for a visual (e.g. "show this as a chart" or "make a collage of these screenshots"). The rendered page appears above the agent's reply, adapts to your light/dark theme, and runs sandboxed away from your T3 Code session.

- **Find in thread** searches the text saved when a visual is published. It jumps to the matching visual and outlines it. You cannot search visuals published before this version or on a server without the headless browser.
- **Local images**: Embedded when published so they stay intact even if the original files move or are deleted. Only threads with Full access can reference a local image by path; other threads embed it as a `data:` URI.
- **Preview browser**: Before publishing, agents verify their visual with T3 Code's bundled headless Chromium (~120 MB one-time download, shared with [remote browser tabs](./remote-access.md#browser-host-setup)).
- **Network restrictions**: Previews can load public CDN assets but block private/local-network IPs. If Clash/Mihomo fake-IP DNS causes CDN loads to fail, inline the resource, add the host to `fake-ip-filter`, or switch proxy DNS to `redir-host`.

## Thread pages

Ask an agent for a page for the thread. It keeps that one page current with where the work stands, and you open it from the thread's header on web, desktop, and mobile. The number on its button is how many questions on the page still wait for your answer.

- **While it is open**: On a phone or in a narrow window the page takes the conversation's place, with the message box still below it. In a wide window it opens beside the conversation, and maximizing it gives it the conversation's place there too.
- **Answering on the page**: When the page asks something, pick or type your answer. It is saved at once, and the line under it says where it stands: saved, sent to the agent, in progress, or done. Items also take a reaction or a comment.
- **When it reaches the agent**: Your choices go together, as one message in the thread, when you leave the page or go from it to the message box below, three minutes after the last one, or when you press **Send now**. Until then you can change them.
- **Questions that hold up the work**: The chat asks these too, and the thread shows that it waits for you. Answer in either place; the page and the chat show the same answer.
- **Not saved**: The page says so when it could not save a choice, and keeps trying. If you only have view access, write your answer in the thread instead.
- **Links to files**: A link to a file on the thread's computer opens in T3 Code's file viewer, at the line it names.

## MCP apps

MCP servers supporting the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard render interactive UIs directly below their tool calls (supported on Codex and Claude Code 2.1.301+ on up-to-date T3 servers).

- **Safety**: T3 Code asks before an MCP app runs non-read-only server tools, posts messages to the thread, opens links (mobile), or saves files. Navigating away from its own page stops the app.
- **Session requirement**: Apps remain viewable after a turn ends, but interacting with them requires the thread's agent session to be running.
- **Full screen**: Expand an app full screen and press `Esc` (or the corner button) to return to the thread.
