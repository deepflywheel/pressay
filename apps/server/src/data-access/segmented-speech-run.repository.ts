import { getPool } from '../platform/db/database.js';

interface State {
  stopped_at: Date;
  tail_started_at: Date | null;
}

export const segmentedSpeechRunRepository = {
  async stop(userId: string, runId: string, receivedAt: number): Promise<number> {
    const { rows } = await getPool().query<State>(
      `INSERT INTO segmented_speech_runs (user_id, run_id, stopped_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, run_id) DO UPDATE SET stopped_at = segmented_speech_runs.stopped_at
       RETURNING stopped_at`,
      [userId, runId, new Date(receivedAt)],
    );
    return rows[0]!.stopped_at.getTime();
  },

  async startTail(userId: string, runId: string): Promise<number> {
    const { rows } = await getPool().query<State>(
      `UPDATE segmented_speech_runs SET tail_started_at = COALESCE(tail_started_at, clock_timestamp())
       WHERE user_id = $1 AND run_id = $2 RETURNING tail_started_at`,
      [userId, runId],
    );
    return rows[0]!.tail_started_at!.getTime();
  },

  async clearExpired(): Promise<void> {
    await getPool().query(
      "DELETE FROM segmented_speech_runs WHERE stopped_at < NOW() - INTERVAL '1 day'",
    );
  },
};
