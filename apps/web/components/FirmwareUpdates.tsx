'use client';

import { useState } from 'react';
import type { FirmwareDevice, FirmwareStatus } from '@guineaipig/protocol';

const date = (iso: string) => new Date(iso).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' });

const FAILURES = {
  download: 'nešla stáhnout',
  rolled_back: 'nenaběhla, vrátila se předchozí verze',
};

/** Co se s potvrzenou verzí děje na zařízení. */
function deviceState(device: FirmwareDevice, approved: FirmwareStatus['approved']): string {
  const failed = device.failedUpdate;
  if (failed && failed.version !== device.version) {
    const again =
      failed.reason === 'rolled_back' && failed.updateId === approved?.updateId
        ? ' Znovu ji zkusí, až ji potvrdíš ještě jednou.'
        : '';
    return `Verze ${failed.version} ${FAILURES[failed.reason]}.${again}`;
  }
  if (!device.canUpdate) return 'Tenhle firmware aktualizaci na dálku neumí, nahrát přes USB.';
  if (!approved) return 'Žádná verze není potvrzená.';
  if (approved.version === device.version) return 'Má potvrzenou verzi.';
  return `Čeká na verzi ${approved.version}, stáhne ji v klidu po připojení.`;
}

/** Verze firmwaru a jejich potvrzení (PRD 3.6). Bez potvrzení se nic nenainstaluje. */
export function FirmwareUpdates({
  initial,
  names,
}: {
  initial: FirmwareStatus;
  /** Názvy hraček podle ID. */
  names: Record<string, string>;
}) {
  const [status, setStatus] = useState(initial);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const { approved, releases, devices } = status;

  async function approve(version: string | null) {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch('/api/firmware', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version }),
      });
      const body = (await res.json()) as FirmwareStatus & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setStatus(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" data-testid="firmware">
      <h2>Firmware</h2>
      <p className="muted">
        Hračka si potvrzenou verzi stáhne sama při nejbližším připojení a restartuje se. Bez
        potvrzení se nic nemění.
      </p>
      {status.storage === 'memory' && (
        <p className="error-text">
          Backend nemá databázi (DATABASE_URL), potvrzení se po chvíli ztratí. Návod je v
          docs/DEPLOYMENT.md, oddíl 4.3.
        </p>
      )}
      <p data-testid="firmware-approved">
        {approved ? (
          <>
            Potvrzená verze <strong>{approved.version}</strong>{' '}
            <span className="muted">({date(approved.approvedAt)})</span>{' '}
            <button type="button" disabled={busy} onClick={() => void approve(null)}>
              Zrušit potvrzení
            </button>
          </>
        ) : (
          'Žádná verze není potvrzená.'
        )}
      </p>
      {error && <p className="error-text">Nepodařilo se: {error}</p>}
      {status.releasesError && (
        <p className="error-text">Seznam verzí se nenačetl: {status.releasesError}</p>
      )}
      {releases.length > 0 ? (
        <table className="table">
          <thead>
            <tr>
              <th>Verze</th>
              <th>Vydaná</th>
              <th>Velikost</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {releases.map((release) => (
              <tr key={release.version}>
                <td>
                  <a href={release.pageUrl} target="_blank" rel="noreferrer">
                    {release.version}
                  </a>
                </td>
                <td>{date(release.publishedAt)}</td>
                <td>{(release.size / 1_000_000).toLocaleString('cs-CZ')} MB</td>
                <td>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void approve(release.version)}
                  >
                    {approved?.version === release.version ? 'Potvrdit znovu' : 'Potvrdit'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !status.releasesError && <p className="muted">Zatím žádná vydaná verze.</p>
      )}
      <h3>Zařízení</h3>
      {devices.length === 0 ? (
        <p className="muted">Zatím se žádné nepřipojilo.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Hračka</th>
              <th>Verze</th>
              <th>Naposledy</th>
              <th>Stav</th>
            </tr>
          </thead>
          <tbody>
            {devices.map((device) => (
              <tr key={device.id}>
                <td>{names[device.id] ?? <code>{device.id}</code>}</td>
                <td>{device.version}</td>
                <td>{date(device.lastSeenAt)}</td>
                <td>{deviceState(device, approved)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
