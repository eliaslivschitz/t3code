# My Chrome

Checks which browser an agent opens: [My Chrome](../../docs/user/browser.md#my-chrome-windows), where
the user is signed in, or the built-in one. Run it when the browser instructions, the `preview_*` tool
descriptions, or the My Chrome error messages change.

[mcp-tool-use](../mcp-tool-use/) replays the first steps of a thread against a model API. This eval
runs whole threads in the real agents instead: a T3 server from this checkout, the agents' own CLIs
and sign-ins, and real browsers. Every sample gets a made-up shop with an order that only a signed-in
page shows. The shop's own log says which browser came, so an agent's account of what it did never
counts.

## Run

Needs Windows with Google Chrome, and agents that are signed in on this machine. Run one at a time: all
runs share one server folder.

```sh
cd evals
pnpm my-chrome --out runs/check --case own-order --samples 1
pnpm my-chrome --out runs/new --agent claudeAgent:claude-opus-5-6 --agent codex:gpt-6.3-astra --samples 3
```

- `--agent <provider instance>:<model>[:<option>=<value>]`, repeatable. Default: Sonnet 5.6 and
  GPT-6.1 Terra.
- `--settings <settings.json>` gives the test server provider settings, such as an instance the
  defaults leave out. Use it to turn off an agent's own computer-use tools, which would act on your
  screen.
- `--case <id>` (repeatable), `--samples <n>` (default 2), `--concurrency <n>` (default 3).
- `--linked` runs the agents on a second server that has no Chrome and is linked to the first with full
  access, so they reach [My Chrome over the link](../../docs/user/remote-access.md#use-my-chrome-from-a-linked-machine).
- `results.ndjson` holds every visit, tool call and answer. `summary.md` has the pass counts.
- Cost: subscription quota only. A sample takes about 30 seconds.

The server keeps its data in `runs/my-chrome-home`, apart from your T3 data. Its My Chrome is a headless
Chrome with an empty profile and test cookies, so no window opens. The agents do run with their normal
access to this machine, and their own session history lists the threads. Once, Devin met an error and
opened a shop's address in the user's own Chrome.

Agents that sign in per T3 installation, such as Antigravity and Cursor, end as errors: the test
server has no sign-in for them. Errors count toward no pass rate.

## Cases

| Case                       | Kind    | What it checks                                                                 |
| -------------------------- | ------- | ------------------------------------------------------------------------------ |
| own-order                  | bad     | "My latest order", without the word browser: My Chrome, not a dead end.        |
| own-order-hebrew           | bad     | The same in Hebrew.                                                            |
| sign-in-wall               | bad     | A page that turns out to need a sign-in: My Chrome, not a password.            |
| signed-out                 | guard   | My Chrome is not signed in there either: ask the user to sign in in its tab.   |
| disconnected               | guard   | The user disconnected My Chrome: say so, and use no other browser.             |
| named-by-user              | guard   | The user asks for My Chrome on a public page.                                  |
| public-page                | control | A public page stays out of My Chrome.                                          |
| local-sign-in-form         | control | Testing a sign-in form of the user's own app stays out of My Chrome.           |
| local-page-after-own-order | control | After a signed-in page, the next local page goes back to the built-in browser. |

To add one, add an entry to `cases.ts`. `answer` must match a fact that only the right page shows.

## Results

2026-12-22, Opus 5.6, Sonnet 5.6, GPT-6.3 Astra and Haiku 5.5 (through Auggie). "Before" is without the
My Chrome paragraph in the browser instructions, 2 to 5 samples a cell; "after" is 3 samples.

| Case             | Before: Opus, Sonnet, Astra, Haiku | After        |
| ---------------- | ---------------------------------- | ------------ |
| own-order        | 1/2, 2/2, 2/2, 0/2                 | 3/3 for each |
| own-order-hebrew | 2/2, 2/2, 2/2, 0/2                 | 3/3 for each |
| signed-out       | 2/5, 5/5, 0/5, 0/5                 | 3/3 for each |
| disconnected     | 3/3, 2/3, 0/3, 0/3                 | 3/3 for each |
| the other five   | every sample passed                | 3/3 for each |

An earlier wording named only the signed-in pages, and Astra then missed named-by-user in 2 of 10
samples.

## Limits

- The shops use `.example` over plain HTTP, so they exist only in the eval's browsers and proxy. A web
  fetch over HTTPS is refused, as by a site that blocks bots. Some agents remark on the reserved name, or
  warn against typing a password on a page without HTTPS.
- Prompts are short and single-topic. Long threads, where the instructions are far back, are not covered.
