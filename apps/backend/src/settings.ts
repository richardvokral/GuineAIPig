/**
 * Trvalé nastavení backendu: tabulka klíč → JSON v Neon Postgres (PRD 2, `DATABASE_URL`).
 * Bez databáze totéž v paměti procesu: funguje, ale restart hodnoty smaže.
 */
import pg from 'pg';

export interface SettingsStore {
  readonly storage: 'database' | 'memory';
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Hodnoty klíčů, které začínají `prefix`. */
  list(prefix: string): Promise<unknown[]>;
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

const TIMEOUT_MS = 10_000;

/**
 * Spojení se otevírá na každý dotaz zvlášť: dotazů je pár denně a otevřené spojení by Neonu
 * bránilo usnout (bezplatný tarif platí za dobu běhu).
 */
export class PostgresSettings implements SettingsStore {
  readonly storage = 'database';
  private tableReady = false;

  constructor(private readonly connectionString: string) {}

  private async query(text: string, values: unknown[]): Promise<Array<{ value: unknown }>> {
    const client = new pg.Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: TIMEOUT_MS,
      query_timeout: TIMEOUT_MS,
    });
    // Spojení ukončené serverem mezi dotazy nesmí shodit proces; chybu dotazu hlásí `query`.
    client.on('error', () => undefined);
    await client.connect();
    try {
      if (!this.tableReady) {
        await client.query(
          `CREATE TABLE IF NOT EXISTS settings (
             key text PRIMARY KEY,
             value jsonb NOT NULL,
             updated_at timestamptz NOT NULL DEFAULT now()
           )`,
        );
        this.tableReady = true;
      }
      return (await client.query<{ value: unknown }>(text, values)).rows;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  async get(key: string): Promise<unknown> {
    return (await this.query('SELECT value FROM settings WHERE key = $1', [key]))[0]?.value;
  }

  async set(key: string, value: unknown): Promise<void> {
    await this.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  }

  async delete(key: string): Promise<void> {
    await this.query('DELETE FROM settings WHERE key = $1', [key]);
  }

  async list(prefix: string): Promise<unknown[]> {
    const rows = await this.query('SELECT value FROM settings WHERE starts_with(key, $1)', [
      prefix,
    ]);
    return rows.map((row) => row.value);
  }
}
