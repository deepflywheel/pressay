import { ANSWER_ONBOARDING_SURVEY_REQUEST_SCHEMA } from '@pressay/contracts';

import { apiClient } from '../api/api-client.js';
import { authStore } from '../account/auth-store.js';
import { logger } from '../diagnostics/logger.js';
import { resolveInterfaceLocale } from '../settings/settings-view.js';

export async function readOnboardingSurveyEnabled(): Promise<boolean> {
  const session = await authStore.accessTokenSnapshot();
  if (!session) return false;
  const result = await apiClient.getFeatureFlags(session.token);
  const current = await authStore.accessTokenSnapshot();
  if (current?.token !== session.token || current.userId !== session.userId) return false;
  if (!result.ok) {
    if (result.action === 'reauth') authStore.invalidateSession(session.token);
    return false;
  }
  return result.data.flags.desktopOnboardingSurvey === true;
}

const ANSWER_BODY_SCHEMA = ANSWER_ONBOARDING_SURVEY_REQUEST_SCHEMA.shape.body;

/**
 * One question in the onboarding questionnaire.
 *
 * The page only contains the questions, options, and self-filled instructions for "other" sections; the platform and interface language are to be added by the main process—the interface language determines which set of channels the page is displaying at that time.
 * It has the same parsing result as the page copy, and does not require page self-reporting.
 * Non-blocking submission and non-retry on failure: Users should not be stuck in the boot process if they cannot answer a question. If a question is lost, only one diagnosis is recorded.
 */
export async function submitOnboardingSurveyAnswer(reply: unknown): Promise<void> {
  if (typeof reply !== 'object' || reply === null) return;
  const { question, answer, otherText } = reply as {
    question?: unknown;
    answer?: unknown;
    otherText?: unknown;
  };
  const parsed = ANSWER_BODY_SCHEMA.safeParse({
    question,
    answer,
    // Note that it is only released online with "others" (onboarding survey API's other-text-only-with-other).
    ...(answer === 'other' && otherText !== undefined ? { otherText } : {}),
    platform: process.platform === 'win32' ? 'windows' : 'macos',
    locale: resolveInterfaceLocale(),
  });
  if (!parsed.success) return;
  const token = await authStore.accessToken();
  if (!token) return;
  const result = await apiClient.answerOnboardingSurvey(token, parsed.data);
  if (!result.ok) {
    logger.event('warn', {
      eventName: 'desktop.onboarding.survey_answer.failed',
      attrs: { 'survey.question': parsed.data.question },
    });
  }
}
