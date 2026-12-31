# Private threads

Ask an agent in any thread to open a private one, for example "open a sandboxed thread that compares these two laptops, with the browser" or "do this in an incognito thread". Only the task goes along, not your conversation. The type cannot change later.

To see that a thread is private, open its details: **Thread actions** on the phone, the thread details card on web and desktop. A pristine thread also lists its integrations there, or 0.

|                                             | Regular        | Incognito                                       | Pristine                |
| ------------------------------------------- | -------------- | ----------------------------------------------- | ----------------------- |
| Past memories reach the agent               | Yes            | No                                              | No                      |
| T3 Code learns from the thread              | Yes            | No                                              | No                      |
| Your instructions, `CLAUDE.md`, `AGENTS.md` | Yes            | Yes                                             | No                      |
| Skills and MCP servers                      | Yes            | Yes, without the Honcho and Lobu memory servers | No, unless you add them |
| Folder                                      | The project's  | The project's                                   | A new, empty one        |
| Other agents can find or read it            | Yes            | No                                              | No                      |
| When you close it yourself                  | It is kept     | It is deleted, after you confirm                | It is kept              |
| Works with                                  | Every provider | Claude and Codex                                | Claude                  |

Subagents, forks and threads that a private thread starts are private in the same way.

## Tools in a pristine thread

A pristine thread starts without T3 Code's tools. Ask for the browser, devices or MCP servers when you ask for the thread. The browser is the one in T3 Code, with the sites you are signed in to there.

It starts in Supervised mode, so it asks before it runs commands or changes files, unless you ask for another mode.

## What private does not mean

- **Pristine is a clean context, not a sandbox.** With your permission, its commands can reach the same files and programs as any other thread.
- **Claude still gets your account's email address.** Claude Code adds it to every conversation, and T3 Code cannot turn that off.
- **The provider still receives the conversation** and keeps it under its own terms.

Deleting a private thread also deletes the copy that Claude or Codex keeps on that machine. Files that the thread changed stay as they are.

An incognito thread that settles by itself, or that you settle or archive together with others, stays until you delete it.
