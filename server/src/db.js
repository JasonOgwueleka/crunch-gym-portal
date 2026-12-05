import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { config, PROJECT_ROOT } from './config.js';

// Return numeric columns as JS numbers, bigint counts as numbers,
// and DATE columns as plain 'YYYY-MM-DD' strings (avoids timezone shifts).
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
pg.types.setTypeParser(1082, (v) => v);

/**
 * Supabase requires SSL. A `sslmode=...` query parameter would override the
 * ssl option below, so it is stripped and SSL is configured here instead.
 *
 * v2 (SAST: bypass-tls-verification): a remote connection verifies the server
 * certificate against Supabase's CA (rejectUnauthorized: true) instead of
 * trusting any certificate. The CA bundle path comes from DATABASE_CA_CERT; if
 * it is missing we refuse to start rather than fall back to an unverified,
 * man-in-the-middle-able connection. Local (localhost) connections are plain,
 * unencrypted sockets and need no certificate.
 */
function buildPoolConfig(url) {
  const parsed = new URL(url);
  parsed.searchParams.delete('sslmode');
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);

  let ssl = false;
  if (!isLocal) {
    const caPath = (process.env.DATABASE_CA_CERT || '').trim();
    if (!caPath) {
      throw new Error(
        'DATABASE_CA_CERT is not set. A remote database connection must verify the '
        + "server certificate against Supabase's CA. Download the certificate from the "
        + 'Supabase dashboard (Project Settings -> Database -> SSL configuration -> '
        + 'Download certificate) and set DATABASE_CA_CERT to its path in .env.local.',
      );
    }
    // A relative path is resolved against the project root (app/), so it works
    // regardless of the directory the server is started from.
    let ca;
    try {
      ca = fs.readFileSync(path.resolve(PROJECT_ROOT, caPath), 'utf8');
    } catch {
      throw new Error(`DATABASE_CA_CERT points to a file that cannot be read: ${caPath}`);
    }
    ssl = { rejectUnauthorized: true, ca };
  }

  return {
    connectionString: parsed.toString(),
    ssl,
    max: 10,
    idleTimeoutMillis: 30_000,
  };
}

let poolConfig;
try {
  poolConfig = buildPoolConfig(config.databaseUrl);
} catch (err) {
  console.error(`Refusing to start: ${err.message}`);
  process.exit(1);
}

export const pool = new pg.Pool(poolConfig);

pool.on('error', (err) => {
  console.error('Unexpected Postgres pool error', err);
});

export function query(text, params) {
  return pool.query(text, params);
}

export async function one(text, params) {
  const { rows } = await pool.query(text, params);
  return rows[0] || null;
}

export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
