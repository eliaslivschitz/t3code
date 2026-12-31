import * as Schema from "effect/Schema";

const KeptRecording = Schema.Struct({
  id: Schema.String,
  /** The draft the words belong to. */
  ownerKey: Schema.String,
  label: Schema.NullOr(Schema.String),
  uri: Schema.String,
  startedAt: Schema.Number,
  /** The words before this point are in the draft already. */
  fromMillis: Schema.Number,
  /** The cloud account whose draft it is, while that account is signed out. */
  signedOut: Schema.optionalKey(Schema.String),
});
export type KeptRecording = typeof KeptRecording.Type;

const decode = Schema.decodeUnknownSync(Schema.Array(KeptRecording));

type Entry = Omit<KeptRecording, "fromMillis" | "signedOut">;

/**
 * Recordings whose words did not reach their draft. A recording is written down when it starts, so
 * one that the app never got to finish is here the next time it opens. Nothing leaves this list by
 * itself: its words reach the draft, or the user deletes it.
 */
export function createKeptRecordings(storage: {
  readonly read: () => string | null;
  readonly write: (value: string) => void;
  readonly deleteFile: (uri: string) => void;
}) {
  const listeners = new Set<() => void>();
  const running = new Set<string>();
  let loaded: ReadonlyArray<KeptRecording> | undefined;
  let shown: ReadonlyArray<KeptRecording> = [];

  function entries() {
    if (loaded) return loaded;
    try {
      loaded = decode(JSON.parse(storage.read() ?? "[]"));
    } catch {
      loaded = [];
    }
    show();
    return loaded;
  }
  function show() {
    shown = loaded!.filter(({ id, signedOut }) => signedOut === undefined && !running.has(id));
  }
  function update(next: ReadonlyArray<KeptRecording>) {
    loaded = next;
    show();
    try {
      storage.write(JSON.stringify(next));
    } finally {
      for (const listener of listeners) listener();
    }
  }
  function drop(id: string) {
    const entry = entries().find((candidate) => candidate.id === id);
    if (!entry) return;
    running.delete(id);
    update(entries().filter((candidate) => candidate !== entry));
    try {
      storage.deleteFile(entry.uri);
    } catch {
      // The file can be gone already.
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Every recording that waits for the user. */
    list(): ReadonlyArray<KeptRecording> {
      entries();
      return shown;
    },
    /** Writes the recording down before the microphone opens. */
    begin(entry: Entry) {
      running.add(entry.id);
      update([...entries(), { ...entry, fromMillis: 0 }]);
    },
    /** Shows the recording to the user, because words from `fromMillis` on are not in the draft. */
    keep(id: string, fromMillis = 0) {
      running.delete(id);
      update(entries().map((entry) => (entry.id === id ? { ...entry, fromMillis } : entry)));
    },
    /** Hides it while its words are on their way to the draft. */
    use(id: string) {
      running.add(id);
      update(entries());
    },
    drop,
    /** The next account neither sees nor deletes these. They come back with their own account. */
    signOut(accountId: string, belongs: (ownerKey: string) => boolean) {
      if (!entries().some((entry) => entry.signedOut === undefined && belongs(entry.ownerKey)))
        return;
      update(
        entries().map((entry) =>
          entry.signedOut === undefined && belongs(entry.ownerKey)
            ? { ...entry, signedOut: accountId }
            : entry,
        ),
      );
    },
    signIn(accountId: string) {
      if (!entries().some((entry) => entry.signedOut === accountId)) return;
      update(
        entries().map(({ signedOut, ...entry }) =>
          signedOut === undefined || signedOut === accountId ? entry : { ...entry, signedOut },
        ),
      );
    },
    byId: (id: string) => entries().find((entry) => entry.id === id),
    byUri: (uri: string) => entries().find((entry) => entry.uri === uri),
  };
}
export type KeptRecordings = ReturnType<typeof createKeptRecordings>;
