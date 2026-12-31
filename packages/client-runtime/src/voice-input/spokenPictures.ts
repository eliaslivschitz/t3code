/** A pessimistic pace, so a word said just before the picture is not moved behind it. */
const MILLIS_PER_WORD = 400;
const HISTORY = 100;

const wordsOf = (text: string) => text.match(/\S+/g) ?? [];

type Mark = {
  readonly atMillis: number;
  readonly edge: "tap" | "hold" | "release";
  readonly reference: string;
  /** How many words were said before it, once that is known. */
  word: number | null;
};

/**
 * Puts pictures between the words that were said around them. A tap leaves its reference where it
 * was taken. A hold also encloses the words said meanwhile: `reference (these words)`.
 * All times are positions in the recording, so pauses and late transcripts change nothing.
 */
export class SpokenPictures {
  private marks: Mark[] = [];
  /** The marks a finished recording was cut at. One that arrives later must not shift them. */
  private cut: Mark[] = [];
  /** A hold encloses nothing until a word follows it. */
  private hold: "none" | "empty" | "open" = "none";
  private fixedWords = 0;
  private writtenWords = 0;
  private heard: Array<{ readonly atMillis: number; readonly words: number }> = [];

  get waiting(): boolean {
    return this.marks.length + this.cut.length > 0 || this.hold !== "none";
  }

  add(input: {
    readonly reference: string;
    readonly atMillis: number;
    readonly held: boolean;
  }): void {
    this.insert({
      atMillis: Math.max(0, input.atMillis),
      edge: input.held ? "hold" : "tap",
      reference: input.reference,
      word: null,
    });
  }

  release(reference: string, atMillis: number): void {
    const start = [...this.cut, ...this.marks].find((mark) => mark.reference === reference);
    if (!start && this.hold === "none") return;
    this.insert({
      atMillis: Math.max(start?.atMillis ?? 0, atMillis),
      edge: "release",
      reference,
      word: null,
    });
  }

  /** The user took this picture out of the draft before its words came. */
  drop(reference: string): void {
    const waits = [...this.cut, ...this.marks].find((mark) => mark.reference === reference);
    if (!waits || waits.edge === "release") return;
    this.cut = this.cut.filter((mark) => mark.reference !== reference);
    this.marks = this.marks.filter((mark) => mark.reference !== reference);
  }

  private insert(mark: Mark): void {
    const after = this.marks.findIndex((other) => other.atMillis > mark.atMillis);
    this.marks.splice(after === -1 ? this.marks.length : after, 0, mark);
  }

  /** Live words: `heardMillis` is how much of the recording this update answers. */
  hear(update: { readonly add: string; readonly tentative: string }, heardMillis: number): void {
    this.fixedWords += wordsOf(update.add).length;
    const said = this.fixedWords + wordsOf(update.tentative).length;
    let previous = 0;
    for (const mark of this.marks) {
      if (mark.word === null) {
        if (mark.atMillis > heardMillis) break;
        const before = this.heard.findLast((entry) => entry.atMillis < mark.atMillis)?.words ?? 0;
        // Silence before the new words would put the mark behind them, so count back from now.
        const since = Math.floor((heardMillis - mark.atMillis) / MILLIS_PER_WORD);
        mark.word = Math.max(before, said - since);
      }
      // A phrase can end with fewer words than it first seemed to have.
      mark.word = Math.max(previous, Math.min(mark.word, said));
      previous = mark.word;
    }
    this.heard.push({ atMillis: heardMillis, words: said });
    if (this.heard.length > HISTORY) this.heard.shift();
  }

  /** The final words of an update, with the pictures that belong between them. */
  write(add: string): string {
    if (this.marks.length === 0 && this.hold === "none") {
      this.writtenWords += wordsOf(add).length;
      return add;
    }
    const words = wordsOf(add);
    const ends = [0, ...[...add.matchAll(/\S+/g)].map((word) => word.index + word[0].length)];
    // Slices, so the line breaks between the words stay.
    const part = (from: number, to: number) => add.slice(ends[from], ends[to]);
    let out = "";
    let used = 0;
    while (this.marks[0]?.word != null && this.marks[0].word <= this.writtenWords + words.length) {
      const mark = this.marks.shift()!;
      const upTo = Math.max(used, mark.word! - this.writtenWords);
      out = this.place(this.say(out, part(used, upTo)), mark);
      used = upTo;
    }
    this.writtenWords += words.length;
    return this.say(out, part(used, words.length));
  }

  /** The last words, and every picture that is still without a place. */
  end(add: string): string {
    let out = this.write(add);
    for (const mark of [...this.cut.splice(0), ...this.marks.splice(0)])
      out = this.place(out, mark);
    if (this.hold === "open") out += ")";
    this.hold = "none";
    return out;
  }

  /** Where to cut a finished recording, so that `join` can put the pictures between the parts. */
  cuts(): ReadonlyArray<number> {
    this.cut = [...this.cut, ...this.marks.splice(0)];
    return this.cut.map(({ atMillis }) => atMillis);
  }

  /** `parts` is the text between the `cuts` they were made with, one more than there are cuts. */
  join(parts: ReadonlyArray<string>): string {
    const out = this.cut
      .splice(0, parts.length - 1)
      .reduce((text, mark, index) => this.place(this.say(text, parts[index]!), mark), "");
    return this.end(this.say(out, parts.at(-1) ?? ""));
  }

  private say(out: string, words: string): string {
    const text = words.trim();
    if (!text) return out;
    const opened = this.hold === "empty";
    if (opened) this.hold = "open";
    const gap = /^\s*\n/.test(words) ? "\n" : " ";
    return `${out}${out ? gap : ""}${opened ? "(" : ""}${text}`;
  }

  private place(out: string, mark: Mark): string {
    if (mark.edge === "release") {
      const closed = this.hold === "open" ? `${out})` : out;
      this.hold = "none";
      return closed;
    }
    if (mark.edge === "hold") this.hold = "empty";
    return `${out}${out ? " " : ""}${mark.reference}`;
  }
}
