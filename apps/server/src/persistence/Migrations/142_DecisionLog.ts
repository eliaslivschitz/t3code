import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS decision_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      asker TEXT NOT NULL,
      rule_id TEXT,
      trigger TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      state TEXT NOT NULL,
      questions_json TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      engine TEXT,
      model TEXT,
      outcome TEXT NOT NULL,
      detail TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_decision_log_thread ON decision_log (thread_id, id)
  `;
  // The stall watchdog kept its own verdicts, but not what it was told or asked.
  yield* sql`
    INSERT INTO decision_log
      (at, asker, trigger, thread_id, state, questions_json, answers_json, outcome, detail)
    SELECT at, 'stall_watchdog', COALESCE(trigger, ''), thread_id, '', '{}',
      json_object(
        'stalled', json_object('type', 'noul', 'noul', stalled, 'confidence', stalled),
        'action', json_object('type', 'choice', 'choice', action, 'confidence', confidence,
          'probabilities', json_object())
      ),
      -- What the watchdog noted next about this thread is what came of a decision to act.
      COALESCE((
        SELECT CASE WHEN later.kind = 'judge' THEN NULL ELSE later.outcome END
        FROM stall_watchdog_history AS later
        WHERE judged.outcome = 'stalled' AND later.thread_id = judged.thread_id
          AND later.id > judged.id
        ORDER BY later.id LIMIT 1
      ), outcome), ''
    FROM stall_watchdog_history AS judged
    WHERE kind = 'judge' AND thread_id IS NOT NULL
      AND stalled IS NOT NULL AND action IS NOT NULL AND confidence IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM decision_log)
    ORDER BY id
  `;
});
