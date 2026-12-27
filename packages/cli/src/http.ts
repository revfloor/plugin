import type { Spending } from './spend.ts';

export type Row = Record<string, unknown>;
export type Reply = { status: number; body: Row | undefined };

const DAY = 86_400_000;

/** Today and the 29 days before, in UTC. */
export function lastDays(now = Date.now()) {
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  return { first: day(now - 29 * DAY), last: day(now) };
}

export const unreadable = (name: string) => new Error(`${name} sent a report that we cannot read.`);

/** An amount in dollars as pico-dollars. */
export function toPico(value: unknown, name: string): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw unreadable(name);
  return BigInt(Math.round(value * 1e12));
}

/** Stops at a key that cannot go in a header, because it would end up in the message of the error. */
export function checkKey(name: string, key: string): string {
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error(`${name} is not a valid key.`);
  return key;
}

/** Reads JSON. A redirect is an error, so that a key never goes to another address. */
export async function getJson(name: string, url: string, authorization: string): Promise<Reply> {
  try {
    const response = await fetch(url, {
      headers: { authorization },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    const body: unknown = await response.json().catch(() => undefined);
    return { status: response.status, body: body ? (body as Row) : undefined };
  } catch {
    throw new Error(
      `Could not reach ${name}. Check the address and your connection, then try again.`,
    );
  }
}

/** The amounts are decimals that were added up in another order, so less than $0.0001 is no difference. */
export function withTotal(rows: Spending['rows'], total: bigint): Spending {
  const named = rows.reduce((sum, row) => sum + row.pico, 0n);
  return { rows, total: total - named < 100_000_000n ? named : total };
}
