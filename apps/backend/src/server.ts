import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  MAX_FRAME_BYTES,
  verifyToken,
  type BackendStatus,
  type HealthResponse,
} from '@guineaipig/protocol';
import type { Config } from './config.js';
import { ConversationStore } from './history.js';
import { DailyBudget, RateLimiter } from './limits.js';
import type { Logger } from './logger.js';
import type { Providers } from './providers/types.js';
import { Session, type Transport } from './session.js';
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

export type Route = 'ws' | 'healthz' | 'status' | 'root' | undefined;

/**
 * Cesta → obsluha. Rozhoduje poslední segment cesty, takže stejný server funguje na
 * `/ws` (Railway, lokálně) i za přepisem na Vercelu (`/api/ws`, případně `?route=…`).
 */
export function resolveRoute(url: string | undefined): Route {
  const parsed = new URL(url ?? '/', 'http://backend.invalid');
  const named = parsed.searchParams.get('route');
  const segment = parsed.pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  const name = named ?? (segment === '' ? 'root' : segment);
  return name === 'ws' || name === 'healthz' || name === 'status' || name === 'root'
    ? name
    : undefined;
}

export interface ServerDeps {
  config: Config;
  providers: Providers;
  logger: Logger;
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
 * `/status` jen s tokenem `admin` (PROTOCOL.md 7 a 9). Bez tajemství je autentizace vypnutá
 * jako u WebSocketu (jen lokální mock; nasazený backend tajemství mít musí).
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
export function createBackend({ config, providers, logger }: ServerDeps): Backend {
  const sessions = new Set<Session>();
  const history = new ConversationStore(config.historyTtlMs, config.historyMaxTurns);
  const rateLimiter = new RateLimiter(config.limits.maxExchangesPerMinute, 60_000);
  const dailyBudget = new DailyBudget(config.dailyExchangeLimit);
  const stats = new UsageStats();
  const startedAt = Date.now();
  const uptimeS = () => Math.round((Date.now() - startedAt) / 1000);

  async function handleStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!(await authorizeAdmin(req.headers.authorization, config.tokenSecret))) {
      sendJson(res, 401, { error: 'admin token required' }, { 'www-authenticate': 'Bearer' });
      return;
    }
    const body: BackendStatus = {
      mode: providers.mode,
      version: SERVER_VERSION,
      uptimeS: uptimeS(),
      authRequired: config.tokenSecret !== undefined,
      limits: { ...config.limits },
      dailyExchangeLimit: config.dailyExchangeLimit,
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
      handleStatus(req, res).catch((error: unknown) => {
        logger.error('status_failed', { error: String(error) });
        if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      });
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
      replyMaxChars: config.ai.replyMaxChars,
      stats,
      connection: config.connection,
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
