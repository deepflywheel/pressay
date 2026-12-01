import type { OnboardingSurveyAnswer, OnboardingSurveyQuestion } from '@pressay/contracts';

import { getPool } from '../platform/db/database.js';

/** Column. Column names are only taken from this closed table; no strings from requests will be included in the SQL. */
const ANSWER_COLUMN: Record<OnboardingSurveyQuestion, 'source' | 'role' | 'industry'> = {
  source: 'source',
  role: 'role',
  industry: 'industry',
};

/** Other optional descriptions appear only with `other` (=onboarding survey API); the routing rejects inappropriate requests accordingly. */
export function otherTextMatchesAnswer(answer: OnboardingSurveyAnswer): boolean {
  return answer.otherText === undefined || answer.answer === 'other';
}

/**
 * Guide Questionnaire: Write each question on a separate line for each account.
 *
 * Guide each page to "continue" and submit only the answers for this page, so only the columns asked about are filled in.
 * Close the window, answer the subsequent questions another day, and you won't empty the questions you've already answered.
 * Self-filled instructions and answers are written together: If you change the answer to another option, the old instructions will be cleared.
 */
export const onboardingSurveyRepository = {
  async answer(
    userId: string,
    answer: OnboardingSurveyAnswer,
    now: Date = new Date(),
  ): Promise<void> {
    const column = ANSWER_COLUMN[answer.question];
    await getPool().query(
      `INSERT INTO onboarding_surveys (user_id, ${column}, ${column}_other, platform, locale, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET
         ${column} = EXCLUDED.${column},
         ${column}_other = EXCLUDED.${column}_other,
         platform = EXCLUDED.platform,
         locale = EXCLUDED.locale,
         updated_at = EXCLUDED.updated_at`,
      [userId, answer.answer, answer.otherText ?? null, answer.platform, answer.locale, now],
    );
  },
};
