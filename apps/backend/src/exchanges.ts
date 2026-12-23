/**
 * Záznam výměn pro sledování rychlosti (`GET /exchanges`, PROTOCOL.md 9): jen časy, modely
 * a výsledek, žádné přepisy ani odpovědi. Zapisuje se až po odpovědi, takže ji nezdrží.
 */
import type { ExchangeRecord } from '@guineaipig/protocol';
import type { Database } from './database.js';

export interface ExchangeLog {
  add(record: ExchangeRecord): Promise<void>;
  /** Nejnovější první. */
  list(limit: number): Promise<ExchangeRecord[]>;
}

export class MemoryExchangeLog implements ExchangeLog {
  private readonly records: ExchangeRecord[] = [];

  constructor(private readonly keep = 500) {}

  add(record: ExchangeRecord): Promise<void> {
    this.records.unshift(record);
    this.records.length = Math.min(this.records.length, this.keep);
    return Promise.resolve();
  }

  list(limit: number): Promise<ExchangeRecord[]> {
    return Promise.resolve(this.records.slice(0, limit));
  }
}

export class PostgresExchangeLog implements ExchangeLog {
  /** Starší výměny se mažou, aby se databáze vešla do bezplatného tarifu. */
  constructor(
    private readonly database: Database,
    private readonly keep = 20_000,
  ) {}

  async add(record: ExchangeRecord): Promise<void> {
    await this.database.query(
      `WITH added AS (INSERT INTO exchanges (at, value) VALUES ($1, $2::jsonb) RETURNING id)
       DELETE FROM exchanges WHERE id <= (SELECT id FROM added) - $3::bigint`,
      [record.at, JSON.stringify(record), this.keep],
    );
  }

  async list(limit: number): Promise<ExchangeRecord[]> {
    const rows = await this.database.query(
      'SELECT value FROM exchanges ORDER BY id DESC LIMIT $1',
      [limit],
    );
    return rows.map((row) => row.value as ExchangeRecord);
  }
}
