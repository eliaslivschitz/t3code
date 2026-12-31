import { quickDictationTime, SpokenPictures } from "@t3tools/client-runtime/voice-input";
import { mSource as m, msg } from "gt-react-native";

import type { DraftComposerImageAttachment } from "../../lib/composerImages";
import type { TakenPicture } from "./liveDuplexAudio";

export type DictationPicture = {
  readonly attachment: DraftComposerImageAttachment;
  /** How the text of the draft names it. */
  readonly reference: string;
};

/** Where the pictures of a dictation go. Drafts without one take no pictures. */
export type DictationPictureTarget = {
  readonly directory: () => string;
  readonly room: () => number;
  /** Into the draft at once, so that nothing which ends the app can lose it. */
  readonly add: (taken: TakenPicture) => DictationPicture;
  readonly has: (picture: DictationPicture) => boolean;
  /** Out of the draft if it is there, and off the disk. */
  readonly remove: (picture: DictationPicture) => void;
};

type Position = { readonly durationMillis: number; readonly paused?: boolean | undefined } | null;

/** The place of a moment in the recording. After its end, everything belongs behind the words. */
const positionOf = (atMillis: number, recording: Position) => {
  if (!recording) return Infinity;
  const since = recording.paused ? 0 : Date.now() - atMillis;
  return Math.max(0, recording.durationMillis - since);
};

/** The pictures taken during one dictation, until each has reached the draft. */
export class DictationPictures {
  readonly spoken = new SpokenPictures();
  private readonly target: DictationPictureTarget;
  private readonly taken = new Map<
    string,
    { readonly picture: DictationPicture; readonly fromMillis: number; toMillis?: number }
  >();
  private readonly landed = new Set<string>();

  constructor(target: DictationPictureTarget) {
    this.target = target;
  }

  get list(): ReadonlyArray<DictationPicture> {
    return [...this.taken.values()].map(({ picture }) => picture);
  }

  add(taken: TakenPicture, recording: Position): void {
    const picture = this.target.add(taken);
    const fromMillis = positionOf(taken.atMillis, recording);
    this.taken.set(taken.picture, { picture, fromMillis });
    this.spoken.add({ reference: picture.reference, atMillis: fromMillis, held: taken.held });
  }

  release(id: string, atMillis: number, recording: Position): void {
    const entry = this.taken.get(id);
    if (!entry) return;
    entry.toMillis = positionOf(atMillis, recording);
    this.spoken.release(entry.picture.reference, entry.toMillis);
  }

  /** One that the user took out of the draft does not come back with the words. */
  forgetRemoved(): void {
    for (const [id, { picture }] of this.taken) {
      if (this.landed.has(picture.reference) || this.target.has(picture)) continue;
      this.spoken.drop(picture.reference);
      this.taken.delete(id);
    }
  }

  /** The text names these now. */
  land(text: string): void {
    for (const { reference } of this.list) if (text.includes(reference)) this.landed.add(reference);
  }

  private missing() {
    return [...this.taken.values()].filter(({ picture }) => !this.landed.has(picture.reference));
  }

  /** The names of those that have no place among the words. */
  rest(): string {
    return this.missing()
      .map(({ picture }) => picture.reference)
      .join(" ");
  }

  /** The same for a recording that is sent as sound, so the reader can find the moment in it. */
  restWithTimes(): string {
    return this.missing()
      .map(({ picture, fromMillis, toMillis }) => {
        if (!Number.isFinite(fromMillis)) return picture.reference;
        const from = quickDictationTime(Math.floor(fromMillis / 1_000));
        const time =
          toMillis === undefined || !Number.isFinite(toMillis)
            ? from
            : `${from}–${quickDictationTime(Math.floor(toMillis / 1_000))}`;
        return `${picture.reference} ${m(msg`(at ${{ time }} in the recording)`)}`;
      })
      .join(" ");
  }

  /** The user threw the dictation away. */
  discard(): void {
    for (const picture of this.list) this.target.remove(picture);
  }
}
