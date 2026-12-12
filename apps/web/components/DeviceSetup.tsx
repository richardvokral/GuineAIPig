'use client';

import { useState } from 'react';

interface DeviceToken {
  wsUrl: string;
  token: string;
  expiresAt: number;
}

/** Vydá token zařízení a ukáže hotový soubor nastaveni.txt pro zápis do NVS desky. */
export function DeviceSetup() {
  const [result, setResult] = useState<DeviceToken | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function issue() {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch('/api/device-token', { method: 'POST' });
      const body = (await res.json()) as DeviceToken & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setResult(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const csv = result
    ? [
        'key,type,encoding,value',
        'guineapig,namespace,,',
        'wifi_ssid,data,string,NAZEV_SITE',
        'wifi_pass,data,string,HESLO',
        `backend_url,data,string,${result.wsUrl}`,
        `device_token,data,string,${result.token}`,
        'setup_pass,data,string,HESLO_NASTAVENI',
      ].join('\n')
    : undefined;

  return (
    <section className="card">
      <h2>Nastavení zařízení</h2>
      <p className="muted">
        Vydá token, kterým se morče přihlašuje k backendu (platí 366 dní), a připraví soubor
        nastaveni.txt. Token je tajný: kdo ho má, může mluvit s backendem na tvůj účet. Postup
        zápisu do desky je v docs/FIRST_FLASH.md, oddíl 8.
      </p>
      <button
        type="button"
        onClick={() => void issue()}
        disabled={busy}
        data-testid="issue-device-token"
      >
        {result ? 'Vydat nový token' : 'Vydat token pro zařízení'}
      </button>
      {error && <p className="muted">Nepodařilo se: {error}</p>}
      {csv && result && (
        <>
          <p className="muted">
            Platí do {new Date(result.expiresAt * 1000).toLocaleDateString('cs-CZ')}. Zkopíruj do
            nastaveni.txt a doplň název sítě a heslo:
          </p>
          <textarea
            readOnly
            rows={7}
            value={csv}
            data-testid="device-csv"
            style={{ width: '100%' }}
          />
        </>
      )}
    </section>
  );
}
