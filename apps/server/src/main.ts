import { oauthRepository } from './data-access/oauth.repository.js';
import { createApp } from './app.js';
import { registerProductAnalytics } from './modules/product/analytics.js';
import { registerDictionaryCleanup } from './modules/dictionary/cleanup.js';
import { registerFeedbackCleanup } from './modules/feedback/route.js';
import { getServerEnv } from './config/env.js';
import { readServerEnvironment } from './config/environment-names.js';
import {
  getNumberedRefineRuntimes,
  NumberedLlmConfigError,
} from './integrations/llm/refine-provider.js';
import { sessionRepository } from './data-access/session.repository.js';
import { closeDatabase, initializeDatabase } from './platform/db/database.js';
import {
  drainSpeechFlowSessions,
  SPEECH_FLOW_SHUTDOWN_DRAIN_MS,
} from './modules/speech-runs/speech-flow-session.js';
import { flushServerDevlog, logServerEvent } from './platform/logger.js';
import {
  createPostgresStartupTarget,
  describeServerStartupFailure,
  getServerStartupCause,
  runServerStartupPhase,
  serverStartupDiagnosticAttributes,
  writeDevelopmentServerListeningDiagnostic,
  writeDevelopmentServerStartupDiagnostic,
} from './platform/startup-diagnostics.js';

async function main(): Promise<void> {
  // The sequence is deliberate: environment variables → database migration → application creation → monitoring.
  // Any failure in any step will cause immediate exit; no service should be provided with half-configured settings.
  const env = await runServerStartupPhase('configuration', { type: 'environment' }, getServerEnv);
  if (env.NODE_ENV === 'development') {
    if (!env.DF_SPEECH_SONIOX_API_KEY && !env.DF_SPEECH_BAILIAN_API_KEY) {
      process.stderr.write(
        '[Pressay Dev] 实时听写不可用。请在 .env.local 中配置 PRESSAY_SPEECH_SONIOX_API_KEY，并按 docs/deployment.md 加载该文件。\n',
      );
    }
    const textEnv = readServerEnvironment();
    if (
      (!textEnv.DF_LLM_PROVIDER || !textEnv.DF_LLM_MODEL) &&
      !getNumberedRefineRuntimes(textEnv)
    ) {
      process.stderr.write(
        '[Pressay Dev] 文本模型未配置。请参照 env/server/dev.env.example 配置至少一路文本模型。\n',
      );
    }
  }
  const databaseTarget = createPostgresStartupTarget(env.databaseUrl);
  await runServerStartupPhase('database', databaseTarget, initializeDatabase);
  await runServerStartupPhase('session_cleanup', databaseTarget, async () => {
    await sessionRepository.deleteExpired();
    await oauthRepository.deleteExpired();
  });

  const app = await runServerStartupPhase('application', { type: 'server_runtime' }, createApp);
  const oauthCleanup = setInterval(() => {
    void oauthRepository.deleteExpired().catch(() => undefined);
  }, 60_000);
  oauthCleanup.unref();
  app.addHook('onClose', async () => {
    clearInterval(oauthCleanup);
  });
  registerDictionaryCleanup(app);
  registerFeedbackCleanup(app);
  registerProductAnalytics(app);
  const listenerAddress = await runServerStartupPhase(
    'listener',
    { type: 'http_listener', port: env.PORT },
    () => app.listen({ port: env.PORT, host: env.HOST }),
  );
  writeDevelopmentServerListeningDiagnostic(listenerAddress, env.NODE_ENV);

  logServerEvent('info', {
    eventName: 'server.started',
    attrs: { port: env.PORT, host: env.HOST, mode: env.NODE_ENV },
  });

  // Shutdown means evacuation (see in-transit work rules): SIGTERM is an evacuation signal, and new handshakes are rejected first.
  // Ensure that the running process reaches the destination within the budget, then shut down the monitoring and database. The kill_timeout of PM2 is derived from the same budget.
  // Let's add another hard exit here to prevent SIGKILL being sent when the close operation gets stuck.
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logServerEvent('info', { eventName: 'server.shutdown_started', attrs: { signal } });
    setTimeout(() => process.exit(0), SPEECH_FLOW_SHUTDOWN_DRAIN_MS + 1_500).unref();
    await drainSpeechFlowSessions(SPEECH_FLOW_SHUTDOWN_DRAIN_MS);
    await app.close();
    await closeDatabase();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void main().catch(async (error: unknown) => {
  const diagnostic = describeServerStartupFailure(error);
  const cause = getServerStartupCause(error);
  if (cause instanceof NumberedLlmConfigError) {
    process.stderr.write(`[pressay-server] ${cause.message}\n`);
  }
  try {
    logServerEvent('error', {
      eventName: 'server.start_failed',
      attrs: serverStartupDiagnosticAttributes(diagnostic),
      error: cause,
    });
  } catch {
    // A diagnostic failure should not replace the original startup failure.
  }
  writeDevelopmentServerStartupDiagnostic(diagnostic);
  try {
    await flushServerDevlog();
  } catch {
    // Best-effort flush exits with a failure to start, even when unavailable.
  }
  process.exit(1);
});
