# Grok Build

Run Grok Build locally in T3 Code through the bundled Cursor SDK.

## Prerequisites and sign-in

- **Node.js 22.13+** on the environment's machine.
- A **paid Grok Build plan** via browser sign-in or an API key.
- Open **Settings → Providers → Grok Build** and choose **Sign in** (works on remote environments and configured mobile instances too), or **Use API key**.

Each Grok Build instance keeps its own login separate from the desktop app and CLI. An API key replaces browser sign-in until you remove it. **Switch account** or **Sign out** stops running threads for that instance while keeping history (to revoke a key early, delete it in your account dashboard).

## Upgrading

Existing Cursor SDK threads, provider settings, and sign-in carry over. If you configure T3 Code with provider IDs, Grok Build still uses `cursor`. The SDK still uses `CURSOR_API_KEY` and the CLI still accepts `agent` commands.

Threads from the retired Grok Build ACP integration remain readable in T3 Code. To continue work, choose Grok Build or another provider. T3 Code can carry conversation context forward, while the new provider starts its own session. Set up Grok Build sign-in if you previously used the Grok CLI or `XAI_API_KEY` with the ACP integration.

## Capabilities and limits

- Supports streaming text, reasoning, tool activity, plans, image attachments, mid-turn text steering (steers with attachments or mode changes restart the run), and **Edit from here** / checkpoint rewind (rewinding to the first message starts a fresh session).
- **Subagents**: `task` subagents appear as read-only child threads; message the parent thread to interact.
- **Forking**: Uses a [portable handoff](./portable-handoffs.md) into a fresh Grok Build session.
- **Permissions**: **Full access** disables the SDK's sandbox; restricted modes enable it. On Windows, the Cursor SDK has no filesystem sandbox, so **Auto** and **Supervised** run without filesystem isolation when the SDK's Auto-review is enabled, while **Auto-accept edits** cannot start on Windows.

## Run on Grok Cloud

In the model menu, choose **Grok Cloud** to have a machine in the cloud do the work instead of your computer. The model stays the same, and the model button shows **Grok Cloud** while it is on. It uses the same Grok Build sign-in and plan. Choose **Regular** to go back.

It also needs xAI's unified `grok` program, 2.0.1 or newer, on the environment's machine. You do not have to sign in to it. To install it, run:

```bash
curl -fsSL https://x.ai/cli/unified/install.sh | bash   # macOS and Linux
irm https://x.ai/cli/unified/install.ps1 | iex          # Windows PowerShell
```

- **Models**: Auto, Grok, and Composer. In the cloud, models from other vendors need credit you buy separately, so T3 Code leaves them out. The cloud chooses the reasoning level itself.
- **What it can work on**: a public GitHub repository, from a commit that is already pushed. T3 Code sends your message, the repository's address, and the commit. It sends no files, and refuses private repositories, unpushed commits, attachments, and folders without Git.
- **What comes back**: when files changed, T3 Code saves them as a new local branch named `grok-cloud/…` and says so in the reply. Nothing is merged. You can also follow the agent on cursor.com/agents.
- **Stop** also ends the work in the cloud. If the cloud does not confirm that, T3 Code says so in the thread.
- **Choosing Grok Cloud in a started thread** sends only your new message. Earlier messages stay on your computer. The cloud keeps the model it started with.

The machine cannot use your computer's files, tools, or MCP servers. To hide the choice, open **Settings → Providers → Grok Build**, then **Grok Cloud**, and turn it off.

## Sandbox blocked on Ubuntu

Ubuntu 23.10 and later use AppArmor to block the sandbox that restricted modes need, so turns fail with "Grok Build could not start its command sandbox on this host". Allow it once on the machine that runs T3 Code:

1. Save this as `/etc/apparmor.d/t3-cursor-sandbox`:

   ```text
   abi <abi/4.0>,
   include <tunables/global>

   profile t3-cursor-sandbox /**/node_modules/@cursor/sdk-linux-*/bin/cursorsandbox flags=(unconfined) {
     userns,
   }
   ```

2. Load it: `sudo apparmor_parser -r /etc/apparmor.d/t3-cursor-sandbox`
3. Restart T3 Code. Until then, turns keep failing.

The profile keeps working after T3 Code updates and leaves Ubuntu's restriction on for other programs. It matches by path, so any program saved at a matching path is allowed too. To avoid the setup, use **Full access**, which runs without the sandbox.

## MCP servers and plugins

The SDK loads MCP servers and plugins from `~/.cursor/mcp.json`, `~/.cursor/plugins`, and (in **Full access** only) the project's `.cursor/mcp.json`.

Grok Build sign-in in T3 Code does not need a CLI. Only an OAuth MCP server needs one extra step: install the [Cursor Agent CLI](https://cursor.com/install), add the server to an `mcp.json` above, then log in from the project root before starting a session. `<server>` is the server's name in `mcp.json`:

```bash
agent mcp login <server>
```

The Grok CLI also installs a command named `agent`, which has no `mcp login`. If both are installed, run `which -a agent` and call the Cursor Agent CLI by its full path (the installer puts it in `~/.local/bin`), for example `~/.local/bin/agent mcp login <server>`.

After adding or changing skills, plugins, or MCP logins, run **Restart agent session** from the command palette.
