import pg from 'pg';
import { parse as parseAddress } from 'pg-connection-string';
import type { Usage } from './bill.ts';

const MAX_ROWS = 100_000;

/**
 * PostgreSQL ends a comment at a carriage return, but a terminal does not show a new line there. With
 * plain line endings, the query that people read is the query that runs.
 */
export function cleanQuery(sql: string): string {
  return sql
    .replace(/\r\n?/g, '\n')
    .replace(/;(?:\s|--[^\n]*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*$/, '')
    .trim();
}

/**
 * Where the driver will connect, and as whom. The address can hold a different host than it seems to, and
 * on a shared server only the user or the options tell two databases apart.
 */
export function describeTarget(url: string): string {
  try {
    const client = new pg.Client({ connectionString: url });
    const { options } = parseAddress(url);
    const target = `${client.user}@${client.host}:${client.port}/${client.database ?? ''}`;
    return options ? `${target} with ${options}` : target;
  } catch {
    throw new Error('DATABASE_URL is not a valid address.');
  }
}

/** A problem with the query. The message can quote a value from the database unless it is safe. */
export class QueryError extends Error {
  readonly safe: boolean;
  constructor(message: string, safe: boolean) {
    super(message);
    this.safe = safe;
  }
}

/** Opens a transaction that cannot change anything, and closes the connection afterwards. */
export async function readOnly<T>(
  url: string,
  work: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 10_000,
    application_name: 'revfloor',
  });
  // Without a listener, a connection that drops later would crash the process.
  client.on('error', () => {});
  await client.connect().catch((error: NodeJS.ErrnoException) => {
    if (!/CERT|LEAF_SIGNATURE/.test(error.code ?? '')) throw error;
    throw new Error(
      `Could not check the certificate of the database: ${error.message}.\nDownload the CA certificate of your database and add sslrootcert=<file> to the address. Supabase\nhas it in the database settings.`,
    );
  });
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    await client.query("SET LOCAL statement_timeout = '60s'");
    // Without this, a user under row level security gets fewer rows and no error, so the numbers are wrong.
    await client.query('SET LOCAL row_security = off');
    const result = await work(client);
    await client.query('ROLLBACK');
    return result;
  } finally {
    await client.end();
  }
}

/** Runs a query that a person approved. As a subquery it has to be one SELECT. */
export async function readRows<T>(
  url: string,
  sql: string,
  toRow: (row: Record<string, unknown>) => T,
): Promise<T[]> {
  return readOnly(url, async (client) => {
    try {
      const text = `SELECT * FROM (\n${cleanQuery(sql)}\n) AS usage LIMIT ${MAX_ROWS + 1}`;
      // The extended protocol accepts one statement, so nothing can follow a semicolon.
      const { rows } = await client.query({ text, queryMode: 'extended' } as pg.QueryConfig);
      if (rows.length > MAX_ROWS) {
        throw new QueryError(
          'The query returns too many rows. It needs one row per user and model.',
          true,
        );
      }
      return rows.map(toRow);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // Class 42 is about the text of the query: a syntax error, a missing table or column.
      const safe =
        (error instanceof QueryError && error.safe) ||
        (error instanceof pg.DatabaseError && error.code?.startsWith('42') === true);
      const fix = /row-level security/.test(reason)
        ? 'This database user cannot see all the rows. Use one that can, such as a read-only user with BYPASSRLS.'
        : 'Edit revfloor.sql, or delete it to have it written again.';
      throw new QueryError(`The query failed: ${reason}\n${fix}`, safe);
    }
  });
}

export const readUsage = (url: string, sql: string): Promise<Usage[]> =>
  readRows(url, sql, toUsage);

const counts = ['input_tokens', 'cached_tokens', 'cache_write_tokens', 'output_tokens'];
const columns = ['user_id', 'plan', 'model', ...counts];

export function toUsage(row: Record<string, unknown>): Usage {
  const missing = columns.filter((column) => !(column in row));
  if (missing.length > 0) {
    throw new QueryError(`The query is missing: ${missing.join(', ')}`, true);
  }
  if (row.user_id === null)
    throw new QueryError('The query returns usage without a user_id.', true);
  const text = (value: unknown) => (value === null || value === '' ? null : String(value));
  return {
    user: String(row.user_id),
    plan: text(row.plan),
    model: text(row.model),
    input: tokens(row, 'input_tokens'),
    cached: tokens(row, 'cached_tokens'),
    cacheWrite: tokens(row, 'cache_write_tokens'),
    output: tokens(row, 'output_tokens'),
    complete: text(row.model) === null || counts.every((column) => row[column] !== null),
  };
}

function tokens(row: Record<string, unknown>, column: string): bigint {
  const value = String(row[column] ?? 0);
  if (!/^\d+(?:\.0+)?$/.test(value)) {
    throw new Error(`${column} should be a whole number, but the query returned "${value}".`);
  }
  return BigInt(value.split('.')[0] ?? value);
}
