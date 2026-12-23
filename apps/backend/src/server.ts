import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  FirmwareVersionSchema,
  MAX_FRAME_BYTES,
  verifyToken,
  type BackendStatus,
  type DeviceSettings,
  type DevicesStatus,
  type ExchangesStatus,
  type HealthResponse,
} from '@guineaipig/protocol';
import type { Config } from './config.js';
import { Database } from './database.js';
import { DeviceService, DeviceUpdateSchema, UnknownDeviceError } from './devices.js';
import { MemoryExchangeLog, PostgresExchangeLog, type ExchangeLog } from './exchanges.js';
import { FirmwareService, UnknownFirmwareError } from './firmware.js';
import { ConversationStore } from './history.js';
import { DailyBudget, RateLimiter } from './limits.js';
import type { Logger } from './logger.js';
import type { Providers } from './providers/types.js';
import { STATIONS } from './radio.js';
import { Session, type Transport } from './session.js';
import { MemorySettings, PostgresSettings, type SettingsStore } from './settings.js';
import {
  InvalidPersonaError,
  SharedService,
  SharedUpdateSchema,
  toCommonSettings,
} from './shared.js';
import { UsageStats } from './stats.js';
import { SERVER_VERSION } from './version.js';

export const WS_PATH = '/ws';

export interface Backend {
  readonly http: Server;
  readonly sessions: ReadonlySet<Session>;
  close(): Promise<void>;
}

export interface RunningServer extends Backend {
  readonly port: number;
}

const ROUTES = [
  'ws',
  'healthz',
  'status',
  'firmware',
  'devices',
  'shared',
  'exchanges',
  'root',
] as const;

export type Route = (typeof ROUTES)[number] | undefined;

/**
 * Cesta → obsluha. Rozhoduje poslední segment cesty, takže stejný server funguje na
 * `/ws` (Railway, lokálně) i za přepisem na Vercelu (`/api/ws`, případně `?route=…`).
 */
export function resolveRoute(url: string | undefined): Route {
  const parsed = new URL(url ?? '/', 'http://backend.invalid');
  const named = parsed.searchParams.get('route');
  const segment = parsed.pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  const name = named ?? (segment === '' ? 'root' : segment);
  return ROUTES.find((route) => route === name);
}

export interface ServerDeps {
  config: Config;
  providers: Providers;
  logger: Logger;
  /** Jen pro testy; jinak podle `config.databaseUrl`. */
  settings?: SettingsStore;
  /** Jen pro testy; jinak podle `config.databaseUrl`. */
  exchanges?: ExchangeLog;
  /** Jen pro testy; jinak nad `settings`. */
  firmware?: FirmwareService;
}

/** Popis osobnosti smí mít 5 000 znaků, s diakritikou až dvojnásobek bajtů. */
const MAX_BODY_BYTES = 20_000;
const VOICES_TIMEOUT_MS = 5_000;
/** Kolik posledních výměn dostane administrace. */
const EXCHANGES_LIMIT = 500;
const FirmwareApprovalSchema = z.object({ version: FirmwareVersionSchema.nullable() });

/** Tělo požadavku jako JSON; `undefined` = moc dlouhé nebo neplatné. */
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function wsTransport(ws: WebSocket): Transport {
  return {
    send: (data) => ws.send(data, { binary: typeof data !== 'string' }),
    close: (code, reason) => ws.close(code, reason),
    get isOpen() {
      return ws.readyState === ws.OPEN;
    },
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers = {}): void {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

/**
 * `/status`, `/firmware`, `/devices`, `/shared` a `/exchanges` jen s tokenem `admin` (PROTOCOL.md 7 a 9). Bez tajemství
 * je autentizace vypnutá jako u WebSocketu (jen lokální mock; nasazený backend tajemství mít musí).
 */
export async function authorizeAdmin(
  authorization: string | undefined,
  tokenSecret: string | undefined,
): Promise<boolean> {
  if (tokenSecret === undefined) return true;
  const match = /^Bearer (\S+)$/.exec(authorization ?? '');
  if (!match?.[1]) return false;
  const result = await verifyToken(match[1], tokenSecret);
  return result.ok && result.payload.kind === 'admin';
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/** HTTP + WebSocket server bez `listen` (na Vercelu ho spouští platforma). */
export function createBackend({ config, providers, logger, ...deps }: ServerDeps): Backend {
  const sessions = new Set<Session>();
  const history = new ConversationStore(config.historyTtlMs, config.historyMaxTurns);
  const stats = new UsageStats();
  const database = config.databaseUrl ? new Database(config.databaseUrl) : undefined;
  const settings =
    deps.settings ?? (database ? new PostgresSettings(database) : new MemorySettings());
  const exchanges =
    deps.exchanges ?? (database ? new PostgresExchangeLog(database) : new MemoryExchangeLog());
  const firmware = deps.firmware ?? new FirmwareService({ settings });
  const shared = new SharedService({
    settings,
    logger,
    limits: {
      dailyExchangeLimit: config.dailyExchangeLimit,
      maxExchangesPerMinute: config.limits.maxExchangesPerMinute,
    },
  });
  const rateLimiter = new RateLimiter(() => shared.values.maxExchangesPerMinute, 60_000);
  const dailyBudget = new DailyBudget(() => shared.values.dailyExchangeLimit);
  const devices = new DeviceService({ settings, seen: () => firmware.devices(), logger });
  const startedAt = Date.now();
  const uptimeS = () => Math.round((Date.now() - startedAt) / 1000);

  /** Obsluha jen pro správce: ověří token a chybu změní na HTTP 500. */
  function admin(
    req: IncomingMessage,
    res: ServerResponse,
    handle: () => void | Promise<void>,
  ): void {
    const run = async () => {
      if (!(await authorizeAdmin(req.headers.authorization, config.tokenSecret))) {
        sendJson(res, 401, { error: 'admin token required' }, { 'www-authenticate': 'Bearer' });
        return;
      }
      await handle();
    };
    run().catch((error: unknown) => {
      logger.error('admin_request_failed', { url: req.url, error: String(error) });
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    });
  }

  async function handleApproval(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = FirmwareApprovalSchema.safeParse(await readJson(req));
    if (!body.success) {
      sendJson(res, 400, { error: 'expected {"version": "x.y.z"} or {"version": null}' });
      return;
    }
    try {
      await firmware.approve(body.data.version);
    } catch (error) {
      if (!(error instanceof UnknownFirmwareError)) throw error;
      sendJson(res, 404, { error: error.message });
      return;
    }
    logger.info('firmware_approved', { version: body.data.version });
    sendJson(res, 200, await firmware.status());
  }

  async function devicesStatus(): Promise<DevicesStatus> {
    const [list, { personas }, voices] = await Promise.all([
      devices.list(),
      shared.status(),
      Promise.resolve(
        providers.tts.voices?.({ signal: AbortSignal.timeout(VOICES_TIMEOUT_MS) }) ?? [],
      ).then(
        (found) => ({ found, error: undefined }),
        (error: unknown) => ({
          found: [],
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    ]);
    return {
      storage: settings.storage,
      devices: list.map(({ device, settings: values }) => ({
        id: device.id,
        version: device.version,
        lastSeenAt: device.lastSeenAt,
        settings: values,
      })),
      options: {
        personas: personas.map(({ id, label }) => ({ id, label })),
        voices: voices.found.map(({ id, name, temporary }) => ({
          id,
          label: temporary ? `${name} (dočasný)` : name,
        })),
        stations: STATIONS.map(({ name }) => ({ id: name, label: name })),
        models: providers.models.options,
        fastMode: config.ai.llm.fastMode,
      },
      ...(voices.error !== undefined ? { voicesError: voices.error } : {}),
    };
  }

  /** Pole s modelem, který tenhle backend nenabízí. */
  function unknownModel(values: DeviceSettings): string | undefined {
    const { stt, llm, tts } = providers.models.options;
    const fields = { sttModel: stt, llmModel: llm, ttsModel: tts };
    return (Object.keys(fields) as Array<keyof typeof fields>).find((field) => {
      const id = values[field];
      return id !== undefined && !fields[field].choices.some((choice) => choice.id === id);
    });
  }

  async function handleDeviceUpdate(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = DeviceUpdateSchema.safeParse(await readJson(req));
    if (!body.success) {
      const issue = body.error.issues[0];
      sendJson(res, 400, { error: `${issue?.path.join('.') || 'body'}: ${issue?.message}` });
      return;
    }
    const wrong = unknownModel(body.data.settings);
    if (wrong) {
      sendJson(res, 400, { error: `settings.${wrong}: unknown model` });
      return;
    }
    try {
      await devices.save(body.data.id, body.data.settings);
    } catch (error) {
      if (!(error instanceof UnknownDeviceError)) throw error;
      sendJson(res, 404, { error: error.message });
      return;
    }
    // Jen názvy polí: jména hraček můžou být osobní.
    logger.info('device_settings_saved', {
      clientId: body.data.id,
      fields: Object.keys(body.data.settings),
    });
    sendJson(res, 200, await devicesStatus());
  }

  async function handleSharedUpdate(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = SharedUpdateSchema.safeParse(await readJson(req));
    if (!body.success) {
      sendJson(res, 400, { error: z.prettifyError(body.error).slice(0, 500) });
      return;
    }
    const update = body.data;
    try {
      if ('persona' in update) await shared.savePersona(update.persona);
      else if ('deletePersona' in update) await shared.deletePersona(update.deletePersona);
      else await shared.saveCommon(toCommonSettings(update.common));
    } catch (error) {
      if (!(error instanceof InvalidPersonaError)) throw error;
      sendJson(res, 400, { error: error.message });
      return;
    }
    logger.info('shared_settings_saved', { change: Object.keys(update)[0] });
    sendJson(res, 200, await shared.status());
  }

  async function handleStatus(res: ServerResponse): Promise<void> {
    await shared.load(); // limity změněné v administraci
    const { dailyExchangeLimit, maxExchangesPerMinute } = shared.values;
    const body: BackendStatus = {
      mode: providers.mode,
      version: SERVER_VERSION,
      uptimeS: uptimeS(),
      authRequired: config.tokenSecret !== undefined,
      limits: { ...config.limits, maxExchangesPerMinute },
      dailyExchangeLimit,
      connection: { ...config.connection },
      providers: { stt: providers.stt.name, llm: providers.chat.name, tts: providers.tts.name },
      ...stats.snapshot(dailyBudget.usedToday),
    };
    sendJson(res, 200, body);
  }

  const http = createHttpServer((req, res) => {
    const route = resolveRoute(req.url);
    if (req.method === 'GET' && route === 'healthz') {
      const body: HealthResponse = {
        status: 'ok',
        mode: providers.mode,
        version: SERVER_VERSION,
        uptimeS: uptimeS(),
        sessions: sessions.size,
        authRequired: config.tokenSecret !== undefined,
      };
      sendJson(res, 200, body);
      return;
    }
    if (req.method === 'GET' && route === 'status') {
      admin(req, res, () => handleStatus(res));
      return;
    }
    if (req.method === 'GET' && route === 'firmware') {
      admin(req, res, async () => sendJson(res, 200, await firmware.status()));
      return;
    }
    if (req.method === 'POST' && route === 'firmware') {
      admin(req, res, () => handleApproval(req, res));
      return;
    }
    if (req.method === 'GET' && route === 'devices') {
      admin(req, res, async () => sendJson(res, 200, await devicesStatus()));
      return;
    }
    if (req.method === 'GET' && route === 'shared') {
      admin(req, res, async () => sendJson(res, 200, await shared.status()));
      return;
    }
    if (req.method === 'POST' && route === 'shared') {
      admin(req, res, () => handleSharedUpdate(req, res));
      return;
    }
    if (req.method === 'GET' && route === 'exchanges') {
      admin(req, res, async () => {
        const body: ExchangesStatus = {
          storage: settings.storage,
          exchanges: await exchanges.list(EXCHANGES_LIMIT),
        };
        sendJson(res, 200, body);
      });
      return;
    }
    if (req.method === 'POST' && route === 'devices') {
      admin(req, res, () => handleDeviceUpdate(req, res));
      return;
    }
    if (req.method === 'GET' && route === 'root') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`GuineAIPig backend ${SERVER_VERSION} (${providers.mode}). WebSocket: ${WS_PATH}\n`);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found\n');
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (resolveRoute(req.url) !== 'ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    const origin = req.headers.origin;
    // Zařízení Origin neposílají; prohlížeče ano a musí být na seznamu (je-li nastaven).
    if (origin && config.allowedOrigins.length > 0 && !config.allowedOrigins.includes(origin)) {
      logger.warn('origin_rejected', { origin });
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => {
    const session = new Session(wsTransport(ws), {
      providers,
      limits: config.limits,
      tokenSecret: config.tokenSecret,
      history,
      rateLimiter,
      dailyBudget,
      logger,
      logTranscripts: config.logTranscripts,
      replyStreaming: config.ai.replyStreaming,
      stats,
      connection: config.connection,
      firmware,
      devices,
      shared,
      exchanges,
    });
    sessions.add(session);
    ws.on('message', (data, isBinary) => session.handleMessage(toBytes(data), isBinary));
    ws.on('close', () => {
      session.handleClose();
      sessions.delete(session);
    });
    ws.on('error', (error) =>
      logger.warn('ws_error', { sessionId: session.id, error: error.message }),
    );
  });

  return {
    http,
    sessions,
    async close() {
      for (const session of sessions) session.shutdown();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      });
    },
  };
}

export async function startServer(deps: ServerDeps): Promise<RunningServer> {
  const backend = createBackend(deps);
  const { config, providers, logger } = deps;
  await new Promise<void>((resolve) => backend.http.listen(config.port, config.host, resolve));
  const port = (backend.http.address() as AddressInfo).port;
  logger.info('server_listening', {
    port,
    mode: providers.mode,
    authRequired: config.tokenSecret !== undefined,
    version: SERVER_VERSION,
  });
  return { ...backend, port, close: () => backend.close() };
}
