/**
 * Trvalé nastavení backendu: tabulka klíč → JSON v Neon Postgres (PRD 2, `DATABASE_URL`).
 * Bez databáze totéž v paměti procesu: funguje, ale restart hodnoty smaže.
 */
import type { Database } from './database.js';

export interface SettingsStore {
  readonly storage: 'database' | 'memory';
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Hodnoty klíčů, které začínají `prefix`. */
  list(prefix: string): Promise<unknown[]>;
}

/**
 * Čtení začíná s nahráváním, odpověď ho potřebuje až po přepisu. Databáze, která se probouzí
 * déle, konverzaci nezdrží: platí poslední známé hodnoty.
 */
const LOAD_TIMEOUT_MS = 3_000;

/** Výsledek čtení, nebo výjimka po `timeoutMs`. */
export async function loadWithin<T>(reading: Promise<T>, timeoutMs = LOAD_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  reading.catch(() => undefined); // může selhat až po vypršení času
  try {
    return await Promise.race([
      reading,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class MemorySettings implements SettingsStore {
  readonly storage = 'memory';
  private readonly values = new Map<string, unknown>();

  get(key: string): Promise<unknown> {
    return Promise.resolve(this.values.get(key));
  }

  set(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }

  list(prefix: string): Promise<unknown[]> {
    return Promise.resolve(
      [...this.values].filter(([key]) => key.startsWith(prefix)).map(([, value]) => value),
    );
  }
}

export class PostgresSettings implements SettingsStore {
  readonly storage = 'database';

  constructor(private readonly database: Database) {}

  async get(key: string): Promise<unknown> {
    return (await this.database.query('SELECT value FROM settings WHERE key = $1', [key]))[0]
      ?.value;
  }

  async set(key: string, value: unknown): Promise<void> {
    await this.database.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  }

  async delete(key: string): Promise<void> {
    await this.database.query('DELETE FROM settings WHERE key = $1', [key]);
  }

  async list(prefix: string): Promise<unknown[]> {
    const rows = await this.database.query(
      'SELECT value FROM settings WHERE starts_with(key, $1)',
      [prefix],
    );
    return rows.map((row) => row.value);
  }
}
