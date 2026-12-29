// oxlint-disable effecttsgo/global-timers -- The release timer runs in web and native clients, outside an Effect runtime.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import { shellRuntime, threadRuntimeIsActive } from "./models.ts";
import { sameData } from "./sameData.ts";
import { type EnvironmentShellState, type EnvironmentShellStatus } from "./environmentShells.ts";
import { pendingSubagentRequestsByThread, sameQuietThread } from "./threadShell.ts";

/**
 * How long fresh rows wait for environments that have not answered yet. Each environment gets
 * its server data at its own time, and a list that follows each one moves once per environment.
 * An environment that has not answered can be down, so this only groups those that answer
 * close together.
 */
const STEADY_SHELL_GROUP_WINDOW_MS = 500;
/** How long fresh rows wait for environments that answered, whose rows are about to land. */
const STEADY_SHELL_SYNC_WINDOW_MS = 3_000;

export interface SteadyShellInput {
  readonly environmentId: EnvironmentId;
  readonly snapshot: OrchestrationV2ShellSnapshot | null;
  /**
   * The snapshot's server sequence. It moves with new server data and with nothing else, and
   * it comes from the snapshot itself: a second atom could be one update behind the rows.
   */
  readonly serverSequence: number | null;
  readonly status: EnvironmentShellStatus;
  /** The shell state's generation: it grows with each server snapshot. */
  readonly generation: number;
  /**
   * The connection is opening or open, on any attempt, so fresh rows can come soon. Not while
   * a retry waits out its delay, the device is offline, or the host has not approved it.
   */
  readonly active: boolean;
  /** While a retry waits out its delay: when it connects again. Null otherwise. */
  readonly retryAt: number | null;
  /**
   * The session the server answered on, null until it does. The shell's `synchronizing` status
   * and the connection's `synchronizing` stage both start before the socket opens, so neither
   * tells.
   */
  readonly session: number | null;
  /** How many times the user moved or removed a row of this environment. */
  readonly rowActions: number;
  /** The supervisor's `confirmedResumes`: it grows when the socket answers a resume probe. */
  readonly confirmedResumes: number;
}

const now = () => {
  // oxlint-disable-next-line effecttsgo/global-date -- The release window and the app's return are wall-clock times.
  return Date.now();
};

/** When the app was last opened: null while it is closed, 0 while it is open since its launch. */
type AppOpenedAt = number | null;

/** How long a return of the app keeps a reconnect out of status labels. */
const RECONNECTING_SHOW_DELAY_MS = 800;

/**
 * True while the app is closed and for a moment after it is opened. A closed app rests its lost
 * connections, so opening it always finds them connecting, and that says nothing about them yet.
 */
export function createAppReturningAtom(appOpenedAtAtom: Atom.Atom<AppOpenedAt>) {
  return Atom.make((get) => {
    const openedAt = get(appOpenedAtAtom);
    if (openedAt === null) return true;
    const remaining = openedAt + RECONNECTING_SHOW_DELAY_MS - now();
    if (remaining <= 0) return false;
    const timer = setTimeout(() => get.refreshSelf(), remaining);
    get.addFinalizer(() => clearTimeout(timer));
    return true;
  }).pipe(Atom.withLabel("app-returning"));
}

/**
 * The connection phase to show in thread rows and drafts: a machine that connects again right
 * after the app is opened reads connected. Code that acts on the connection reads the real phase.
 */
export function createShownConnectionPhaseAtom(input: {
  readonly connectionPhaseAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly appReturningAtom: Atom.Atom<boolean>;
}) {
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const phase = get(input.connectionPhaseAtom(environmentId));
      const connecting = phase === "connecting" || phase === "reconnecting";
      return connecting && get(input.appReturningAtom) ? "connected" : phase;
    }).pipe(Atom.withLabel(`shown-connection-phase:${environmentId}`)),
  );
}

/** Signals from outside the shells that decide when rows show. */
export interface SteadyShellSignals {
  /** Changes each time the app comes back from the background. */
  readonly foreground: number;
  /** Changes each time the user asks for the latest rows. */
  readonly requests: number;
  /** A list shows the rows. While none does, the rows show as they come. */
  readonly onScreen: boolean;
}

const DEFAULT_SIGNALS: SteadyShellSignals = { foreground: 0, requests: 0, onScreen: true };

/**
 * - `following`: server changes show at once.
 * - `waiting`: server changes wait for the next update, which this environment can hold up.
 * - `late`: it missed an update before it answered. The header leaves it out until it answers.
 * - `stalled`: it answered and still missed one, so updates wait for it as if it had not.
 */
type SteadyShellMode = "following" | "waiting" | "late" | "stalled";

type ThreadShell = OrchestrationV2ShellSnapshot["threads"][number];

interface SteadyShell {
  readonly shown: OrchestrationV2ShellSnapshot | null;
  readonly shownSequence: number | null;
  readonly shownGeneration: number;
  readonly mode: SteadyShellMode;
  /**
   * A server snapshot came for the session that synchronizes, or before it opened, and the app
   * has not come back since, so the rows are current.
   */
  readonly caughtUp: boolean;
  /**
   * Read live when the app came back, and has not shown since that it still works: a socket
   * that died or stalled in the background reads live until it is replaced.
   */
  readonly unconfirmed: boolean;
  /** The `rowActions` count when the rows last showed while live. */
  readonly rowActions: number;
  /** The input's `confirmedResumes` at the last step. */
  readonly confirmedResumes: number;
  /** The input's `session` at the last step. */
  readonly session: number | null;
  /** That session answered since the app came back: it opened, or its probe did. */
  readonly answered: boolean;
}

export interface SteadyShellsState {
  readonly shells: ReadonlyMap<EnvironmentId, SteadyShell>;
  /** Fresh rows wait for the next update. */
  readonly rowsWait: boolean;
  /** When the wait for the next update began, for fresh rows or for an environment's header. */
  readonly waitingSince: number | null;
  /** When the next update comes at the latest; null while nothing waits. */
  readonly releaseAt: number | null;
  /**
   * An environment has current rows, and since the app came back there was a time the list
   * waited for no other. It stays true while single environments reconnect.
   */
  readonly settled: boolean;
  readonly foreground: number;
  readonly requests: number;
}

export const EMPTY_STEADY_SHELLS_STATE: SteadyShellsState = {
  shells: new Map(),
  rowsWait: false,
  waitingSince: null,
  releaseAt: null,
  settled: false,
  foreground: 0,
  requests: 0,
};

function sameShell(a: SteadyShell, b: SteadyShell): boolean {
  return (
    a.shown === b.shown &&
    a.shownSequence === b.shownSequence &&
    a.shownGeneration === b.shownGeneration &&
    a.mode === b.mode &&
    a.caughtUp === b.caughtUp &&
    a.unconfirmed === b.unconfirmed &&
    a.rowActions === b.rowActions &&
    a.confirmedResumes === b.confirmedResumes &&
    a.session === b.session &&
    a.answered === b.answered
  );
}

/** The row asks the user for something, or its shown version did. Such a row never waits. */
function asksUser(shown: ThreadShell | undefined, live: ThreadShell): boolean {
  return (
    live.pendingRuntimeRequest !== null ||
    (shown !== undefined && shown.pendingRuntimeRequest !== null)
  );
}

/**
 * `live` without the rows it changed or added since `shown`. Rows that ask the user for
 * something, or did, stay, and so do removals (an archive removes a row), changes a list row
 * does not show, and new parents that a subagent's request rolls up through.
 */
function holdChangedRows(
  shown: OrchestrationV2ShellSnapshot,
  live: OrchestrationV2ShellSnapshot,
): OrchestrationV2ShellSnapshot {
  const before = new Map(shown.threads.map((thread) => [thread.id, thread]));
  let rolledUp: ReadonlyMap<ThreadId, unknown> | undefined;
  const threads: Array<ThreadShell> = [];
  let holds = false;
  for (const thread of live.threads) {
    const previous = before.get(thread.id);
    if (
      previous === thread ||
      asksUser(previous, thread) ||
      (previous === undefined
        ? // A held new parent would cut the walk from a subagent's request to its listed row.
          (rolledUp ??= pendingSubagentRequestsByThread(live.threads)).has(thread.id)
        : // A full snapshot replaces every object, changed or not.
          sameQuietThread(previous, thread, threadRuntimeIsActive(shellRuntime(thread))))
    ) {
      threads.push(thread);
      continue;
    }
    holds = true;
    if (previous !== undefined) threads.push(previous);
  }
  return holds ? { ...live, threads } : live;
}

/**
 * The result of `showUrgentRows` for each live snapshot. That result is its own fixed point, so
 * each step that another environment causes skips the scan.
 */
const urgentRowsShown = new WeakMap<
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellSnapshot | null
>();

/**
 * For an environment whose server changes all wait: `shown` with the rows of `live` that must
 * not wait (see `holdChangedRows`), or `shown` itself while there are none. `live` must be
 * complete, since a replay can pass through a request that later events answer.
 */
function showUrgentRows(
  shown: OrchestrationV2ShellSnapshot | null,
  live: OrchestrationV2ShellSnapshot | null,
): OrchestrationV2ShellSnapshot | null {
  if (shown === null || live === null || urgentRowsShown.get(live) === shown) return shown;
  const before = new Map(shown.threads.map((thread) => [thread.id, thread]));
  let kept = 0;
  let urgent = false;
  for (const thread of live.threads) {
    const previous = before.get(thread.id);
    if (previous !== undefined) kept += 1;
    urgent ||=
      previous !== thread &&
      asksUser(previous, thread) &&
      (previous === undefined || !sameData(previous, thread));
  }
  const next = urgent || kept < shown.threads.length ? holdChangedRows(shown, live) : shown;
  urgentRowsShown.set(live, next);
  return next;
}

/**
 * Decides which snapshot of each environment a list shows. After a resume or reconnect, rows
 * show in one update once no other environment can still bring its own, or its window ends.
 * Environments that miss an update share the next. Returns `previous` if nothing changed.
 */
export function stepSteadyShells(
  previous: SteadyShellsState,
  inputs: ReadonlyArray<SteadyShellInput>,
  now: number,
  signals: SteadyShellSignals = DEFAULT_SIGNALS,
): SteadyShellsState {
  const resumed = signals.foreground !== previous.foreground;
  const requested = signals.requests !== previous.requests;
  const shells = new Map<EnvironmentId, SteadyShell>();
  const put = (environmentId: EnvironmentId, next: SteadyShell) => {
    const current = previous.shells.get(environmentId);
    shells.set(environmentId, current !== undefined && sameShell(current, next) ? current : next);
  };
  const show = (
    input: SteadyShellInput,
    rest: Pick<SteadyShell, "mode" | "caughtUp" | "unconfirmed" | "answered" | "rowActions">,
  ): SteadyShell => ({
    shown: input.snapshot,
    shownSequence: input.serverSequence,
    shownGeneration: input.generation,
    confirmedResumes: input.confirmedResumes,
    session: input.session,
    ...rest,
  });
  // Environments with current rows, and those with rows the list does not show yet.
  const ready = new Set<EnvironmentId>();
  const held = new Set<EnvironmentId>();
  let rowsWait = false;
  // Environments that can still bring rows: any, one that answered and is not stalled, one the
  // header reports, and the first that is about to retry.
  let owed = false;
  let owedByAnswered = false;
  let awaited = false;
  let firstRetryAt = Infinity;

  for (const input of inputs) {
    const current = previous.shells.get(input.environmentId);
    // Only the probe's answer confirms a socket. Server data does not: a socket the supervisor
    // gave up on can still deliver some while it closes. A replacement's shell synchronizes.
    const unconfirmed =
      current !== undefined &&
      input.status === "live" &&
      input.confirmedResumes === current.confirmedResumes &&
      (resumed ? input.active : current.unconfirmed);
    const live = input.status === "live" && !unconfirmed;
    const sameSocket =
      current !== undefined &&
      input.session === current.session &&
      input.confirmedResumes === current.confirmedResumes;
    const answered = input.session !== null && (!sameSocket || (!resumed && current.answered));
    const newSnapshot = current !== undefined && input.generation > current.shownGeneration;
    const caughtUp =
      input.status === "synchronizing" &&
      (newSnapshot ||
        (current?.caughtUp === true &&
          !resumed &&
          (current.session === null || current.session === input.session)));
    const isReady = live || caughtUp;
    let mode: SteadyShellMode = current?.mode ?? (live ? "following" : "waiting");
    if (mode === "following" && ((resumed && current !== undefined) || !isReady)) mode = "waiting";

    if (current === undefined) {
      put(
        input.environmentId,
        show(input, { mode, caughtUp, unconfirmed, answered, rowActions: input.rowActions }),
      );
    } else {
      // Replayed events are complete only when the environment is live or a server snapshot came.
      const complete = input.status !== "synchronizing" || caughtUp;
      // Without new server data the change is local (cached links, rows loaded on demand), and
      // an environment that shows nothing (its cache is not read yet) has nothing to hold back.
      const local =
        current.shown === null || (input.serverSequence === current.shownSequence && !newSnapshot);
      // The hold stops changes the user did not cause. After the user moves or removes a row,
      // the environment's rows follow the live data until it is live.
      const userActed = input.rowActions !== current.rowActions;
      const rowActions = live ? input.rowActions : current.rowActions;
      const offScreen = !signals.onScreen && complete;
      if ((userActed && live) || (offScreen && isReady)) mode = "following";
      if (userActed || local || offScreen || (mode === "following" && live)) {
        put(
          input.environmentId,
          show(input, { mode, caughtUp, unconfirmed, answered, rowActions }),
        );
      } else {
        // This includes a following environment finishing a sync it already showed: it holds the
        // replayed events until it is live, like any other replay.
        held.add(input.environmentId);
        rowsWait ||= mode !== "following" && complete;
        put(input.environmentId, {
          ...current,
          shown: complete ? showUrgentRows(current.shown, input.snapshot) : current.shown,
          mode,
          caughtUp,
          unconfirmed,
          session: input.session,
          answered,
          confirmedResumes: input.confirmedResumes,
        });
      }
    }

    if (isReady) {
      ready.add(input.environmentId);
      rowsWait ||= mode !== "following";
    } else if (input.active) {
      owed = true;
      owedByAnswered ||= mode !== "stalled" && answered;
      awaited ||= mode === "waiting" || (mode === "late" && answered);
    } else if (input.retryAt !== null) {
      firstRetryAt = Math.min(firstRetryAt, input.retryAt);
    }
  }

  let waitingSince: number | null = null;
  let releaseAt: number | null = null;
  if (rowsWait || (ready.size > 0 && awaited)) {
    // The first fresh rows start their own wait, so environments that answer with them join.
    waitingSince =
      resumed || (rowsWait && !previous.rowsWait) ? now : (previous.waitingSince ?? now);
    const groupUntil = waitingSince + STEADY_SHELL_GROUP_WINDOW_MS;
    releaseAt = owedByAnswered
      ? waitingSince + STEADY_SHELL_SYNC_WINDOW_MS
      : owed || firstRetryAt <= groupUntil
        ? groupUntil
        : waitingSince;
  }
  if (requested || (releaseAt !== null && now >= releaseAt)) {
    // The update: everything complete shows, and what is still catching up missed it.
    rowsWait = false;
    waitingSince = null;
    releaseAt = null;
    awaited = false;
    for (const input of inputs) {
      const shell = shells.get(input.environmentId);
      if (shell === undefined || shell.mode === "following") continue;
      const isReady = ready.has(input.environmentId);
      const mode: SteadyShellMode = isReady
        ? "following"
        : shell.answered || shell.mode === "stalled"
          ? "stalled"
          : "late";
      const complete = isReady || input.status !== "synchronizing";
      const { caughtUp, unconfirmed, answered, rowActions } = shell;
      put(
        input.environmentId,
        held.has(input.environmentId) && complete
          ? show(input, { mode, caughtUp, unconfirmed, answered, rowActions })
          : { ...shell, mode },
      );
    }
  }

  const settled = ready.size > 0 && (!awaited || (previous.settled && !resumed));
  const unchanged =
    rowsWait === previous.rowsWait &&
    waitingSince === previous.waitingSince &&
    releaseAt === previous.releaseAt &&
    settled === previous.settled &&
    signals.foreground === previous.foreground &&
    signals.requests === previous.requests &&
    shells.size === previous.shells.size &&
    [...shells].every(([environmentId, shell]) => previous.shells.get(environmentId) === shell);
  return unchanged
    ? previous
    : {
        shells,
        rowsWait,
        waitingSince,
        releaseAt,
        settled,
        foreground: signals.foreground,
        requests: signals.requests,
      };
}

/**
 * The connection can bring fresh rows soon. An enabled environment starts out connecting,
 * before its supervisor reports. `expected` false: only a connected socket counts.
 */
function activeConnection(connection: SupervisorConnectionState, expected: boolean): boolean {
  if (connection === AVAILABLE_CONNECTION_STATE) return expected;
  if (connection.lastFailure?.reason === "approval-pending") return false;
  return connection.phase === "connected" || (connection.phase === "connecting" && expected);
}

/** When a retry that waits out its delay connects again. Not for a host that must approve it. */
function retryingAt(connection: SupervisorConnectionState): number | null {
  return connection.phase === "backoff" && connection.lastFailure?.reason !== "approval-pending"
    ? connection.retryAt
    : null;
}

/**
 * Snapshots for lists that arrange threads across environments; see `stepSteadyShells`.
 * Point reads (a thread's own shell, route checks) keep the live snapshot, where a row
 * that the server just sent must not look missing.
 */
export function createSteadyShellAtoms<E>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly shellStateAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  readonly rowActionsAtom: (environmentId: EnvironmentId) => Atom.Atom<number>;
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  /** Counts returns of the app from the background. Without it, there are none. */
  readonly foregroundAtom?: Atom.Atom<number>;
  /** Without it, the app is open since its launch. */
  /** Whether a list shows the rows. Without it, one always does. */
  readonly onScreenAtom?: Atom.Atom<boolean>;
}) {
  // Config pushes arrive every few minutes; this value changes about once a day.
  const alwaysOnAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(input.serverConfigValueAtom(environmentId))?.environment.alwaysOn),
  );
  const latestRequestsAtom = Atom.make(0).pipe(
    Atom.keepAlive,
    Atom.withLabel("steady-shells-latest-requests"),
  );
  // Outlives the atom's rebuilds, and its unmount while no list is on screen.
  let state = EMPTY_STEADY_SHELLS_STATE;
  const stateAtom = Atom.make((get) => {
    const inputs: Array<SteadyShellInput> = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const snapshot = get(input.snapshotAtom(environmentId));
      const shell = get(input.shellStateAtom(environmentId));
      const connection = AsyncResult.getOrElse(
        get(input.connectionStateAtom(environmentId)),
        () => AVAILABLE_CONNECTION_STATE,
      );
      // A machine that is often offline (`alwaysOn: false`) or away is not waited for until it
      // connects.
      const expected = get(alwaysOnAtom(environmentId)) !== false && connection.away !== true;
      inputs.push({
        environmentId,
        snapshot,
        serverSequence: snapshot?.snapshotSequence ?? null,
        status: shell.status,
        generation: shell.generation,
        active: activeConnection(connection, expected),
        retryAt: expected ? retryingAt(connection) : null,
        session: connection.phase === "connected" ? connection.generation : null,
        rowActions: get(input.rowActionsAtom(environmentId)),
        confirmedResumes: connection.confirmedResumes ?? 0,
      });
    }
    state = stepSteadyShells(state, inputs, now(), {
      foreground: input.foregroundAtom === undefined ? 0 : get(input.foregroundAtom),
      requests: get(latestRequestsAtom),
      onScreen: input.onScreenAtom === undefined ? true : get(input.onScreenAtom),
    });
    if (state.releaseAt !== null) {
      const timer = setTimeout(() => get.refreshSelf(), Math.max(0, state.releaseAt - now()));
      get.addFinalizer(() => clearTimeout(timer));
    }
    return state;
  }).pipe(Atom.withLabel("steady-shells"));

  const snapshotAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): OrchestrationV2ShellSnapshot | null =>
        get(stateAtom).shells.get(environmentId)?.shown ?? null,
    ).pipe(Atom.withLabel(`steady-shell-snapshot:${environmentId}`)),
  );

  // Reads the live snapshots too, so it is current when a handler reads it once.
  const holdingEnvironmentIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
    const { shells } = get(stateAtom);
    const ids = new Set<EnvironmentId>();
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      if (shells.get(environmentId)?.shown !== get(input.snapshotAtom(environmentId))) {
        ids.add(environmentId);
      }
    }
    // Keeps the previous set while its members are the same, so views do not redraw.
    const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
    return previous !== null &&
      previous.size === ids.size &&
      [...ids].every((id) => previous.has(id))
      ? previous
      : ids;
  }).pipe(Atom.withLabel("steady-shells-holding-environments"));
  const holdingAtom = Atom.make((get) => get(holdingEnvironmentIdsAtom).size > 0).pipe(
    Atom.withLabel("steady-shells-holding"),
  );

  return {
    /** The snapshot a thread list shows for an environment. */
    snapshotAtom,
    /** True while a list shows rows older than the server data the client holds. */
    holdingAtom,
    /** The environments whose list rows are older than the server data the client holds. */
    holdingEnvironmentIdsAtom,
    /** Add one to show every environment's latest rows now, for an action that plans from them. */
    latestRequestsAtom,
  };
}
