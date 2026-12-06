/**
 * Vstup pro Vercel Functions (`api/ws.js`): stejný backend jako `main.ts`, jen bez `listen`.
 * Vercel podle dokumentace přijme `http.Server` jako výchozí export a WebSockety obslouží
 * knihovna `ws` (vyžaduje Fluid compute). Spojení končí s maximální délkou běhu funkce,
 * proto jsou tu ve výchozím stavu úsporný režim a obnova spojení (config.ts).
 */
import { loadConfig, temporaryVoiceWarning } from './config.js';
import { createLogger } from './logger.js';
import { createProviders } from './providers/index.js';
import { createBackend } from './server.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const providers = createProviders(config);
logger.info('vercel_function_start', {
  mode: providers.mode,
  authRequired: config.tokenSecret !== undefined,
  idleDisconnectMs: config.connection.idleDisconnectMs,
  maxConnectionMs: config.connection.maxConnectionMs,
});
const voiceNote = temporaryVoiceWarning(config);
if (voiceNote) logger.warn('tts_temporary_voice', { note: voiceNote });

export default createBackend({ config, providers, logger }).http;
