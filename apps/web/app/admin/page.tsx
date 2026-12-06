import type { Metadata } from 'next';
import { backendHttpBase, DEFAULT_BACKEND_WS_URL } from '@/lib/web-config';

export const metadata: Metadata = { title: 'Administrace' };
export const dynamic = 'force-dynamic';

interface Health {
  status: string;
  mode: string;
  version: string;
  uptimeS: number;
  sessions: number;
  authRequired: boolean;
}

async function fetchHealth(base: string): Promise<{ health?: Health; error?: string; ms: number }> {
  const started = Date.now();
  try {
    const res = await fetch(`${base}/healthz`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { error: `HTTP ${res.status}`, ms: Date.now() - started };
    return { health: (await res.json()) as Health, ms: Date.now() - started };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ms: Date.now() - started,
    };
  }
}

export default async function AdminPage() {
  const wsUrl = process.env.BACKEND_WS_URL || DEFAULT_BACKEND_WS_URL;
  const base = backendHttpBase(wsUrl);
  const { health, error, ms } = await fetchHealth(base);
  const yesNo = (v: boolean) => (v ? 'ano' : 'ne');

  return (
    <div className="admin">
      <section className="card">
        <h1>Administrace</h1>
        <p className="muted">
          Fáze 1: jen stav backendu a konfigurace webu. Nastavení osobnosti a hlasu přijde později.
        </p>
      </section>
      <section className="card">
        <h2>Backend</h2>
        <dl className="facts">
          <dt>Adresa</dt>
          <dd>{base}</dd>
          <dt>Stav</dt>
          <dd>
            {health ? (
              <span className="pill pill-connected">online</span>
            ) : (
              <span className="pill pill-failed">offline</span>
            )}{' '}
            <span className="muted">({ms} ms)</span>
          </dd>
          {error && (
            <>
              <dt>Chyba</dt>
              <dd className="error-text">{error}</dd>
            </>
          )}
          {health && (
            <>
              <dt>Režim</dt>
              <dd>
                <span className={`pill pill-mode-${health.mode}`}>{health.mode.toUpperCase()}</span>
              </dd>
              <dt>Verze</dt>
              <dd>{health.version}</dd>
              <dt>Běží</dt>
              <dd>{Math.round(health.uptimeS / 60)} min</dd>
              <dt>Otevřená spojení</dt>
              <dd>{health.sessions}</dd>
              <dt>Vyžaduje token</dt>
              <dd>{yesNo(health.authRequired)}</dd>
            </>
          )}
        </dl>
      </section>
      <section className="card">
        <h2>Web</h2>
        <dl className="facts">
          <dt>Heslo k webu (WEB_ACCESS_PASSWORD)</dt>
          <dd>{yesNo(Boolean(process.env.WEB_ACCESS_PASSWORD))}</dd>
          <dt>Tajemství tokenů (SESSION_TOKEN_SECRET)</dt>
          <dd>{yesNo(Boolean(process.env.SESSION_TOKEN_SECRET))}</dd>
        </dl>
      </section>
    </div>
  );
}
