import { checkKey, getJson, lastDays, type Row, toPico, unreadable, withTotal } from './http.ts';
import type { Spend, Spending, SpendSource } from './spend.ts';
import { plain } from './text.ts';
import { readAddress } from './variables.ts';

const NAME = 'Vercel AI Gateway';

async function ask(key: string, query: Record<string, string>): Promise<Row[]> {
  const address = `https://ai-gateway.vercel.sh/v1/report?${new URLSearchParams(query)}`;
  const { status, body } = await getJson(NAME, address, `Bearer ${key}`);
  if (status === 401) throw new Error(`${NAME} does not accept the key in AI_GATEWAY_API_KEY.`);
  if (status !== 200) {
    const { message = 'no reason given' } = (body?.error ?? {}) as Row;
    throw new Error(
      `${NAME} refused the report (${status}): ${plain(String(message)).slice(0, 300)}\nThe report needs a Pro or Enterprise plan on Vercel.`,
    );
  }
  if (!Array.isArray(body?.results)) throw unreadable(NAME);
  return body.results;
}

/**
 * Vercel charges nothing for calls with your own provider keys, so `total_cost` is 0 there and the real
 * cost is on another bill. For those calls we take `market_cost`, the list price.
 */
export async function readGateway(key: string): Promise<Spending> {
  checkKey('AI_GATEWAY_API_KEY', key);
  const { first, last } = lastDays();
  const days = { start_date: first, end_date: last };
  const [charged, own, all] = await Promise.all([
    ask(key, { ...days, group_by: 'user', credential_type: 'system' }),
    ask(key, { ...days, group_by: 'user', credential_type: 'byok' }),
    ask(key, { ...days, group_by: 'credential_type' }),
  ]);
  const cost = (row: Row, byok: boolean) =>
    byok ? toPico(row.market_cost ?? 0, NAME) : toPico(row.total_cost, NAME);
  const spend = (rows: Row[], byok: boolean): Spend[] =>
    rows.flatMap((row) => {
      if (typeof row.user !== 'string' || row.user === '') return [];
      const model = byok ? 'calls with your own keys' : 'calls through the gateway';
      return {
        user: row.user,
        model: byok && row.market_cost === undefined ? `${model} and no market price` : model,
        pico: cost(row, byok),
        calls: BigInt(Math.max(0, Math.round(Number(row.request_count ?? 1))) || 0),
      };
    });
  const total = all.reduce((sum, row) => sum + cost(row, row.credential_type === 'byok'), 0n);
  const nameless = [...charged, ...own].some(
    ({ user, request_count: calls }) => !user && Number(calls ?? 1) > 0,
  );
  return { ...withTotal([...spend(charged, false), ...spend(own, true)], total), nameless };
}

export const vercel: SpendSource = {
  name: NAME,
  flag: '--vercel',
  read: (folder, { envFile }) => readGateway(readAddress('AI_GATEWAY_API_KEY', folder, envFile)),
  idAs: () => 'Send your own id as "user" with each request',
  noPrice: `${NAME} reported $0 for`,
  estimate:
    'Costs are what Vercel AI Gateway charged, and its market price for calls with your own keys.',
};
