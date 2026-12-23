'use client';

import { useRouter } from 'next/navigation';
import { useId, useState, type ReactNode } from 'react';
import type { DeviceInfo, DeviceOption, DeviceSettings, DevicesStatus } from '@guineaipig/protocol';

const date = (iso: string) => new Date(iso).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' });

/** Hodnoty formuláře: prázdný text = pole není nastavené. */
type Draft = Record<keyof DeviceSettings, string>;

const FIELDS = [
  'label',
  'name',
  'persona',
  'personality',
  'audience',
  'voice',
  'speed',
  'station',
  'sttModel',
  'llmModel',
  'ttsModel',
] as const satisfies ReadonlyArray<keyof DeviceSettings>;

function toDraft(settings: DeviceSettings): Draft {
  return Object.fromEntries(FIELDS.map((key) => [key, String(settings[key] ?? '')])) as Draft;
}

function toSettings(draft: Draft): DeviceSettings {
  const filled = FIELDS.flatMap((key) => {
    const value = draft[key].trim();
    if (value === '') return [];
    return [[key, key === 'speed' ? Number(value.replace(',', '.')) : value]];
  });
  return Object.fromEntries(filled) as DeviceSettings;
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

function Choice({
  id,
  value,
  empty,
  options,
  onChange,
}: {
  id: string;
  value: string;
  /** Popis volby „nenastaveno“. */
  empty: string;
  options: DeviceOption[];
  onChange: (value: string) => void;
}) {
  const known = value === '' || options.some((option) => option.id === value);
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {!known && <option value={value}>{value} (není v seznamu)</option>}
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function DeviceForm({
  device,
  status,
  onSaved,
}: {
  device: DeviceInfo;
  status: DevicesStatus;
  onSaved: (status: DevicesStatus) => void;
}) {
  const [draft, setDraft] = useState(() => toDraft(device.settings));
  const [state, setState] = useState<'idle' | 'busy' | 'saved'>('idle');
  const [error, setError] = useState<string | undefined>();
  const { personas, voices, stations, models } = status.options;
  const set = (key: keyof DeviceSettings) => (value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setState('idle');
  };

  async function save() {
    setState('busy');
    setError(undefined);
    try {
      const res = await fetch('/api/devices', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: device.id, settings: toSettings(draft) }),
      });
      const body = (await res.json()) as DevicesStatus & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      onSaved(body);
      setState('saved');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState('idle');
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="fields">
        <Field label="Název v administraci" hint="Jen pro tebe, hračka ho neříká.">
          {(id) => (
            <input
              id={id}
              maxLength={40}
              value={draft.label}
              onChange={(e) => set('label')(e.target.value)}
            />
          )}
        </Field>
        <Field label="Jak se hračka jmenuje" hint="Prázdné = výchozí jméno backendu.">
          {(id) => (
            <input
              id={id}
              maxLength={40}
              value={draft.name}
              onChange={(e) => set('name')(e.target.value)}
            />
          )}
        </Field>
        <Field
          label="Osobnost"
          hint={
            draft.persona === 'custom'
              ? 'Hlasem ji nejde přepnout.'
              : 'Jde přepnout i hlasem, třeba „já jsem babička“.'
          }
        >
          {(id) => (
            <Choice
              id={id}
              value={draft.persona}
              empty="Podle hračky"
              options={personas}
              onChange={set('persona')}
            />
          )}
        </Field>
        {draft.persona === 'custom' && (
          <Field label="S kým mluví">
            {(id) => (
              <Choice
                id={id}
                value={draft.audience === 'child' ? 'child' : ''}
                empty="S dospělým"
                options={[{ id: 'child', label: 'S dítětem' }]}
                onChange={set('audience')}
              />
            )}
          </Field>
        )}
        {draft.persona === 'custom' && (
          <div className="field-wide">
            <Field
              label="Popis osobnosti"
              hint="Kdo hračka je, co má ráda, jak mluví a co ví o tom, komu patří. Pravidla bezpečnosti platí vždy."
            >
              {(id) => (
                <textarea
                  id={id}
                  rows={5}
                  maxLength={1500}
                  required
                  placeholder="Jsi zvědavá veverka, která bydlí na poličce…"
                  value={draft.personality}
                  onChange={(e) => set('personality')(e.target.value)}
                />
              )}
            </Field>
          </div>
        )}
        <Field
          label="Hlas"
          hint={
            status.voicesError
              ? 'Seznam hlasů se nenačetl, vlož ID hlasu.'
              : voices.length === 0
                ? 'ID hlasu u poskytovatele.'
                : undefined
          }
        >
          {(id) =>
            voices.length > 0 ? (
              <Choice
                id={id}
                value={draft.voice}
                empty="Výchozí hlas backendu"
                options={voices}
                onChange={set('voice')}
              />
            ) : (
              <input
                id={id}
                maxLength={100}
                pattern="[A-Za-z0-9_\-]+"
                value={draft.voice}
                onChange={(e) => set('voice')(e.target.value)}
              />
            )
          }
        </Field>
        <Field label="Tempo řeči" hint="0,7 pomalu, 1 normálně, 1,2 rychle.">
          {(id) => (
            <input
              id={id}
              type="number"
              min={0.7}
              max={1.2}
              step={0.05}
              placeholder="výchozí"
              value={draft.speed}
              onChange={(e) => set('speed')(e.target.value)}
            />
          )}
        </Field>
        <Field label="Výchozí rádio" hint="Hraje na „pusť rádio“ bez názvu stanice.">
          {(id) => (
            <Choice
              id={id}
              value={draft.station}
              empty={stations[0]?.label ?? 'Výchozí'}
              options={stations.slice(1)}
              onChange={set('station')}
            />
          )}
        </Field>
        {MODEL_FIELDS.map(({ key, kind, label }) => (
          <Field key={key} label={label}>
            {(id) => (
              <Choice
                id={id}
                value={draft[key]}
                empty={`Výchozí (${models[kind].default})`}
                options={models[kind].choices}
                onChange={set(key)}
              />
            )}
          </Field>
        ))}
      </div>
      {error && <p className="error-text">Nepodařilo se uložit: {error}</p>}
      <div className="row">
        <button type="submit" className="btn" disabled={state === 'busy'}>
          {state === 'busy' ? 'Ukládám…' : 'Uložit'}
        </button>
        {state === 'saved' && <span role="status">Uloženo, platí od další věty.</span>}
      </div>
    </form>
  );
}

const MODEL_FIELDS = [
  { key: 'sttModel', kind: 'stt', label: 'Model přepisu' },
  { key: 'llmModel', kind: 'llm', label: 'Model odpovědí' },
  { key: 'ttsModel', kind: 'tts', label: 'Model hlasu' },
] as const;

/** Nastavení jednotlivých hraček (PRD 3.4). */
export function Devices({ initial }: { initial: DevicesStatus }) {
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const { devices } = status;

  function saved(next: DevicesStatus) {
    setStatus(next);
    router.refresh(); // názvy hraček v ostatních částech stránky
  }

  return (
    <section className="card" data-testid="devices">
      <h2>Hračky</h2>
      <p className="muted">
        Každá hračka se objeví sama, když se poprvé připojí. Poznáš ji podle posledních čtyř znaků
        ID, stejné má v názvu svého hotspotu (Morce-XXXX).
      </p>
      {status.storage === 'memory' && (
        <p className="error-text">
          Backend nemá databázi (DATABASE_URL), nastavení se po chvíli ztratí. Návod je v
          docs/DEPLOYMENT.md, oddíl 4.3.
        </p>
      )}
      {devices.length === 0 && <p className="muted">Zatím se žádná nepřipojila.</p>}
      {devices.map((device) => (
        <details key={device.id} className="device" open={devices.length === 1}>
          <summary>
            <strong>{device.settings.label ?? 'Hračka bez názvu'}</strong> <code>{device.id}</code>{' '}
            <span className="muted">
              firmware {device.version}, naposledy {date(device.lastSeenAt)}
            </span>
          </summary>
          <DeviceForm device={device} status={status} onSaved={saved} />
        </details>
      ))}
    </section>
  );
}
