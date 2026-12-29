import type { MagicComposerDeliveryOutcome } from "../state/magicComposer.ts";
import { magicComposerFinalSendContextKey } from "../state/magicComposer.ts";
import {
  createMagicComposerSession,
  type MagicComposerSessionIdentity,
  type MagicComposerSessionInput,
  type MagicComposerSessionOptions,
  type MagicComposerSessionSnapshot,
} from "../state/magicComposerSession.ts";
import type { QuickDictationDelivery } from "./quickDictation.ts";

export type QuickDictationMagicState = {
  readonly delivery: QuickDictationDelivery;
  readonly snapshot: MagicComposerSessionSnapshot;
  readonly identity: MagicComposerSessionIdentity;
};

export type QuickDictationMagicOverride = Partial<
  Pick<QuickDictationDelivery, "environmentId" | "projectId" | "threadId" | "projectTitle">
>;

type Entry = {
  readonly delivery: QuickDictationDelivery;
  readonly session: ReturnType<typeof createMagicComposerSession>;
  readonly sessionInput: MagicComposerSessionInput;
  readonly unsubscribe: () => void;
  readonly identity: MagicComposerSessionIdentity;
  readonly onFinish: (override?: QuickDictationMagicOverride) => void;
  readonly onBypassSend: () => void;
  revision: number;
  bypassed: boolean;
  resolvedViaSendHere: boolean;
  activeState: boolean;
  finished: boolean;
  lastHandledDelivery: MagicComposerDeliveryOutcome | undefined;
};

/** Manages Magic Composer assessment, autoApply completion, and review inside a quick dictation pill. */
export function createQuickDictationMagicController(deps: {
  readonly createSession?: typeof createMagicComposerSession;
  readonly transport: MagicComposerSessionOptions["transport"];
  readonly now?: MagicComposerSessionOptions["now"];
  readonly setTimer?: MagicComposerSessionOptions["setTimer"];
  readonly clearTimer?: MagicComposerSessionOptions["clearTimer"];
}) {
  const makeSession = deps.createSession ?? createMagicComposerSession;
  let current: Entry | null = null;
  const bypassedOwners = new Set<string>();
  const listeners = new Set<() => void>();
  let snapshotCache: QuickDictationMagicState | null = null;

  const notify = () => {
    snapshotCache =
      current && current.activeState
        ? {
            delivery: current.delivery,
            snapshot: current.session.getSnapshot(),
            identity: current.identity,
          }
        : null;
    for (const listener of listeners) listener();
  };

  const clear = (ownerKey?: string) => {
    if (ownerKey !== undefined && current?.delivery.ownerKey !== ownerKey) return;
    if (ownerKey !== undefined) bypassedOwners.delete(ownerKey);
    if (!current) return;
    const old = current;
    current = null;
    old.unsubscribe();
    old.session.dispose();
    notify();
  };

  const finishFromDeliveryOutcome = (entry: Entry, outcome: MagicComposerDeliveryOutcome) => {
    if (entry.finished || current !== entry || entry.lastHandledDelivery === outcome) return;
    entry.lastHandledDelivery = outcome;
    const snap = entry.session.getSnapshot();
    const hasRemainder =
      snap.remainingText.length > 0 ||
      (snap.delivery?.unsentText.length ?? 0) > 0 ||
      (snap.delivery?.unresolvedText.length ?? 0) > 0;
    if (
      hasRemainder ||
      outcome.receipts.length === 0 ||
      outcome.receipts.some((r) => r.status !== "accepted")
    ) {
      notify();
      return;
    }
    const accepted = outcome.receipts.find((r) => r.status === "accepted" && r.delivery?.threadId);
    const override = accepted?.delivery?.threadId
      ? {
          threadId: accepted.delivery.threadId,
          ...(accepted.delivery.environmentId
            ? { environmentId: accepted.delivery.environmentId }
            : {}),
        }
      : undefined;
    entry.finished = true;
    const onFinish = entry.onFinish;
    clear(entry.delivery.ownerKey);
    onFinish(override);
  };

  const runSession = async (input: {
    readonly delivery: QuickDictationDelivery;
    readonly sessionInput: Omit<MagicComposerSessionInput, "revision">;
    readonly onFinish: Entry["onFinish"];
    readonly onBypassSend: () => void;
  }): Promise<"proceed" | "hold"> => {
    const { delivery } = input;
    if (bypassedOwners.has(delivery.ownerKey)) {
      bypassedOwners.delete(delivery.ownerKey);
      return "proceed";
    }
    clear(delivery.ownerKey);
    let createdEntry: Entry | null = null;
    const session = makeSession({
      sendHere: () => {
        if (createdEntry && !createdEntry.finished) {
          if (createdEntry.activeState) {
            createdEntry.finished = true;
            createdEntry.bypassed = true;
            bypassedOwners.add(delivery.ownerKey);
            const bypass = createdEntry.onBypassSend;
            clear(delivery.ownerKey);
            bypass();
          } else {
            createdEntry.resolvedViaSendHere = true;
          }
        }
        return "accepted" as const;
      },
      transport: deps.transport,
      ...(deps.now !== undefined ? { now: deps.now } : {}),
      ...(deps.setTimer !== undefined ? { setTimer: deps.setTimer } : {}),
      ...(deps.clearTimer !== undefined ? { clearTimer: deps.clearTimer } : {}),
    });

    const revision = 1;
    const sessionInput: MagicComposerSessionInput = { ...input.sessionInput, revision };
    const identity: MagicComposerSessionIdentity = {
      draftKey: delivery.ownerKey,
      revision,
      text: sessionInput.text,
      environmentId: delivery.environmentId,
    };
    void magicComposerFinalSendContextKey({ ...sessionInput, source: "user" });

    const unsubscribe = session.subscribe(() => {
      const entry = createdEntry;
      if (!entry || current !== entry || entry.finished) return;
      const snap = session.getSnapshot();
      // autoApply dispatches from a timer without going through confirm(), so observe delivery here.
      if (snap.delivery && snap.delivery !== entry.lastHandledDelivery) {
        finishFromDeliveryOutcome(entry, snap.delivery);
        return;
      }
      if (entry.activeState) notify();
    });
    createdEntry = {
      delivery,
      session,
      sessionInput,
      unsubscribe,
      identity,
      onFinish: input.onFinish,
      onBypassSend: input.onBypassSend,
      revision,
      bypassed: false,
      resolvedViaSendHere: false,
      activeState: false,
      finished: false,
      lastHandledDelivery: undefined,
    };
    current = createdEntry;
    session.sync(sessionInput);
    await session.submit(sessionInput);

    if (current !== createdEntry || createdEntry.finished) return "hold";
    if (createdEntry.resolvedViaSendHere) {
      clear(delivery.ownerKey);
      return "proceed";
    }
    const snap = session.getSnapshot();
    if (snap.delivery) {
      finishFromDeliveryOutcome(createdEntry, snap.delivery);
      return "hold";
    }
    if (snap.status === "accepted" || snap.status === "handed-off" || snap.status === "bypassed") {
      clear(delivery.ownerKey);
      return "proceed";
    }
    createdEntry.activeState = true;
    notify();
    return "hold";
  };

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getState: (): QuickDictationMagicState | null => snapshotCache,
    hasBypass: (ownerKey: string): boolean => bypassedOwners.has(ownerKey),
    consumeBypass: (ownerKey: string): void => {
      bypassedOwners.delete(ownerKey);
    },
    clear,
    runSession,
    confirm: () => {
      const entry = current;
      if (!entry || entry.finished) return;
      void entry.session.confirm().then((outcome) => {
        if (outcome && current === entry) finishFromDeliveryOutcome(entry, outcome);
      });
    },
    confirmIndependent: () => {
      const entry = current;
      if (!entry || entry.finished) return;
      void entry.session.confirmIndependent().then((outcome) => {
        if (outcome && current === entry) finishFromDeliveryOutcome(entry, outcome);
      });
    },
    sendHere: () => {
      const entry = current;
      if (!entry || entry.finished) return;
      entry.finished = true;
      bypassedOwners.add(entry.delivery.ownerKey);
      const bypass = entry.onBypassSend;
      clear(entry.delivery.ownerKey);
      bypass();
    },
    undo: () => {
      const entry = current;
      if (!entry || entry.finished) return;
      void entry.session.undo(entry.identity);
    },
    retry: () => {
      const entry = current;
      if (!entry || entry.finished) return;
      void entry.session.retry().then((outcome) => {
        if (outcome && current === entry) finishFromDeliveryOutcome(entry, outcome);
      });
    },
    retryAssessment: () => {
      const entry = current;
      if (!entry || entry.finished) return;
      void entry.session.submit(entry.sessionInput).then(() => {
        if (current !== entry || entry.finished) return;
        const snap = entry.session.getSnapshot();
        if (snap.delivery) {
          finishFromDeliveryOutcome(entry, snap.delivery);
          return;
        }
        if (
          snap.status === "accepted" ||
          snap.status === "handed-off" ||
          snap.status === "bypassed"
        ) {
          entry.finished = true;
          const bypass = entry.onBypassSend;
          bypassedOwners.add(entry.delivery.ownerKey);
          clear(entry.delivery.ownerKey);
          bypass();
        }
      });
    },
    refreshStatus: () => {
      const entry = current;
      if (!entry || entry.finished) return;
      void entry.session.refreshStatus();
    },
  };
}
