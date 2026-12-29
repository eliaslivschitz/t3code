import { WhatsAppSyncChatsResult } from "@t3tools/contracts/whatsapp";
import * as Schema from "effect/Schema";

export type ChatDelta = typeof WhatsAppSyncChatsResult.Type;
export type ChatCheckpoint = Pick<ChatDelta, "cursor" | "upsert">;
export const decodeCheckpoint = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      cursor: WhatsAppSyncChatsResult.fields.cursor,
      upsert: WhatsAppSyncChatsResult.fields.upsert,
    }),
  ),
);

export function createCheckpointSync(storage: {
  read(): Promise<ChatCheckpoint | null>;
  save(snapshot: ChatCheckpoint): Promise<void>;
  clear(): Promise<void>;
}) {
  let snapshot: ChatCheckpoint | null = null;
  return async (
    requestedCursor: string | undefined,
    readLive: (cursor?: string) => Promise<ChatDelta>,
  ) => {
    const previous = snapshot ?? (await storage.read().catch(() => null));
    const base = !requestedCursor || requestedCursor === previous?.cursor ? previous : null;
    let delta: ChatDelta;
    try {
      delta = await readLive(base?.cursor);
      if (!delta.reset && !base) throw new Error("Missing WhatsApp sync baseline");
    } catch (error) {
      snapshot = null;
      await storage.clear().catch(() => undefined);
      throw error;
    }
    if (
      base &&
      !delta.reset &&
      delta.cursor === base.cursor &&
      !delta.removed.length &&
      !delta.upsert.length
    ) {
      snapshot = base;
    } else {
      const rows = new Map((delta.reset ? [] : (base?.upsert ?? [])).map((row) => [row.id, row]));
      for (const id of delta.removed) rows.delete(id);
      for (const row of delta.upsert) rows.set(row.id, row);
      snapshot = { cursor: delta.cursor, upsert: [...rows.values()] };
      await storage.save(snapshot).catch(() => undefined);
    }
    return !requestedCursor || delta.reset || !base
      ? { ...snapshot, reset: true, removed: [] }
      : delta;
  };
}
