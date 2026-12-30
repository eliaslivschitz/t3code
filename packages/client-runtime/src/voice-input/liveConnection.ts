import { isLiveKeyFailure, liveCallFailure, type LiveCallFailure } from "./liveCallFailure.ts";
import type { LiveCallDrop } from "./geminiLiveHistory.ts";
import type { LiveTimers } from "./liveTimers.ts";

/** How long a call looks for a connection, when it starts and again after each drop or new network. */
export const GEMINI_LIVE_SETUP_TIMEOUT_MS = 30_000;
const TRY_TIMEOUT_MS = 10_000;
const FIRST_TRIES = 3;
/** Sockets that keep dropping sooner than this are not worth replacing forever. */
const STEADY_MS = 10_000;
const UNSTEADY_DROPS = 5;
const SOCKET_OPEN = 1;

export type GeminiLiveSocketLike = {
  binaryType?: string;
  bufferedAmount?: number;
  readyState: number;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null;
};

export type LiveCallToken = { readonly token: string; readonly threadSearch?: boolean | undefined };

export type LiveConnectionHooks = {
  readonly now: () => number;
  readonly timers: LiveTimers;
  /** A token already in hand for the first try. */
  readonly token?: LiveCallToken | undefined;
  /** Without it the call has one try and ends when its socket drops. */
  readonly mint?: (() => Promise<LiveCallToken>) | undefined;
  readonly open: (token: LiveCallToken) => GeminiLiveSocketLike;
  /** The first message on every socket. */
  readonly setup: () => unknown;
  readonly onMessage: (data: unknown) => void;
  /** Gives up on resuming the old session. False when there was none, so a retry would be the same. */
  readonly startOver: () => boolean;
  /** The call lost its socket and is looking for the next one. */
  readonly onDrop: (drop: LiveCallDrop) => void;
  readonly onFail: (failure: LiveCallFailure) => void;
};

/** What a closed socket says about the call. A lost network has code 1006 and no useful reason. */
function closeFailure(drop: LiveCallDrop): LiveCallFailure {
  if (/quota|billing|resource.?exhausted/iu.test(drop.reason ?? "")) return "rate-limit";
  return drop.code === 1007 || drop.code === 1008 ? "refused" : "disconnected";
}

/** Nobody closed the line, so the provider may not know that it is gone. */
const lineDied = (drop: LiveCallDrop) => (drop.code ?? 1006) === 1006;

/**
 * One voice connection that outlives its sockets. Every socket needs a new single-use token, so a
 * try is a token request, a socket and the provider's confirmation of the setup.
 */
export function createLiveConnection(hooks: LiveConnectionHooks) {
  const { now, timers } = hooks;
  let state: "connecting" | "live" | "closed" = "connecting";
  let socket: GeminiLiveSocketLike | undefined;
  // Numbers the tries, so whatever an abandoned one still delivers is ignored.
  let current = 0;
  let tries = 0;
  let everLive = false;
  let liveAt = 0;
  let unsteady = 0;
  let failure: LiveCallFailure = "unreachable";
  let firstToken = hooks.token;
  let cancelTry = () => {};
  let cancelSearch = () => {};

  function release() {
    current++;
    cancelTry();
    const previous = socket;
    socket = undefined;
    if (!previous) return;
    // Android React Native ignores close() before onopen fires; keep a close-only handler so an
    // abandoned handshake shuts itself down once it finishes opening.
    const wasConnecting = previous.readyState === 0;
    previous.onopen = wasConnecting
      ? () => {
          try {
            previous.close();
          } catch {
            // The socket can already be closing when the peer drops it.
          }
        }
      : null;
    previous.onmessage = previous.onerror = previous.onclose = null;
    try {
      previous.close();
    } catch {
      // The socket can already be closing when the peer drops it.
    }
  }

  function close() {
    state = "closed";
    cancelSearch();
    release();
  }

  function fail(reason: LiveCallFailure) {
    if (state === "closed") return;
    close();
    // Of a call that was up, the rest say no more than that it dropped.
    const telling = isLiveKeyFailure(reason) || reason === "rate-limit" || reason === "unreachable";
    if (everLive) hooks.onFail(telling ? reason : "disconnected");
    else hooks.onFail(reason === "disconnected" ? "unavailable" : reason);
  }

  function search() {
    state = "connecting";
    failure = "unreachable";
    tries = 0;
    cancelSearch();
    cancelSearch = timers.after(GEMINI_LIVE_SETUP_TIMEOUT_MS, () => fail(failure));
    attempt();
  }

  function attempt() {
    release();
    const id = current;
    tries++;
    if (hooks.mint) cancelTry = timers.after(TRY_TIMEOUT_MS, () => missed(id, failure));
    if (firstToken) {
      const token = firstToken;
      firstToken = undefined;
      return open(id, token);
    }
    if (!hooks.mint) return fail("disconnected");
    hooks.mint().then(
      (token) => {
        if (id === current) open(id, token);
      },
      (error: unknown) => missed(id, liveCallFailure(error)),
    );
  }

  function open(id: number, token: LiveCallToken) {
    failure = "disconnected";
    const next = hooks.open(token);
    socket = next;
    next.binaryType = "arraybuffer";
    next.onopen = () => {
      if (id === current) next.send(JSON.stringify(hooks.setup()));
    };
    next.onmessage = (event) => {
      if (id === current) hooks.onMessage(event.data);
    };
    // An error is always followed by a close, which is the one that carries the code.
    next.onclose = ({ code, reason }) => {
      if (id !== current) return;
      const drop = { at: now(), ...(code && { code }), ...(reason && { reason }) };
      if (state === "live") return lost(drop);
      // A session that cannot be resumed is refused every time, so the next try starts over.
      missed(id, closeFailure(drop), !lineDied(drop) && hooks.startOver());
    };
  }

  function missed(id: number, reason: LiveCallFailure, changed = false) {
    if (id !== current || state !== "connecting") return;
    release();
    failure = reason;
    const passing =
      reason === "unreachable" || reason === "unavailable" || reason === "disconnected";
    if (!hooks.mint || !(changed || passing) || (!everLive && tries >= FIRST_TRIES))
      return fail(reason);
    if (changed) attempt();
    else cancelTry = timers.after(Math.min(4_000, 250 * 2 ** tries), attempt);
  }

  function lost(drop: LiveCallDrop) {
    if (state !== "live") return;
    const reason = closeFailure(drop);
    unsteady = now() - liveAt < STEADY_MS ? unsteady + 1 : 0;
    // Over a minute after a line died, Gemini still took its session as connected and refused to
    // resume it, each time after two seconds.
    if (reason === "refused" || lineDied(drop)) hooks.startOver();
    if (!hooks.mint || reason === "rate-limit" || unsteady >= UNSTEADY_DROPS) return fail(reason);
    move(drop);
  }

  function move(drop: LiveCallDrop) {
    state = "connecting";
    hooks.onDrop(drop);
    search();
  }

  return {
    start: search,
    /** The provider accepted the setup. False when it only repeats that. */
    accepted() {
      if (state !== "connecting") return false;
      state = "live";
      everLive = true;
      liveAt = now();
      cancelSearch();
      cancelTry();
      return true;
    },
    /** The socket to send on, or undefined while there is none. */
    socket: () => (state === "live" && socket?.readyState === SOCKET_OPEN ? socket : undefined),
    /** The live socket stopped being usable, although nothing closed it. */
    lost: (reason: string) => lost({ at: now(), reason }),
    /** Moves to a new socket at once, while the old one may still look fine. */
    renew(reason: string) {
      if (!hooks.mint || state === "closed") return;
      if (state === "live") move({ at: now(), reason });
      else search();
    },
    fail,
    close,
  };
}
