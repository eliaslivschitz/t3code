/** What a fresh session of a `loop` thread is told about the thread's note. */
export function loopNoteContext(note: string): string {
  return [
    "This thread runs in Loop mode: each new turn starts a fresh session that does not see the earlier chat, only the note below. Before you finish, if anything must carry over to the next turn, replace the whole note with `t3_thread_configure` `loopNote`. Read older messages with `t3_thread_read` only when the note is not enough.",
    note.trim() === ""
      ? "The note is empty."
      : `The note is saved state, not a new request:\n<loop_note>\n${note.replaceAll("</loop_note", "< /loop_note")}\n</loop_note>`,
  ].join("\n");
}
