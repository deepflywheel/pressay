import type {
  EnterpriseInquiry,
  EnterpriseInquiryInput,
  EnterpriseInquiriesQuery,
  EnterpriseInquiriesResponse,
} from '@pressay/contracts';
import { getPool, withTransaction } from '../platform/db/database.js';

const projection = `id, work_email AS "workEmail", company_name AS "companyName", company_size AS "companySize",
  expected_users AS "expectedUsers", job_title AS "jobTitle", message, locale, created_at AS "createdAt"`;

export async function createEnterpriseInquiry(
  input: EnterpriseInquiryInput,
): Promise<'accepted' | 'rate-limited' | 'conflict'> {
  return withTransaction(async (client) => {
    // Cross-process serialization of the count and insertion of the same mailbox; transaction rollback does not consume quota.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `enterprise:${input.workEmail}`,
    ]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.submissionId]);
    const existing = await client.query(
      `SELECT ${projection} FROM public.enterprise_inquiries WHERE id = $1`,
      [input.submissionId],
    );
    if (existing.rows.length) {
      const row = existing.rows[0];
      return Object.entries(input).every(
        ([key, value]) => key === 'submissionId' || row[key] === value,
      )
        ? 'accepted'
        : 'conflict';
    }
    const count = await client.query(
      `SELECT count(*) AS count FROM public.enterprise_inquiries
      WHERE work_email = $1 AND created_at > now() - interval '1 hour'`,
      [input.workEmail],
    );
    if (Number(count.rows[0]?.['count'] ?? 0) >= 5) return 'rate-limited';
    await client.query(
      `INSERT INTO public.enterprise_inquiries
      (id, work_email, company_name, company_size, expected_users, job_title, message, locale)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
      [
        input.submissionId,
        input.workEmail,
        input.companyName,
        input.companySize,
        input.expectedUsers,
        input.jobTitle,
        input.message,
        input.locale,
      ],
    );
    return 'accepted';
  });
}

export async function listEnterpriseInquiries(
  query: EnterpriseInquiriesQuery,
): Promise<EnterpriseInquiriesResponse> {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 30;
  const search = query.search ?? '';
  // strpos treats wildcards literally; parameters are not concatenated into the SQL statement.
  const where = `($1 = '' OR strpos(lower(work_email), lower($1)) > 0
    OR strpos(lower(company_name), lower($1)) > 0 OR strpos(lower(job_title), lower($1)) > 0
    OR strpos(lower(message), lower($1)) > 0)`;
  const result = await getPool().query(
    `WITH matching AS (
    SELECT ${projection} FROM public.enterprise_inquiries WHERE ${where}
  ) SELECT (SELECT count(*) FROM matching) AS total,
    COALESCE((SELECT json_agg(items) FROM (SELECT * FROM matching ORDER BY "createdAt" DESC, id DESC LIMIT $2 OFFSET $3) items), '[]') AS items`,
    [search, pageSize, (page - 1) * pageSize],
  );
  const totalItems = Number(result.rows[0]?.['total'] ?? 0);
  const items = (result.rows[0]?.['items'] ?? []) as EnterpriseInquiry[];
  return {
    items: items.map((item) => ({ ...item, createdAt: new Date(item.createdAt).toISOString() })),
    page,
    pageSize,
    totalItems,
  };
}
