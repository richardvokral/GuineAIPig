'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type {
  CommonSettings,
  PersonaDefinition,
  SharedStatus,
  SharedUpdate,
} from '@guineaipig/protocol';
import { parseTriggers, personaId } from '@/lib/personas';
import { Field, errorText, postJson } from './form';

type Save = (update: SharedUpdate) => Promise<void>;

/** Uložení s hlášením výsledku; `run` vrací, jestli se povedlo. */
function useSaving() {
  const [state, setState] = useState<'idle' | 'busy' | 'saved'>('idle');
  const [error, setError] = useState<string | undefined>();
  return {
    busy: state === 'busy',
    changed: () => setState('idle'),
    async run(action: () => Promise<void>): Promise<boolean> {
      setState('busy');
      setError(undefined);
      try {
        await action();
        setState('saved');
        return true;
      } catch (e) {
        setError(errorText(e));
        setState('idle');
        return false;
      }
    },
    message: (
      <>
        {error && <span className="error-text">Nepodařilo se uložit: {error}</span>}
        {state === 'saved' && <span role="status">Uloženo, platí od další věty.</span>}
      </>
    ),
  };
}

/** Osobnosti a limity společné všem hračkám (PRD 3.4). */
export function Shared({ initial }: { initial: SharedStatus }) {
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const save: Save = async (update) => {
    setStatus(await postJson<SharedStatus>('/api/shared', update));
    router.refresh(); // výběr osobností u hraček a platné limity
  };
  return (
    <>
      <Personas status={status} save={save} />
      <Limits status={status} save={save} />
    </>
  );
}

function PersonaForm({
  persona,
  isDefault,
  isNew = false,
  onSave,
  onDelete,
}: {
  persona: PersonaDefinition;
  isDefault: boolean;
  isNew?: boolean;
  onSave: (persona: PersonaDefinition) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(persona);
  const [triggers, setTriggers] = useState(persona.triggers.join(', '));
  const [confirming, setConfirming] = useState(false);
  const saving = useSaving();
  const set = (change: Partial<PersonaDefinition>) => {
    setDraft((current) => ({ ...current, ...change }));
    saving.changed();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saving.run(() => onSave({ ...draft, triggers: parseTriggers(triggers) }));
      }}
    >
      <div className="fields">
        <Field label="Název">
          {(id) => (
            <input
              id={id}
              maxLength={60}
              required
              value={draft.label}
              onChange={(e) => set({ label: e.target.value })}
            />
          )}
        </Field>
        {!isDefault && (
          <Field
            label="Jména pro přepnutí hlasem"
            hint="Oddělená čárkou, v prvním pádě. Stačí jméno, „já jsem“ hračka pozná sama."
          >
            {(id) => (
              <input
                id={id}
                maxLength={400}
                value={triggers}
                onChange={(e) => {
                  setTriggers(e.target.value);
                  saving.changed();
                }}
              />
            )}
          </Field>
        )}
        <Field label="S kým mluví" hint="Podle toho platí pevná pravidla bezpečnosti.">
          {(id) => (
            <select
              id={id}
              value={draft.audience}
              onChange={(e) => set({ audience: e.target.value === 'child' ? 'child' : 'adult' })}
            >
              <option value="adult">S dospělým</option>
              <option value="child">S dítětem</option>
            </select>
          )}
        </Field>
        <Field label="Nejdelší odpověď (znaků)" hint="400 je asi půl minuty řeči, 800 minuta.">
          {(id) => (
            <input
              id={id}
              type="number"
              min={100}
              max={1000}
              step={50}
              required
              value={Number.isNaN(draft.maxChars) ? '' : draft.maxChars}
              onChange={(e) => set({ maxChars: e.target.valueAsNumber })}
            />
          )}
        </Field>
        <div className="field-wide">
          <Field
            label="Popis osobnosti"
            hint="Kdo hračka je, co má ráda, jak mluví a co ví o tom, komu patří."
          >
            {(id) => (
              <textarea
                id={id}
                rows={12}
                maxLength={5000}
                required
                value={draft.text}
                onChange={(e) => set({ text: e.target.value })}
              />
            )}
          </Field>
        </div>
      </div>
      <div className="row">
        <button type="submit" className="btn" disabled={saving.busy}>
          {saving.busy ? 'Ukládám…' : 'Uložit'}
        </button>
        {!isNew &&
          (confirming ? (
            <>
              <button
                type="button"
                className="btn btn-off"
                disabled={saving.busy}
                onClick={() => void saving.run(onDelete).then(() => setConfirming(false))}
              >
                {isDefault ? 'Opravdu vrátit původní' : 'Opravdu smazat'}
              </button>
              <button type="button" className="btn" onClick={() => setConfirming(false)}>
                Nechat
              </button>
            </>
          ) : (
            <button type="button" className="btn" onClick={() => setConfirming(true)}>
              {isDefault ? 'Vrátit původní text' : 'Smazat'}
            </button>
          ))}
        {saving.message}
      </div>
    </form>
  );
}

function BaseForm({ status, save }: { status: SharedStatus; save: Save }) {
  const [text, setText] = useState(status.common.base ?? status.defaults.base);
  const saving = useSaving();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const { base: _, ...rest } = status.common;
        const base = text.trim();
        const isDefault = base === '' || base === status.defaults.base;
        if (isDefault) setText(status.defaults.base);
        void saving.run(() => save({ common: isDefault ? rest : { ...rest, base } }));
      }}
    >
      <div className="fields">
        <div className="field-wide">
          <Field
            label="Text pro všechny osobnosti"
            hint="Prázdné pole vrátí původní text. Pravidla bezpečnosti (zdraví, nevhodný obsah, osobní údaje) platí vždy a měnit nejdou."
          >
            {(id) => (
              <textarea
                id={id}
                rows={7}
                maxLength={3000}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  saving.changed();
                }}
              />
            )}
          </Field>
        </div>
      </div>
      <div className="row">
        <button type="submit" className="btn" disabled={saving.busy}>
          {saving.busy ? 'Ukládám…' : 'Uložit'}
        </button>
        {saving.message}
      </div>
    </form>
  );
}

/** Jak se osobnost zapíná, do nadpisu. */
function howToSwitch({ id, triggers }: PersonaDefinition, defaultPersona: string): string {
  if (id === defaultPersona) return 'vrátí se po „změň osobnost“';
  return triggers.length > 0
    ? `„já jsem ${triggers.join('“ / „já jsem ')}“`
    : 'jen volbou u hračky';
}

function Personas({ status, save }: { status: SharedStatus; save: Save }) {
  const [adding, setAdding] = useState(false);
  /** Po návratu k původnímu textu se formulář výchozí osobnosti založí znovu. */
  const [restored, setRestored] = useState(0);
  const { personas, defaultPersona } = status;
  const ids = personas.map(({ id }) => id);

  return (
    <section className="card" data-testid="personas">
      <h2>Osobnosti</h2>
      <p className="muted">
        Hračka se přepne, když jí někdo řekne „já jsem“ a jméno. Projde i „tady“, „jmenuju se“,
        „vylosoval si tě“ nebo „přepni na“. Výchozí osobnosti stačí jen jméno. Volbu si každá hračka
        pamatuje.
      </p>
      {status.storage === 'memory' && (
        <p className="error-text">Bez databáze (DATABASE_URL) se osobnosti po chvíli ztratí.</p>
      )}
      {personas.map((persona) => {
        const isDefault = persona.id === defaultPersona;
        return (
          <details key={persona.id} className="device">
            <summary>
              <strong>{persona.label}</strong>{' '}
              <span className="muted">{howToSwitch(persona, defaultPersona)}</span>
            </summary>
            <PersonaForm
              key={restored}
              persona={persona}
              isDefault={isDefault}
              onSave={(next) => save({ persona: next })}
              onDelete={async () => {
                await save({ deletePersona: persona.id });
                if (isDefault) setRestored((n) => n + 1);
              }}
            />
          </details>
        );
      })}
      {adding ? (
        <details className="device" open>
          <summary>
            <strong>Nová osobnost</strong>
          </summary>
          <PersonaForm
            isNew
            isDefault={false}
            persona={{
              id: '',
              label: '',
              triggers: [],
              text: '',
              audience: 'adult',
              maxChars: 400,
            }}
            onSave={async (next) => {
              await save({ persona: { ...next, id: personaId(next.label, ids) } });
              setAdding(false);
            }}
            onDelete={() => Promise.resolve()}
          />
        </details>
      ) : (
        <p>
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Přidat osobnost
          </button>
        </p>
      )}
      <details className="device">
        <summary>
          <strong>Společný základ</strong>{' '}
          <span className="muted">co dostane každá osobnost navíc</span>
        </summary>
        <BaseForm status={status} save={save} />
      </details>
    </section>
  );
}

const LIMITS = [
  {
    key: 'dailyExchangeLimit',
    label: 'Výměn za den',
    hint: 'Všechny hračky dohromady.',
    max: 10000,
  },
  { key: 'maxExchangesPerMinute', label: 'Výměn za minutu', hint: 'Na jednu hračku.', max: 60 },
] as const satisfies ReadonlyArray<{ key: keyof CommonSettings } & Record<string, unknown>>;

/** Pojistky proti nečekaným nákladům. */
function Limits({ status, save }: { status: SharedStatus; save: Save }) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(LIMITS.map(({ key }) => [key, String(status.common[key] ?? '')])),
  );
  const saving = useSaving();
  return (
    <section className="card" data-testid="shared-limits">
      <h2>Limity pro všechny hračky</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const limits = Object.fromEntries(
            LIMITS.flatMap(({ key }) => (draft[key] ? [[key, Number(draft[key])]] : [])),
          );
          void saving.run(() =>
            save({
              common: { ...(status.common.base ? { base: status.common.base } : {}), ...limits },
            }),
          );
        }}
      >
        <div className="fields">
          {LIMITS.map(({ key, label, hint, max }) => (
            <Field key={key} label={label} hint={hint}>
              {(id) => (
                <input
                  id={id}
                  type="number"
                  min={1}
                  max={max}
                  placeholder={String(status.defaults[key])}
                  value={draft[key]}
                  onChange={(e) => {
                    setDraft((current) => ({ ...current, [key]: e.target.value }));
                    saving.changed();
                  }}
                />
              )}
            </Field>
          ))}
        </div>
        <div className="row">
          <button type="submit" className="btn" disabled={saving.busy}>
            {saving.busy ? 'Ukládám…' : 'Uložit'}
          </button>
          {saving.message}
        </div>
      </form>
    </section>
  );
}
