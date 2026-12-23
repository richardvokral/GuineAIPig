/** Neon Postgres (PRD 2, `DATABASE_URL`): trvalé nastavení a záznam rychlosti odpovědí. */
import pg from 'pg';

const TIMEOUT_MS = 10_000;

/**
 * Jeden víceřádkový dotaz = jedna transakce. Zámek proto, že `CREATE TABLE IF NOT EXISTS` ze dvou
 * spojení naráz (hračka a administrace po nasazení) jinak jednomu z nich selže.
 */
const TABLES = `
  SELECT pg_advisory_xact_lock(20261223);
  CREATE TABLE IF NOT EXISTS settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS exchanges (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    value jsonb NOT NULL
  )`;

/**
 * Spojení se otevírá na každý dotaz zvlášť: dotazů je málo a otevřené spojení by Neonu
 * bránilo usnout (bezplatný tarif platí za dobu běhu).
 */
export class Database {
  private tablesReady = false;

  constructor(private readonly connectionString: string) {}

  /** Řádky se sloupcem `value` (jsonb). */
  async query(text: string, values: unknown[]): Promise<Array<{ value: unknown }>> {
    const client = new pg.Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: TIMEOUT_MS,
      query_timeout: TIMEOUT_MS,
    });
    // Spojení ukončené serverem mezi dotazy nesmí shodit proces; chybu dotazu hlásí `query`.
    client.on('error', () => undefined);
    await client.connect();
    try {
      if (!this.tablesReady) {
        await client.query(TABLES);
        this.tablesReady = true;
      }
      return (await client.query<{ value: unknown }>(text, values)).rows;
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}
