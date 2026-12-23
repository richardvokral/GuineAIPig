import type { ExchangeRecord, ExchangesStatus } from '@guineaipig/protocol';
import { groupBySpeed, PHASES, type SpeedGroup } from '@/lib/speed';

const MAX_GROUPS = 6;
const MAX_RECENT = 30;

const seconds = (ms: number, digits = 1) =>
  `${(ms / 1000).toLocaleString('cs-CZ', { minimumFractionDigits: digits, maximumFractionDigits: digits })} s`;
const optional = (ms: number | undefined) => (ms === undefined ? '–' : seconds(ms, 2));
const time = (iso: string) =>
  new Date(iso).toLocaleString('cs-CZ', {
    timeZone: 'Europe/Prague',
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

/** `elevenlabs:eleven_flash_v2_5` → `eleven_flash_v2_5`. */
const model = (id: string) => id.slice(id.indexOf(':') + 1);

interface Labels {
  /** Názvy hraček podle ID. */
  names: Record<string, string>;
  /** Názvy hlasů podle ID. */
  voices: Record<string, string>;
}

function describe(
  {
    models,
    voice,
    fastMode,
  }: Pick<ExchangeRecord, 'models'> & {
    voice?: string | undefined;
    fastMode?: boolean | undefined;
  },
  voices: Labels['voices'],
) {
  const speaker = voice === undefined ? 'výchozí hlas' : `hlas ${voices[voice] ?? voice}`;
  const parts = [model(models.stt), model(models.llm), model(models.tts), speaker];
  if (fastMode !== undefined) parts.push(`zrychlený režim ${fastMode ? 'zapnutý' : 'vypnutý'}`);
  return parts.join(', ');
}

function Bar({ group, scaleMs }: { group: SpeedGroup; scaleMs: number }) {
  const parts = PHASES.map(({ key, label }) => ({ key, label, ms: group.phases[key] }));
  const text = parts.map(({ label, ms }) => `${label} ${seconds(ms, 2)}`).join(', ');
  return (
    <div className="speed-row">
      <div
        className="speed-bar"
        role="img"
        aria-label={text}
        // 4rem zbývá na číslo za nejdelším pruhem.
        style={{ width: `calc((100% - 4rem) * ${group.firstAudioMs / scaleMs})` }}
      >
        {parts.map(
          ({ key, label, ms }) =>
            ms >= 1 && (
              <span
                key={key}
                className={`speed-part phase-${key}`}
                style={{ flexGrow: ms }}
                title={`${label}: ${seconds(ms, 2)}`}
              />
            ),
        )}
      </div>
      <strong>{seconds(group.firstAudioMs)}</strong>
    </div>
  );
}

function result(record: ExchangeRecord): string {
  if (record.reason === 'cancelled') return 'přerušeno';
  if (record.reason === 'error') return `chyba ${record.errorCode ?? ''}`;
  if (record.voiceError) return `mluvil výchozí hlas (${record.voiceError})`;
  if (record.command) return 'příkaz';
  return record.stalls ? `trhalo se ${record.stalls}× (${optional(record.stallMs)})` : 'v pořádku';
}

/** Sledování rychlosti odpovědí (PRD 3.4). */
export function Speed({ data, names, voices }: { data: ExchangesStatus } & Labels) {
  const { exchanges } = data;
  const groups = groupBySpeed(exchanges).slice(0, MAX_GROUPS);
  const scaleMs = Math.max(1, ...groups.map((group) => group.firstAudioMs));
  const who = (clientId: string | undefined) =>
    clientId === undefined ? 'Simulátor' : (names[clientId] ?? clientId);
  const broken = exchanges.find((record) => record.reason === 'completed' && !record.command);

  return (
    <section className="card" data-testid="speed">
      <h2>Rychlost odpovědí</h2>
      <p className="muted">
        Průměrný čas od chvíle, kdy backend dostal celou větu, do odeslání prvního zvuku. Hračka k
        tomu ještě čeká na ticho na konci věty. Bez přepisů, jen časy posledních {exchanges.length}{' '}
        výměn.
      </p>
      {data.storage === 'memory' && (
        <p className="error-text">Backend nemá databázi, časy se po chvíli ztratí.</p>
      )}
      {broken?.voiceError && (
        <p className="error-text">
          {who(broken.kind === 'device' ? broken.clientId : undefined)}: vybraný hlas nebo model
          hlasu nejde ({broken.voiceError}), hračka mluví výchozím.
        </p>
      )}
      {groups.length === 0 ? (
        <p className="muted">Zatím žádná mluvená odpověď.</p>
      ) : (
        <>
          <ul className="speed-legend">
            {PHASES.map(({ key, label }) => (
              <li key={key}>
                <span className={`speed-key phase-${key}`} /> {label}
              </li>
            ))}
          </ul>
          {groups.map((group) => (
            <div key={group.key} className="speed-group">
              <div>
                <strong>{who(group.clientId)}</strong>{' '}
                <span className="muted">{describe(group, voices)}</span>
              </div>
              <Bar group={group} scaleMs={scaleMs} />
            </div>
          ))}
          <table className="table">
            <thead>
              <tr>
                <th>Hračka</th>
                <th>Odpovědí</th>
                {PHASES.map(({ key, label }) => (
                  <th key={key}>{label}</th>
                ))}
                <th>První zvuk</th>
                <th>9 z 10 do</th>
                <th>Trhaly se</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <tr key={group.key} title={describe(group, voices)}>
                  <td>{who(group.clientId)}</td>
                  <td>{group.count}</td>
                  {PHASES.map(({ key }) => (
                    <td key={key}>{seconds(group.phases[key], 2)}</td>
                  ))}
                  <td>{seconds(group.firstAudioMs, 2)}</td>
                  <td>{seconds(group.slowMs, 2)}</td>
                  <td>
                    {group.stalled === 0
                      ? '0'
                      : `${group.stalled} (průměrně ${seconds(group.stallMs, 2)})`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {exchanges.length > 0 && (
        <details className="speed-recent">
          <summary>Poslední výměny</summary>
          <table className="table">
            <thead>
              <tr>
                <th>Čas</th>
                <th>Hračka</th>
                {PHASES.map(({ key, label }) => (
                  <th key={key}>{label}</th>
                ))}
                <th>První zvuk</th>
                <th>Výsledek</th>
              </tr>
            </thead>
            <tbody>
              {exchanges.slice(0, MAX_RECENT).map((record) => (
                <tr key={`${record.at}-${record.clientId}`} title={describe(record, voices)}>
                  <td>{time(record.at)}</td>
                  <td>{who(record.kind === 'device' ? record.clientId : undefined)}</td>
                  {PHASES.map(({ key }) => (
                    <td key={key}>{optional(record[key])}</td>
                  ))}
                  <td>{optional(record.firstAudioMs)}</td>
                  <td>{result(record)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}
