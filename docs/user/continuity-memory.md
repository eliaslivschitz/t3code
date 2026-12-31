# Continuity memory

Continuity memory carries your preferences, decisions, and notes across threads, projects, and providers. It is off by default. Turn it on or off in **Settings → Memory → Automatic continuity memory** on web, desktop, or mobile. Administrators can lock it with [managed policy](./managed-policy.md).

## What it does

While it is on, T3 Code reads the messages you type in your own threads and keeps lasting preferences, decisions, and notes in the server's local database. At the start of each turn it adds the relevant ones to the agent's context. Agents can also save, forget, and check memories with the `memory_remember`, `memory_forget`, and `memory_status` tools.

Memory skips [private threads](./private-threads.md), guest-shared threads and subagent threads. It learns only from messages you type on web, desktop, or mobile, not from scheduled tasks, other threads or agents, slash commands, or messages over 8 KB.

## Choosing what it does

The memory canvas of the [studio](./studio.md) sets which kinds of facts are kept, what is never kept, whether agents may save and forget, whether memory comes back in every message or only the first of a thread, how many facts come back, and how long a message waits for them.

What you ask never to keep is given to the extraction model in your words, so treat it as a request and not as a guarantee. It does not reach agents that save with their own tools.

## What leaves your machine

- **Extraction:** Each message it learns from, plus your current memories, goes to the extraction model. Pick it under **Settings → Memory → Extraction model**; it defaults to your [text generation](./text-generation.md) model.
- **Recall:** Recalled memories become part of the agent's prompt, so they go to that thread's provider.
- **Honcho and Lobu:** If you add a `honcho` or `lobu` [MCP server](./tools.md), each saved memory is copied to that service, and each turn sends the first few hundred characters of your message (or the thread title) to it as a search query. Without those servers, memory stays local apart from the two items above.

## Forgetting

Forgetting a memory removes it from recall immediately. If T3 Code has not copied it to Honcho or Lobu yet, it never sends it there. If it was already copied to Lobu, T3 Code saves an empty record that replaces it. Honcho keeps everything it receives: T3 Code cannot delete it there, so remove the `t3-continuity` session in Honcho yourself if you need it gone.

## Turning it off

Switch off **Automatic continuity memory** to stop extraction and recall. To stop sending anything to Honcho or Lobu, also remove or turn off those servers in **Settings → MCP servers**.
