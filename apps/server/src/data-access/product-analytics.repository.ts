import { withTransaction } from '../platform/db/database.js';

/** PostgreSQL supports UTC calendar operations; it first consolidates the complete observation period and then reclaims resources, ensuring a complete atomic commit during maintenance. */
export const productAnalyticsRepository = {
  async maintain(at?: Date): Promise<void> {
    await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(740004, 2)');
      const now =
        at ?? (await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now;
      // Explicitly bind to UTC, without relying on the caller's or database server's time zone configuration.
      await client.query("SET LOCAL TIME ZONE 'UTC'");
      await client.query(
        `WITH bounds AS (
           SELECT started_at AS lower_bound
           FROM product_analytics_state WHERE id = 1
         ), months AS (
           SELECT month_start FROM bounds,
             generate_series(date_trunc('month', lower_bound),
               date_trunc('month', $1::timestamptz) - interval '1 month', interval '1 month') AS month_start
           WHERE month_start >= lower_bound
         )
         INSERT INTO product_active_months (month_start, active_users)
         SELECT m.month_start, count(DISTINCT a.user_id)::integer
         FROM months m LEFT JOIN product_active_days a
           ON a.active_day >= m.month_start AND a.active_day < m.month_start + interval '1 month'
         WHERE NOT EXISTS (SELECT 1 FROM product_active_months saved WHERE saved.month_start = m.month_start)
         GROUP BY m.month_start ON CONFLICT (month_start) DO NOTHING`,
        [now],
      );
      await client.query(
        `WITH registrations AS (
           SELECT u.id, date_trunc('day', u.created_at) AS registered_day,
             date_trunc('week', u.created_at) AS week_start
           FROM users u CROSS JOIN product_analytics_state state
           WHERE state.id = 1
             AND date_trunc('week', u.created_at) >= state.started_at
             AND date_trunc('week', u.created_at) + interval '37 days' <= date_trunc('day', $1::timestamptz)
         )
         INSERT INTO product_retention_weeks (week_start, registered_users, d1_users, d7_users, d30_users)
         SELECT r.week_start, count(DISTINCT r.id)::integer,
           count(DISTINCT r.id) FILTER (WHERE a.active_day = r.registered_day + interval '1 day')::integer,
           count(DISTINCT r.id) FILTER (WHERE a.active_day = r.registered_day + interval '7 days')::integer,
           count(DISTINCT r.id) FILTER (WHERE a.active_day = r.registered_day + interval '30 days')::integer
         FROM registrations r LEFT JOIN product_active_days a ON a.user_id = r.id
           AND a.active_day IN (r.registered_day + interval '1 day',
             r.registered_day + interval '7 days', r.registered_day + interval '30 days')
         WHERE NOT EXISTS (SELECT 1 FROM product_retention_weeks saved WHERE saved.week_start = r.week_start)
         GROUP BY r.week_start ON CONFLICT (week_start) DO NOTHING`,
        [now],
      );
      await client.query(
        `DELETE FROM client_events WHERE name <> 'first_run' AND created_at < $1::timestamptz - interval '60 days'`,
        [now],
      );
      await client.query(
        `DELETE FROM speech_run_timings WHERE created_at < $1::timestamptz - interval '60 days'`,
        [now],
      );
      await client.query(
        `DELETE FROM product_active_days WHERE active_day < date_trunc('day', $1::timestamptz) - interval '13 months'`,
        [now],
      );
    });
  },
};
