import { checkKey, getJson, lastDays, type Row, toPico, unreadable } from './http.ts';
import type { Spend, Spending, SpendSource } from './spend.ts';
import { readAddress, readValue, type Variable } from './variables.ts';

const NAME = 'Langfuse';
// Langfuse gives at most this many rows, the most expensive first.
const MAX_ROWS = 1000;
// The ids travel in the address, and servers refuse long ones.
const MAX_IDS = 100;

export type Access = { url: string; publicKey: string; secretKey: string };

const wants = (ids: string[]) => ({
  column: 'userId',
  operator: 'any of',
  value: ids,
  type: 'stringOptions',
});
const nobody = { column: 'userId', operator: 'is null', value: '', type: 'null' };

/** The cost of each user and model. A user of null stands for calls without one. */
async function ask({ url, publicKey, secretKey }: Access, filters: object[]): Promise<Row[]> {
  const query = {
    view: 'observations',
    dimensions: [{ field: 'userId' }, { field: 'providedModelName' }],
    metrics: [
      { measure: 'totalCost', aggregation: 'sum' },
      { measure: 'count', aggregation: 'count' },
    ],
    filters,
    fromTimestamp: `${lastDays().first}T00:00:00Z`,
    toTimestamp: new Date().toISOString(),
    orderBy: [{ field: 'sum_totalCost', direction: 'desc' }],
    config: { row_limit: MAX_ROWS },
  };
  const { status, body } = await getJson(
    NAME,
    `${url}/api/public/v2/metrics?${new URLSearchParams({ query: JSON.stringify(query) })}`,
    `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString('base64')}`,
  );
  if (status === 401 || status === 403) {
    throw new Error(
      `${NAME} at ${url} does not accept the keys. Each region has its own address: set LANGFUSE_BASE_URL to yours.`,
    );
  }
  if (status === 404) {
    throw new Error(
      `${url} has no metrics for us. If you host Langfuse yourself, it needs version 4.`,
    );
  }
  if (status === 429) {
    throw new Error(
      `${NAME} had too many requests. The free plan allows 100 reports a day. Try again later.`,
    );
  }
  if (status !== 200) throw new Error(`${NAME} refused the report (${status}). Try again later.`);
  if (!Array.isArray(body?.data)) throw unreadable(NAME);
  return body.data;
}

/** Asks for some users only, in smaller groups when they used more models than fit in one answer. */
async function askFor(access: Access, ids: string[]): Promise<Row[]> {
  const rows = await ask(access, [wants(ids)]);
  if (rows.length < MAX_ROWS || ids.length === 1) return rows;
  const half = Math.ceil(ids.length / 2);
  return [
    ...(await askFor(access, ids.slice(0, half))),
    ...(await askFor(access, ids.slice(half))),
  ];
}

/** Most apps fit in one request. In larger ones we also ask for each group of users in the payments. */
export async function readLangfuse(access: Access, users: string[]): Promise<Spending> {
  let rows = await ask(access, []);
  const partial = rows.length >= MAX_ROWS;
  if (partial) {
    const known = new Set(users);
    const others = rows.filter(({ userId }) => typeof userId === 'string' && !known.has(userId));
    rows = [...others, ...(await ask(access, [nobody]))];
    for (let i = 0; i < users.length; i += MAX_IDS) {
      rows.push(...(await askFor(access, users.slice(i, i + MAX_IDS))));
    }
  }
  let total = 0n;
  let nameless = false;
  const spend: Spend[] = [];
  for (const {
    userId,
    providedModelName: model,
    sum_totalCost: cost,
    count_count: calls,
  } of rows) {
    // Steps that are not calls to a model have no cost.
    const pico = toPico(cost ?? 0, NAME);
    total += pico;
    const name = typeof model === 'string' ? model : '';
    if (typeof userId !== 'string' || userId === '') {
      nameless ||= name !== '' || pico > 0n;
      continue;
    }
    // Without a model name it can be a step or a call. Either way they were there.
    spend.push({
      user: userId,
      model: name,
      pico,
      calls: name ? BigInt(Number(calls) || 0) : 0n,
      used: true,
    });
  }
  return { rows: spend, total, partial, nameless };
}

function readAccess(folder: string, envFile?: string): Access {
  // A file with only the keys must not send them to another server than the one set here.
  const url =
    readValue('LANGFUSE_BASE_URL', folder, envFile) ??
    readValue('LANGFUSE_BASE_URL', folder) ??
    'https://cloud.langfuse.com';
  if (!/^https?:\/\/[^\s?#@]+$/.test(url)) {
    throw new Error('LANGFUSE_BASE_URL should look like https://cloud.langfuse.com.');
  }
  const key = (name: Variable) => checkKey(name, readAddress(name, folder, envFile));
  return {
    url: url.replace(/\/+$/, ''),
    publicKey: key('LANGFUSE_PUBLIC_KEY'),
    secretKey: key('LANGFUSE_SECRET_KEY'),
  };
}

export const langfuse: SpendSource = {
  name: NAME,
  flag: '--langfuse',
  read: (folder, { envFile }, users) => readLangfuse(readAccess(folder, envFile), users),
  idAs: () => 'Set your own id as the userId of each trace',
  noPrice: 'Langfuse has no price for',
  estimate:
    'Costs are the ones Langfuse has, sent by your app or worked out from its model prices.',
};
