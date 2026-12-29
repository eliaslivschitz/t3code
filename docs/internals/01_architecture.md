# Architecture

T3 Code keeps execution in the environment that owns the workspace. Web, desktop, and mobile
clients control it over authenticated RPC. A remote client must never substitute its own filesystem,
provider credentials, or machine state for the environment's. The desktop app bundles a server,
but its renderer follows the same boundary.

## Ownership boundaries

- **Server (`apps/server`).** Owns provider processes, terminals, Git, checkpoints, durable state,
  and project files.
- **Client runtime (`packages/client-runtime`).** Owns shared connection management and domain
  state across web, desktop, and mobile so reconnect and multi-environment behavior do not diverge.
  Clients supply platform services and UI. See [connection runtime](./09_connection-runtime.md) and
  [remote environments](./05_remote.md).
- **Contracts (`packages/contracts`).** The typed wire boundary between independently versioned
  clients and servers. Subscriptions send only the state a client needs. Authentication of a socket
  does not authorize every method on it; see [environment auth](./04_environment-auth.md).
- **Providers (`packages/provider-*`).** Provider-specific protocols and quirks stay behind an
  adapter. Orchestration and clients read capabilities, never provider names. See
  [providers](./03_providers.md).

## Settings ownership

Client preferences live in the current client; environment defaults and project overrides live on
their owning server. An unavailable settings target must never fall back to another environment.
**All environments** is an explicit bulk edit of currently connected servers, not a durable global
default or sync promise.

Magic Composer's rules belong to the user instead, so its page and panels edit one set of rules with
no environment to choose. Agents route with the rules while no app is open, so every server keeps a
copy. The user's servers need not be linked to each other, so the apps carry each change to the
servers that lack it, also to one that was off when the user made it. The server times every rule on
its own, and the newest change of each rule wins, so a stale copy can neither undo a change nor take
other rules with it. Everyone who may change a server's settings shares that server's copy, and a
rule edited by hand in `settings.json` keeps its old time, so the edit stays on that server.
The rules of one project or one thread are the exception: they stay on the server that owns it, and
each holds only what differs from the layer below, so a later change of a wider rule still reaches it.

A list, such as the models to choose from, is one rule. Two changes of a rule meet only when they
were made on servers that were apart, which is rare for one person, and then the later one wins
whole by those servers' clocks. Merging lists instead would mean remembering every deleted item. A
clock that runs ahead cannot keep winning, because a server times an edit after the change it
replaces. Each server has ids of its own for the same project, so the rules name a project by its
repository.

The other settings that are the user's choice rather than a fact about a computer travel the same
way, each with a time of its own; `packages/shared/src/userSettings.ts` says which they are. Three
things never travel with them. The definition of an MCP server stays, because it can hold keys and an
address that is only right on that computer. A model waits until the other computer has it. Deleting
a project, or adding and removing a server, is not timed: it says nothing about what the user wants
on a computer that still has them.

## Durable intent and side effects

Orchestration state is decided as events, and persisted projections are the source of truth once
applied. The [orchestrator](../../apps/server/src/orchestration-v2/Orchestrator.ts) serializes
commands and decides events from current state.
[EventSink](../../apps/server/src/orchestration-v2/EventSink.ts) commits events, persisted
projections, command receipts, and outbox effects in one database transaction, then notifies
subscribers.

The [effect worker](../../apps/server/src/orchestration-v2/EffectWorker.ts) runs side effects after
commit and feeds results back as commands. A command acknowledgement therefore means intent
committed, not that provider, checkpoint, or follow-up work finished. Never put external I/O in the
database transaction. Keep it out of command decisions too, except for short local file system reads
that decide whether to accept the command: moving a thread checks that the destination folder
exists, and a rewind that restores files resolves real paths to check that no other thread shares
the worktree. Effects tied to a lost provider process are retired on recovery rather than replayed.
Effects run in separate worker lanes by kind so a hung provider call cannot hold up a Stop or
cleanup, but one thread's effects still run in order across lanes.

The event log retains only a bounded replay window, so projections cannot be rebuilt from scratch
from the log. Retained events must remain decodable across upgrades: schema changes affect stored
history at startup, not just live RPC traffic.

Projected steps (tool calls, their output, reasoning) are not permanent either. Where the Labs
setting `deleteOldToolCalls` is on,
[step retention](../../apps/server/src/orchestration-v2/StepRetention.ts) deletes them in the
background, without an event: the text a person or a later provider needs is in the messages. A
feature must not depend on an old step or its output, and a reader must not treat a missing one as
an error. Output that has to last belongs in a message, an attachment, or a row flagged
`inline_work_output`. The same pass drops a finished step's execution node, because it repeats the
step's item, so follow a step to its attempt through the item.

## Turn completion and checkpoints

A provider turn ending and follow-up work settling (checkpoints, diffs, PR sync) are separate
milestones. Late finalization must not keep the client showing provider work as active or extend
recorded provider duration.

A run is `completed` when its provider turn ends; the turn-end checkpoint is captured afterwards as
an outbox effect, ordered behind the thread's earlier effects. Until that capture commits, readers treat the missing
checkpoint as pending, and command decisions still see the run as `waiting`, so steers, queued
turns, rollback and restore line up behind the capture.

Checkpoints use hidden Git refs so workspace snapshots never add commits to the user's branch.
Reverting a checkpoint must coordinate workspace state with the provider conversation: if the
provider cannot roll back its conversation, reject the revert before touching the filesystem.

Thread settlement is server-owned. Clients render persisted settlement state rather than deriving it
from local clocks or PR caches.

## Desktop process isolation

Native capabilities that can crash or stall (such as accessibility or window-capture helpers) run in
isolated child processes or workers with deadlines. The Electron main process loads native modules
itself only through dynamic imports, never top-level ones, and anything it loads during startup can
delay or crash the launch. Keep that to short system calls startup needs, such as the Windows
registry reads through `ffi-rs` and `koffi` before the first window. Clerk's bridge also loads
`@clerk/electron-passkeys` there, before Electron is ready.

See the [glossary](./00_glossary.md) for shared terms and the
[development runbook](../operations/00_development.md) for setup and checks.
