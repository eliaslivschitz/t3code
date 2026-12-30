// Tells the owner something in two places: a notice in the thread, which marks it unread in every
// client, and a notification on their own phone. The phone is best effort; the thread is the record.
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as PhoneBridgeBroker from "../mcp/PhoneBridgeBroker.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as AndroidUpdateMailboxRepository from "../persistence/AndroidUpdateMailboxRepository.ts";

export const OWNER_NOTIFICATION_MAX_TITLE_LENGTH = 120;
export const OWNER_NOTIFICATION_MAX_TEXT_LENGTH = 1_000;
const PHONE_TIMEOUT_MS = 10_000;
const MAX_PARENT_HOPS = 16;

export interface OwnerNotification {
  /** The same id is told once, however often it is asked. */
  readonly id: string;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly text: string;
  /** Set `"suppress"` to record an in-app notice without buzzing the owner's phone. */
  readonly phone?: "send" | "suppress";
}

export interface OwnerNotificationResult {
  /** `unavailable`: no trusted phone was connected. Absent when this id was already told. */
  readonly phone?: "posted" | "unavailable" | "failed";
  readonly inApp: "recorded" | "failed";
  /** The thread that shows it: the nearest one the owner can open. */
  readonly threadId: ThreadId;
}

export class OwnerNotifications extends Context.Service<
  OwnerNotifications,
  {
    readonly notify: (input: OwnerNotification) => Effect.Effect<OwnerNotificationResult>;
    /** The broker needs the server's HTTP side, which is built above the runtime that notifies. */
    readonly attachPhones: (
      broker: PhoneBridgeBroker.PhoneBridgeBroker["Service"],
    ) => Effect.Effect<void>;
  }
>()("t3/lifecycleHooks/OwnerNotifications") {}

/** The phone the host operator named for app releases, which is the owner's own. */
const decodeNamedPhone = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      clientId: Schema.NonEmptyString,
      connectProofKeyThumbprint: Schema.NonEmptyString,
    }),
  ),
);
const isPosted = Schema.is(Schema.Struct({ posted: Schema.Literal(true) }));

const bounded = (text: string, max: number, fallback: string) => {
  const clean = text.trim() || fallback;
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
};

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const enrollments = yield* AndroidUpdateMailboxRepository.AndroidUpdateMailboxRepository;
  const fileSystem = yield* FileSystem.FileSystem;
  const digest = yield* Digest.Digest;
  const namedPhonePath = yield* Config.option(
    Config.String("T3_ANDROID_RELEASE_DELIVERY_CONFIG"),
  ).pipe(Effect.orElseSucceed(() => Option.none<string>()));
  const phones = yield* Ref.make(Option.none<PhoneBridgeBroker.PhoneBridgeBroker["Service"]>());
  const locks = yield* KeyedLock.make<string>();

  /** An enrolled, connected phone and the device keys that enrolled it. */
  const trustedPhone = Effect.fn("OwnerNotifications.trustedPhone")(function* (
    broker: PhoneBridgeBroker.PhoneBridgeBroker["Service"],
  ) {
    const named = Option.isNone(namedPhonePath)
      ? undefined
      : yield* fileSystem
          .readFileString(namedPhonePath.value)
          .pipe(Effect.flatMap(decodeNamedPhone));
    const connected = (yield* broker.listDevices).filter(
      (device) =>
        device.source === "ws" &&
        device.appVariant === "plus" &&
        device.capabilities.includes("notify") &&
        (named === undefined || device.clientId === named.clientId),
    );
    const enrolled = yield* enrollments.listActiveEnrollments(
      DateTime.formatIso(yield* DateTime.now),
    );
    for (const { clientId } of connected) {
      const proofKeyThumbprints = enrolled
        .filter(
          (row) =>
            row.clientId === clientId &&
            (named === undefined ||
              row.connectProofKeyThumbprint === named.connectProofKeyThumbprint),
        )
        .map((row) => row.connectProofKeyThumbprint);
      if (proofKeyThumbprints.length > 0) return { clientId, proofKeyThumbprints };
    }
    return undefined;
  });

  const tellPhone = Effect.fn("OwnerNotifications.tellPhone")(
    function* (id: string, title: string, text: string) {
      const broker = yield* Ref.get(phones);
      if (Option.isNone(broker)) return "unavailable" as const;
      const phone = yield* trustedPhone(broker.value);
      if (phone === undefined) return "unavailable" as const;
      const receipt = yield* broker.value.invoke({
        clientId: phone.clientId,
        proofKeyThumbprints: phone.proofKeyThumbprints,
        method: "notify",
        params: { action: "post", id, title, text, channel: "alerts", page: "t3:/" },
        timeoutMs: PHONE_TIMEOUT_MS,
      });
      return isPosted(receipt) ? ("posted" as const) : ("failed" as const);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not notify the owner's phone", { cause }).pipe(
        Effect.as("failed" as const),
      ),
    ),
  );

  /** The owner cannot open a subagent's thread from the list, so its nearest listed parent speaks for it. */
  const visibleThread = Effect.fn("OwnerNotifications.visibleThread")(function* (
    threadId: ThreadId,
  ) {
    const asked = yield* threads.getThreadShell(threadId);
    let shell = asked;
    for (let hop = 0; hop < MAX_PARENT_HOPS; hop += 1) {
      if (shell === null || isListedThreadLineage(shell.lineage)) break;
      const parentId = shell.lineage.parentThreadId;
      const parent = parentId === null ? null : yield* threads.getThreadShell(parentId);
      if (parent === null || parent.deletedAt !== null) break;
      shell = parent;
    }
    return { asked, shown: shell };
  });

  const notify = Effect.fn("OwnerNotifications.notify")(function* (input: OwnerNotification) {
    const hash = Hex.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(input.id)).pipe(Effect.orDie),
    );
    const commandId = CommandId.make(`command:owner-notice:${hash}`);
    return yield* locks.withLock(
      hash,
      Effect.gen(function* () {
        const { asked, shown } = yield* visibleThread(input.threadId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not find the thread of an owner notice", { cause }).pipe(
              Effect.as({ asked: null, shown: null }),
            ),
          ),
        );
        const threadId = shown?.id ?? input.threadId;
        const earlier = yield* receipts
          .getByCommandId(commandId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.exists(earlier, ({ status }) => status === "accepted")) {
          return { inApp: "recorded", threadId } satisfies OwnerNotificationResult;
        }
        const title = bounded(input.title, OWNER_NOTIFICATION_MAX_TITLE_LENGTH, "T3 Code");
        const about =
          asked === null || asked.id === threadId
            ? ""
            : `From the child thread "${bounded(asked.title, 80, "Untitled")}". `;
        const text = bounded(`${about}${input.text}`, OWNER_NOTIFICATION_MAX_TEXT_LENGTH, title);
        // The thread's record comes last and marks the id as told. A stop in between posts to the
        // phone again, where the same id replaces the earlier notification.
        const phone =
          input.phone === "suppress"
            ? undefined
            : yield* tellPhone(`t3-owner-${hash.slice(0, 40)}`, title, text);
        const inApp = yield* threads
          .dispatch({
            type: "owner_notice.record",
            commandId,
            threadId,
            noticeId: hash,
            title,
            text,
          })
          .pipe(
            Effect.as("recorded" as const),
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not record an owner notice", { threadId, cause }).pipe(
                Effect.as("failed" as const),
              ),
            ),
          );
        return {
          ...(phone === undefined ? {} : { phone }),
          inApp,
          threadId,
        } satisfies OwnerNotificationResult;
      }),
    );
  });

  const attachPhones = Effect.fn("OwnerNotifications.attachPhones")(function* (
    broker: PhoneBridgeBroker.PhoneBridgeBroker["Service"],
  ) {
    yield* Ref.set(phones, Option.some(broker));
  });

  return OwnerNotifications.of({ notify, attachPhones });
});

export const layer = Layer.effect(OwnerNotifications, make);

/** Joins the one broker to the runtime below it. */
export const layerPhones = Layer.effectDiscard(
  Effect.gen(function* () {
    const notifications = yield* OwnerNotifications;
    yield* notifications.attachPhones(yield* PhoneBridgeBroker.PhoneBridgeBroker);
  }),
);
