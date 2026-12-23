import type { Metadata } from 'next';
import type {
  BackendStatus,
  DevicesStatus,
  FirmwareStatus,
  HealthResponse,
  LatencyMetric,
  LatencySummary,
} from '@guineaipig/protocol';
import { Devices } from '@/components/Devices';
import { DeviceSetup } from '@/components/DeviceSetup';
import { FirmwareUpdates } from '@/components/FirmwareUpdates';
import { adminStatusHeaders, backendHttpBase, DEFAULT_BACKEND_WS_URL } from '@/lib/web-config';

export const metadata: Metadata = { title: 'Administrace' };
export const dynamic = 'force-dynamic';

type Fetched<T> = { data?: T; error?: string; ms: number };

async function fetchJson<T>(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 3000,
): Promise<Fetched<T>> {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { error: `HTTP ${res.status}`, ms: Date.now() - started };
    return { data: (await res.json()) as T, ms: Date.now() - started };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ms: Date.now() - started,
    };
  }
}

const LATENCY_LABELS: Record<LatencyMetric, string> = {
  totalMs: 'Celkem (konec promluvy → konec odpovědi)',
  firstAudioMs: 'První audio odpovědi',
  sttMs: 'Přepis (STT)',
  llmMs: 'Odpověď (LLM)',
  ttsMs: 'Hlas (TTS)',
};

const s = (ms: number) => `${(ms / 1000).toLocaleString('cs-CZ')} s`;
const yesNo = (v: boolean) => (v ? 'ano' : 'ne');

function LatencyRow({ label, value }: { label: string; value: LatencySummary | undefined }) {
  return (
    <tr>
      <td>{label}</td>
      <td>{value ? `${value.p50} ms` : '–'}</td>
      <td>{value ? `${value.p90} ms` : '–'}</td>
      <td>{value ? `${value.max} ms` : '–'}</td>
    </tr>
  );
}

function Usage({ status, names }: { status: BackendStatus; names: Record<string, string> }) {
  const { today, limits } = status;
  const percent = Math.round((today.budgetUsed / status.dailyExchangeLimit) * 100);
  const errors = Object.entries(today.errorsByCode);
  return (
    <>
      <section className="card">
        <h2>Dnes ({today.date}, UTC)</h2>
        <dl className="facts">
          <dt>Denní limit výměn</dt>
          <dd data-testid="budget">
            {today.budgetUsed} / {status.dailyExchangeLimit} ({percent} %)
          </dd>
          <dt>Dokončené</dt>
          <dd>
            {today.completed} <span className="muted">(z toho příkazy {today.commands})</span>
          </dd>
          <dt>Zrušené</dt>
          <dd>{today.cancelled}</dd>
          <dt>Chyby</dt>
          <dd>
            {today.errors}
            {errors.length > 0 && (
              <span className="muted">
                {' '}
                ({errors.map(([code, n]) => `${code} ${n}`).join(', ')})
              </span>
            )}
          </dd>
          <dt>Audio dovnitř / ven</dt>
          <dd>
            {today.audioInS} s / {today.audioOutS} s
          </dd>
        </dl>
        <p className="muted">Počítá se jen v paměti backendu, restart čísla vynuluje.</p>
      </section>
      <section className="card">
        <h2>AI</h2>
        <dl className="facts">
          <dt>Přepis (STT)</dt>
          <dd>
            <code>{status.providers.stt}</code>
          </dd>
          <dt>Odpověď (LLM)</dt>
          <dd>
            <code>{status.providers.llm}</code>
          </dd>
          <dt>Hlas (TTS)</dt>
          <dd>
            <code>{status.providers.tts}</code>
          </dd>
        </dl>
        <p className="muted">
          Hlas a tempo jdou změnit pro každou hračku zvlášť v části Hračky. Výchozí hodnoty se mění
          proměnnými backendu <code>AI_MODE</code>, <code>STT_PROVIDER</code>,{' '}
          <code>TTS_PROVIDER</code>, <code>*_MODEL</code> a <code>TTS_VOICE</code>
          (docs/DEPLOYMENT.md). Bez <code>TTS_VOICE</code> mluví ElevenLabs dočasným hlasem Jessica,
          který končí 31. 12. 2026.
        </p>
      </section>
      <section className="card">
        <h2>Latence</h2>
        {status.latencySample === 0 ? (
          <p className="muted">Zatím žádná dokončená výměna.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Poslední výměny ({status.latencySample})</th>
                <th>p50</th>
                <th>p90</th>
                <th>max</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(LATENCY_LABELS) as LatencyMetric[]).map((metric) => (
                <LatencyRow
                  key={metric}
                  label={LATENCY_LABELS[metric]}
                  value={status.latency[metric]}
                />
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card">
        <h2>Limity</h2>
        <dl className="facts">
          <dt>Promluva</dt>
          <dd>
            {s(limits.minUtteranceMs)} až {s(limits.maxUtteranceMs)}
          </dd>
          <dt>Odpověď</dt>
          <dd>nejvýš {s(limits.maxResponseMs)}</dd>
          <dt>Zpracování</dt>
          <dd>timeout {s(limits.processingTimeoutMs)}</dd>
          <dt>Výměn za minutu</dt>
          <dd>{limits.maxExchangesPerMinute} na klienta</dd>
          <dt>Výměn za den</dt>
          <dd>{status.dailyExchangeLimit} celkem</dd>
          <dt>Úsporný režim</dt>
          <dd>
            {status.connection.idleDisconnectMs > 0
              ? `odpojit po ${s(status.connection.idleDisconnectMs)} bez výměny`
              : 'vypnutý'}
          </dd>
          <dt>Obnova spojení</dt>
          <dd>
            {status.connection.maxConnectionMs > 0
              ? `po ${s(status.connection.maxConnectionMs)}`
              : 'vypnutá'}
          </dd>
        </dl>
        <p className="muted">
          Mění se proměnnými prostředí backendu: <code>MAX_UTTERANCE_MS</code>,{' '}
          <code>MAX_RESPONSE_MS</code>, <code>MAX_EXCHANGES_PER_MINUTE</code>,{' '}
          <code>DAILY_EXCHANGE_LIMIT</code>, <code>IDLE_DISCONNECT_MS</code>,{' '}
          <code>MAX_CONNECTION_MS</code>.
        </p>
      </section>
      <section className="card">
        <h2>Klienti</h2>
        {status.clients.length === 0 ? (
          <p className="muted">Od startu backendu se nikdo nepřipojil.</p>
        ) : (
          <table className="table" data-testid="clients">
            <thead>
              <tr>
                <th>Klient</th>
                <th>Druh</th>
                <th>Verze</th>
                <th>Naposledy</th>
              </tr>
            </thead>
            <tbody>
              {status.clients.map((c) => (
                <tr key={c.id}>
                  <td>{names[c.id] ?? <code>{c.id}</code>}</td>
                  <td>{c.kind === 'device' ? 'zařízení' : 'simulátor'}</td>
                  <td>{c.version}</td>
                  <td>
                    {c.connected ? (
                      <span className="pill pill-connected">připojeno</span>
                    ) : (
                      new Date(c.lastSeenAt).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

export default async function AdminPage() {
  const wsUrl = process.env.BACKEND_WS_URL || DEFAULT_BACKEND_WS_URL;
  const base = backendHttpBase(wsUrl);
  const adminHeaders = await adminStatusHeaders(process.env);
  const [health, status, firmware, devices] = await Promise.all([
    fetchJson<HealthResponse>(`${base}/healthz`),
    fetchJson<BackendStatus>(`${base}/status`, adminHeaders),
    // Delší čas: databáze se po nečinnosti probouzí a seznam verzí je na GitHubu.
    fetchJson<FirmwareStatus>(`${base}/firmware`, adminHeaders, 15_000),
    fetchJson<DevicesStatus>(`${base}/devices`, adminHeaders, 15_000),
  ]);
  const h = health.data;
  const names = Object.fromEntries(
    (devices.data?.devices ?? []).flatMap(({ id, settings }) =>
      settings.label ? [[id, settings.label]] : [],
    ),
  );

  return (
    <div className="admin">
      <section className="card">
        <h1>Administrace</h1>
        <p className="muted">Nastavení hraček, verze firmwaru, stav backendu, spotřeba a limity.</p>
      </section>
      <section className="card">
        <h2>Backend</h2>
        <dl className="facts">
          <dt>Adresa</dt>
          <dd>{base}</dd>
          <dt>Stav</dt>
          <dd>
            {h ? (
              <span className="pill pill-connected">online</span>
            ) : (
              <span className="pill pill-failed">offline</span>
            )}{' '}
            <span className="muted">({health.ms} ms)</span>
          </dd>
          {health.error && (
            <>
              <dt>Chyba</dt>
              <dd className="error-text">{health.error}</dd>
            </>
          )}
          {h && (
            <>
              <dt>Režim</dt>
              <dd>
                <span className={`pill pill-mode-${h.mode}`}>{h.mode.toUpperCase()}</span>
              </dd>
              <dt>Verze</dt>
              <dd>{h.version}</dd>
              <dt>Běží</dt>
              <dd>{Math.round(h.uptimeS / 60)} min</dd>
              <dt>Otevřená spojení</dt>
              <dd>{h.sessions}</dd>
              <dt>Vyžaduje token</dt>
              <dd>{yesNo(h.authRequired)}</dd>
            </>
          )}
          {h && status.error && (
            <>
              <dt>Přehled /status</dt>
              <dd className="error-text">{status.error}</dd>
            </>
          )}
        </dl>
      </section>
      {devices.data ? (
        <Devices initial={devices.data} />
      ) : (
        h && (
          <section className="card">
            <h2>Hračky</h2>
            <p className="error-text">Přehled /devices: {devices.error}</p>
          </section>
        )
      )}
      {firmware.data ? (
        <FirmwareUpdates initial={firmware.data} names={names} />
      ) : (
        h && (
          <section className="card">
            <h2>Firmware</h2>
            <p className="error-text">Přehled /firmware: {firmware.error}</p>
          </section>
        )
      )}
      {status.data && <Usage status={status.data} names={names} />}
      <section className="card">
        <h2>Web</h2>
        <dl className="facts">
          <dt>Heslo k webu (WEB_ACCESS_PASSWORD)</dt>
          <dd>{yesNo(Boolean(process.env.WEB_ACCESS_PASSWORD))}</dd>
          <dt>Tajemství tokenů (SESSION_TOKEN_SECRET)</dt>
          <dd>{yesNo(Boolean(process.env.SESSION_TOKEN_SECRET))}</dd>
        </dl>
      </section>
      <DeviceSetup />
    </div>
  );
}
