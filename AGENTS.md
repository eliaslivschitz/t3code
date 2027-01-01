# T3 Code

T3 Code is a minimal GUI for coding agents. A Node WebSocket server wraps provider CLIs and agents (Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot) and serves web, desktop, and mobile clients.

You can think of T3 Code as an open source "bring-your-own-subscription" alternative to apps like Claude Desktop, Codex App, Cursor Glass and Conductor.

## What makes T3 Code special?

We have over 500,000 users who love T3 Code. It's important we maintain the things they love as we continue to iterate on the product. Here's a brief list of the things we can never compromise on.

### 1. Open at the core

T3 Code is truly open. We share our roadmap, we share how we think about things, and of course we share all our code. A large number of our users run forks (our MIT license covers source code only, not T3 Code's trademarks or branding; see [TRADEMARK.md](TRADEMARK.md)). We work in the open, and should strive to stay that way.

### 2. Performance without compromise

Lots of apps have gotten bogged down with bad tech decisions and "slop". We have not, and we're proud of the performance of T3 Code. We regularly audit for performance regressions, often caused by sending too much data over websockets, css animations causing gpu spikes, lists being hard to render, and more. Make sure all changes are considerate of performance impact.

### 3. Remote ready

The architecture of T3 Code's websocket layer (`t3`) enables a lot of awesome remote features. These have become core to the product. Whether users are connecting directly over their local network, using Tailscale, or leaning in fully with T3 Connect (our tunnel solution, also in this repo), we need to make sure new features are properly supported.

### 4. Multi-surface

T3 Code has 3 key app surfaces: **web**, **desktop**, and **mobile**.

**Web** is kind of two surfaces, as we have the public facing "app.t3.codes" as well as locally hosting the web app through the `t3` command. Both need to be supported by all new features where reasonable.

**Desktop** is the main surface most users install first. It's a full Electron app that bundles the server runner as well. The desktop app can also be used as the host server, allowing remote connections from app.t3.codes or the mobile app.

**Mobile** is a React Native app for both iOS and Android, available on the App Store and Google Play. The mobile app allows for connecting to any T3 Code server to control work remotely.

## A note from Theo

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.

Of note: Most T3 Code contributions will come from T3 Code itself, often controlled remotely. This means you should be careful about accessing data, killing dev servers, and other things that may damage the T3 Code instance that the contributor is using.

## Terminology

- **you** = the agent reading this file. **we / us / maintainers** = Theo, Julius, and the people building T3 Code. **user** = person driving coding agents in T3 Code. **agent** = coding agent running inside T3 Code.
- Domain terms (environment, project, thread, turn, provider, checkpoint, etc.): [00_glossary.md](docs/internals/00_glossary.md).

## The four ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by matching a name, path, or worktree string. Your own agent process has this worktree's path in its argv, and this machine runs several other dev servers at once. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.t3/userdata` is the developer's real T3 Code database, in use while you work. Reading or copying from it is fine. Never start a server against it, never open it read-write, never clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks every remote browser.
4. **Unbounded loop scripts.** Cap ad hoc scripts that build, bundle, or replay data in a loop. Filling RAM gets other agents' sessions killed too. On Linux, wrap the command: `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>` (`--scope` keeps it in your shell rather than detaching; `-k 10` kills it if it ignores SIGTERM). Where unavailable, cap item count and run time. After an unexpected kill (exit 137), make the job smaller before you run it again.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling any feature or fix done, walk this list and fill in the PR's **Surfaces** section (the `Surface Parity` review check reads it):

- **Entry points.** Chat view, Settings, command palette, and keybindings. Fixing one is not fixing the feature.
- **Clients.** Web, desktop (Electron shell/IPC), `apps/mobile` (React Native, shipping today) and `apps/mobile-nitro` (Nitro UI, the future mobile client). Every feature or user-visible change ships on all of them in the same PR; a follow-up, "deferred" or "separate PR" is never a reason to skip one, only the reasons in [18_client-parity.md](docs/internals/18_client-parity.md) are (platform-bound work, or a client that lacks the changed feature, never for a new feature). Core-command keyboard shortcuts belong on both mobile clients (iPad hardware keyboards).
- **Shared logic.** Non-rendering logic goes in `packages/client-runtime`, never a new copy in an app, even if only one client uses it today. Before fixing such logic in one app, search the other apps and `client-runtime` for a copy and fix every copy, or replace them with the shared version.
- **Providers.** Every provider adapter needs a decision, even if the decision is "not supported here".
- **Agents.** Capabilities a user triggers are service methods reachable by MCP tools and scheduled tasks, not inline handler code. A new field on a user command reaches the matching MCP tool's input too.
- **Contracts.** Wire changes go in `packages/contracts` so server, web, mobile, and desktop follow.
- **Reverse states.** Every way in needs a way out and a way to see it (snooze/unsnooze, close/reopen). A one-way door is a bug.
- **Connection modes.** Local, remote/relay, and tunnel; multi-device and multi-environment.
- **Languages.** English is the only UI language of the four clients: wrap their copy for GT (`vp run i18n:check`) and translate nothing. The marketing site keeps its locales in `apps/marketing/src/i18n`. See [14_i18n.md](docs/internals/14_i18n.md).
- **Docs.** Check whether the change makes existing guidance inaccurate. Follow [Documentation](#documentation).

## Dev servers and test data

See [00_development.md](docs/operations/00_development.md) for setup, ports, seeding (`vp run migrate-dev-db`), and [reusable dev auth](docs/operations/00_development.md#reusable-dev-credential). Agent-specific rules:

- **Worktree setup:** Wait while `.t3/setup-running` names a live PID; do not run `vp i` concurrently. If no `.t3/setup-*` marker exists, run `vp i` yourself.
- **Process lifecycle:** Start dev servers, Metro, and builds from your own shell so they exit with your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked. Stop background tasks with your harness's own stop (`vp` does not forward SIGTERM to child Vite/server processes).
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user. Never wire `tailscale serve` by hand, open the URL yourself, or consume the user's one-time pairing link. Mint another with `node apps/server/src/bin.ts pair` if needed.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`, not `state.sqlite`. Bring `secrets` / `settings.json` only if the flow under test needs them.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.

## Verifying

- Before you push, run `vp run check:changed`. **Do not run repo-wide checks** (`vp run -r test`) unless asked—CI owns the full suite.
- Iterate with `vp test run <files>` (add `-t "<name>"` for large files) and `vp run check <paths>` (format, lint, type errors and the Effect rules in one pass; without paths it checks the whole workspace, which takes about a minute and 12 GB of RAM). Plain `vp lint` and `vp check` fail with an unknown `effecttsgo` plugin: only this script loads the Effect build of Oxlint. Run `node -e` snippets from the owning package (`effect` does not resolve from repo root).
- Proof of a fix is not automatically a permanent test: commit a new test only when it clears the keep bar in [15_testing.md](docs/internals/15_testing.md) (zero new tests is valid, and almost never add a new standalone test file for a single bug fix). Follow [15_testing.md](docs/internals/15_testing.md) for draining async work (no sleeps/polling), web browser tests (`await using screen = await render(...)`), and real-app [Scenarios](docs/internals/15_testing.md#scenarios) (`vp run scenarios:prove`).
- Give user-visible frontend changes one integrated pass in a real client: `test-t3-app` for web, `test-t3-mobile` for mobile (primary agent only; subagents do not launch dev servers). Inspect the rendered result and walk the flow as a user using the feature—checking layout, visual hierarchy, and ergonomics—and fix anything rough until you are satisfied before handing back. Use the free `Replay (dev)` provider unless the change depends on a real provider (then pick its cheapest model, e.g. Haiku or Luna). On mobile, run `vp run mobile:install <ios|android> [device-id]` before Metro rather than rebuilding from scratch.

## Evals

`evals/` checks how real models behave with T3 Code's model-facing text: agent instructions, MCP tool descriptions and schemas, and generated titles. Before changing that text, read [evals/README.md](evals/README.md) and run the evals it names. When fixing a model behavior bug, add a case that fails before the fix.

## Pull requests

- Never make a PR unless the developer explicitly asks you to do so.
- `origin` is not always GitHub. Check `git remote get-url origin` before your first forge command and use that forge's CLI and skill. See [Forge mirror](docs/operations/00_development.md#forge-mirror-optional).
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. In Verification, list your proof (including ephemeral repro output or captures); `Tests kept: none` is normal when a fix does not clear the keep bar. End with the model and harness that did the work.
- UI changes need before/after images; motion or timing needs a short video. Upload PR evidence to GitHub—never commit PR-only screenshots or assets.
- One request is one PR. Split only when asked. Outside contributions follow [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).
- When babysitting: call `watch_pull_request` and end your turn. Do not poll or sleep. Verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new; stop when bots are green on the latest commit.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields, methods, constants, timeouts, or migration numbers, narrate control flow, maintain file catalogs, or append PR summaries. Anything that can drift will drift; types, tests, and code already record the implementation. The glossary defines shared vocabulary; it is not a feature index.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- `docs/user/` helps users accomplish tasks in the shipped product's voice, without implementation details or contributor tooling. Focus on what a feature does, how to start, and anything unintuitive—not descriptions of buttons, layouts, or UI tweaks.
- `docs/operations/` holds maintainer setup, release, and debugging runbooks. Keep end-user server instructions in `docs/user/`.

## Plans and work artifacts

- Do not commit implementation plans, research notes, or agent scratch files (keep temporary material outside the worktree).
- Track active maintainer work in its GitHub issue or project item; external proposals belong in Ideas discussions. A merged PR is the implementation record.

## Where code lives

- `apps/server` - WebSocket, event-sourced orchestration (`Orchestrator` → `EventSink` → `EffectWorker`), providers, checkpointing. Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it; `apps/mobile` is React Native; `apps/mobile-nitro` is the Nitro UI mobile client that will supersede it; `apps/marketing` is the site.
- `packages/contracts` - Effect/Schema wire contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client connection and domain state shared by web and mobile.
- `.repos/` - vendored read-only references. Never edit or import from them (`vpr sync:repos` updates them; if sparse-checked-out, read via `git show origin/main:.repos/<path>`).

### Internal docs by area

Read the matching doc before changing code in that area; code review enforces them.

| Area                                       | Read first                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [00_glossary.md](docs/internals/00_glossary.md), [01_architecture.md](docs/internals/01_architecture.md)                                                                                          |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                                                                                                                                     |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                                                                                                                       |
| T3 Connect & relay                         | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                                                               |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Telemetry & analytics                      | [08_product-analytics.md](docs/internals/08_product-analytics.md)                                                                                                                                 |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |
| Client parity across web and mobile        | [18_client-parity.md](docs/internals/18_client-parity.md)                                                                                                                                         |

## Taste

- When a configuration error tells someone where to fix it, make the message itself an accessible action that opens that exact setting or canvas in the right environment. Preserve the draft and selection. Use the same destination as the regular controls, and keep plain error text when no destination is available.

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative). Keep raw RPC clients inside `rpc/`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin transport handlers; see [02_effect-services.md](docs/internals/02_effect-services.md).
- `apps/web/src/components/ui` exports own their look (`shadcn/no-restyle` enforces this); see [10_web-ui.md](docs/internals/10_web-ui.md).
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one only for a constraint, external quirk, or invariant the code can't show (1–4 lines max; `t3code/no-low-value-comments` enforces this).
- React effects are only for synchronizing with external systems. Derive in render and act in handlers; any remaining effect states its reason via `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- No continuously repainting animations; they peg the GPU on high-refresh displays.
- Security matters, but do not over-index on dev-mode or maintainer-only features. Read [SECURITY.md](SECURITY.md) before auditing or triaging reports.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.

## Fork notes

- Elias must approve each new or changed GitHub Actions workflow before upload, and each run or rerun separately. Never approve for him. Only allow reviewed workflow files through the pre-push hook. Require manual dispatch from main and the protected owner-approval environment on every job. Ordinary code pushes continue as usual.

- Agents never set `T3CODE_DEV_SHARED_HOME`: it runs dev on `~/.t3/userdata`, the live install.
- New user-facing features ship on Web/Desktop and Mobile in the same change by default. Native Kotlin/Swift code is in scope, not a reason to defer mobile. Prefer shared bundled DOM WebViews (`project-dashboard-dom`, `openwa-personal.html`) for content-heavy read or embedded views, and native views for composer, voice, camera, and gestures.
- The Android split's divider goes wherever the owner drags it. Never narrow its range for what a pane shows, such as a chosen project: make that content adapt to a narrow pane. This is the owner's rule, after the limit came back on 2026-12-30.
- No feature gets its own way to deliver an update. `vp run update-route <word or folder>` prints how a feature reaches each device, and [update-route.md](docs/operations/update-route.md) has the rules and the exceptions.
- Mobile work in this fork is `apps/mobile` (T3Code+ and T3 Lite) only: this is the owner's rule, and it replaces what [Hit every surface](#hit-every-surface) and [18_client-parity.md](docs/internals/18_client-parity.md) say about `apps/mobile-nitro`. Never edit, fix or type-fix `apps/mobile-nitro`, and leave it out of plans, reviews and background work, unless the owner asks for `mobile-nitro` by name.
- Skipping mobile on a change needs a `// desktop-only: <reason>` annotation (10+ chars). `vp run check:changed` enforces it on the diff only, so pre-existing upstream differences are not flagged.
- Installing a server does not update the owner's Windows desktop app, which has no update feed. When a release changes `packages/contracts`, `apps/web` or `apps/desktop`, build and install the desktop in the same release (`vp run dist:desktop:win`, with `T3CODE_DESKTOP_UNTRUSTED_BUNDLE=true` on native Windows), then open it and check that local threads load.
- A feature that calls a hosted service reads the owner's key from Settings → API keys (`savedApiKey` in `packages/contracts/src/apiKeys.ts`); never add another key field or environment variable for it. Those keys are for T3 Code itself: a client project always brings its own.
- On Windows, find files with `git ls-files -co --exclude-standard -- '*<name>*'` and text with `git grep -n --untracked '<text>'`, never with `Get-ChildItem -Recurse` over this checkout or a folder above it: it walks every `node_modules`, and when the `-Path` does not exist, Windows PowerShell 5.1 searches the whole parent folder for that name instead of failing (two such searches ran 8 and 12 hours). Outside git, use `Get-ChildItem -LiteralPath <folder> -Depth <n>`, which fails at once when the folder is missing, with `-Filter` and not `-Include`.
- Heavy jobs take turns on the owner's PC: Android builds, `check:changed`, a `check` of a whole app, and Blender. A command that says it waits starts by itself. Leave it running in the background, and do not start it another way. Run your own `gradlew` or Blender as `node scripts/heavy-queue.ts android|blender -- <command>`.
- T3 work may also run on the owner's VPS, because the PC runs out of memory before cores. Client projects come first there, without a limit, because the VPS also serves the live sites and the mail server: this is the owner's rule since 2026-12-29. T3 work takes four cores together at most, so start every heavy command there (install, build, check, tests) as `t3work <command>`, which holds all T3 jobs inside that one limit. Before you send work, look: `t3_thread_list` with the VPS's `environmentId` (`t3_environment_links`), `allProjects`, `includeSubagents` and the `statuses` `running`, `starting`, `preparing` and `queued` must show no thread of another project than its T3 Code project (T3 Code threads do not count, and several may run), and its load (`t3_environment_read`, `machine`) must show `cpuUsedPercent` at 50 or under and `memoryAvailableGb` at 16 or more. When client work starts while T3 work runs there, the T3 task finishes what it is doing, and the next one runs on the PC. Send work that needs no device as a child: `delegate_task` with that `target.environmentId` and the `target.projectId` of its T3 Code project (`t3_project_list` for that environment). Reviews, research, and server, script or docs work fit; Android builds, the Windows desktop app, phone checks and GPU work stay on the PC. Its checkout `/srv/apps/t3code` stays on `main`: never switch its branch. A phone or a small home machine takes read-only work only, because one check needs 3 to 9 GB.
- Read [personal-android.md](docs/operations/personal-android.md) before any personal T3Code+ or T3 Lite Android release work. The main watcher ships local `main`. Do not message [its intake thread](t3-thread://v2/db0adc8a-8db5-4f33-a9f2-4d5a8a6845e6/mcp:launch:ce0609857a22ed79f3ba196fdbaa9068879802d8da941cacb59cca69d89738ba) or the build thread when a release succeeds.
- Before anything that changes what is on the screen of the owner's phone (the Galaxy Z Fold 8): open an app, tap, type, change a setting, get the owner's Allow on the popup that T3Code+ draws over every app. `android_act` shows that popup by itself when it opens an app, taps or types, and may skip it for the rest (such as volume, brightness or a web app), so ask first there; `adb` and `agent-device` never show it, so do not drive that phone with them. On a refusal or no answer, stop and ask in chat. Reading without touching the screen needs no approval. This is the owner's rule since 2026-12-13.
- The Galaxy Tab A9 (`SM_X115` in `adb devices -l`) is the kids' tablet, not a test device, even though a `.dev` app is installed on it: this is the owner's rule since 2026-12-23. Never install, open or drive anything on it. When no other device fits a check, say that the check did not run.
- A thread lands its own finished work without being asked: this is the owner's standing request. When the checks in [Verifying](#verifying) pass, commit to `main` and push in the same turn, because the watcher ships only local `main` and "ready in code" reaches no device. A `check:changed` step that also fails on a clean `main` does not hold your landing: compare its full output with a run on clean `main`, land when your change adds no finding, and name the step in your last message. Other threads edit this checkout at the same time: stage your own files by path (never `git add -A` or `git commit -a`) and leave every other open file alone. From a worktree, rebase on `main`, `git merge --ff-only` it in the main checkout, push, then remove the branch and the worktree. `main` also moves on the owner's other machines, because threads on the VPS land there: run `git fetch origin main` and `git merge --ff-only origin/main` before you commit, and when a push is refused, fetch, merge `origin/main` and push again. Never force-push `main`. The watcher runs on the PC, so work that landed on another machine ships only after the PC's `main` fast-forwards: say in your last message where it landed. Keep one feature in one commit so one revert takes it out. Work that is unverified, or that the owner asked to hold, stays out, and your last message says what landed and what did not. Server swaps, restarts, and deleting backups or data still need the owner's yes.
