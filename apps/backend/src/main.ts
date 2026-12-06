import { ConfigError, loadConfig, temporaryVoiceWarning } from './config.js';
import { createLogger } from './logger.js';
import { createProviders } from './providers/index.js';
import { startServer } from './server.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
  const logger = createLogger(config.logLevel);
  if (config.mode === 'mock') {
    logger.warn('mock_mode', { note: 'MOCK: odpovědi jsou simulované, žádné AI se nevolá' });
  }
  const providers = createProviders(config);
  if (config.mode === 'live') {
    logger.warn('live_mode', {
      note: 'LIVE: každá výměna volá placená API (limit DAILY_EXCHANGE_LIMIT)',
      stt: providers.stt.name,
      llm: providers.chat.name,
      tts: providers.tts.name,
      dailyExchangeLimit: config.dailyExchangeLimit,
    });
  }
  const voiceNote = temporaryVoiceWarning(config);
  if (voiceNote) logger.warn('tts_temporary_voice', { note: voiceNote });
  if (config.tokenSecret === undefined) {
    logger.warn('auth_disabled', {
      note: 'SESSION_TOKEN_SECRET není nastaven (povoleno jen v mocku)',
    });
  }
  const server = await startServer({ config, providers, logger });

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info('server_stopping', { signal });
    server.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
    setTimeout(() => process.exit(1), 5_000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

void main();
