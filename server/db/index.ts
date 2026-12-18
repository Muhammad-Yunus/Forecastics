import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

let pgPool: Pool | null = null;
let pgAvailable: boolean | null = null;

export function isPostgresConfigured(): boolean {
  return Boolean(process.env['PGHOST']?.trim() && process.env['PGDATABASE']?.trim());
}

export function getPgPool(): Pool | null {
  if (!isPostgresConfigured()) {
    return null;
  }
  if (!pgPool) {
    pgPool = new Pool({
      host: process.env['PGHOST'],
      port: Number(process.env['PGPORT'] || 5432),
      user: process.env['PGUSER'] || 'foresense',
      password: process.env['PGPASSWORD'] || '',
      database: process.env['PGDATABASE'] || 'foresense',
      max: 10,
      connectionTimeoutMillis: 3000,
    });

    pgPool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err.message);
    });
  }
  return pgPool;
}

export async function checkPostgresConnection(): Promise<boolean> {
  const pool = getPgPool();
  if (!pool) {
    pgAvailable = false;
    return false;
  }
  try {
    await pool.query('SELECT 1');
    pgAvailable = true;
    return true;
  } catch {
    pgAvailable = false;
    return false;
  }
}

export function getDb() {
  const pool = getPgPool();
  if (!pool) return null;
  return drizzle(pool, { schema });
}

export function isPgCurrentlyConnected(): boolean {
  return pgAvailable === true;
}

export async function closePgPool(): Promise<void> {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
}
