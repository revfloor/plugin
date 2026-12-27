import pg from 'pg';
import { feeOf, formatCents, type Settings } from './bill.ts';
import { readOnly } from './database.ts';
import type { Payment } from './payments.ts';
import type { By, Spending, SpendSource } from './spend.ts';
import { plain } from './text.ts';
import { readAddress } from './variables.ts';

const MAX_ROWS = 100_000;

// `user` in a request ends up in the first table, x-litellm-customer-org-alias in the second.
const sources = {
  user: ['LiteLLM_DailyEndUserSpend', 'end_user_id'],
  customer: ['LiteLLM_DailyCustomerMemberSpend', 'customer_org_id'],
} as const;

const pico = 'round(coalesce(sum(spend), 0)::numeric * 1e12)::text';
// LiteLLM writes the day in UTC, as text. This is today and the 29 days before.
const recent = `date >= to_char((now() AT TIME ZONE 'utc')::date - 29, 'YYYY-MM-DD')`;

/** Reads the daily totals, which LiteLLM keeps when request logs are off or cleaned up. */
export async function readSpending(url: string, by: By): Promise<Spending> {
  const [table, column] = sources[by];
  try {
    return await readOnly(url, async (client) => {
      const { rows } = await client.query(
        `SELECT ${column} AS user_id, coalesce(model, '') AS model, ${pico} AS pico,
           coalesce(sum(successful_requests), 0)::text AS calls
         FROM "${table}" WHERE ${recent} AND ${column} <> '' GROUP BY 1, 2 LIMIT ${MAX_ROWS + 1}`,
      );
      if (rows.length > MAX_ROWS) throw new Error('LiteLLM has too many users for this command.');
      const all = await client.query(
        `SELECT ${pico} AS pico, coalesce(sum(successful_requests), 0)::text AS calls
         FROM "LiteLLM_DailyUserSpend" WHERE ${recent}`,
      );
      const named = rows.reduce((sum, row) => sum + BigInt(row.calls), 0n);
      return {
        rows: rows.map((row) => ({
          user: row.user_id,
          model: row.model,
          pico: BigInt(row.pico),
          calls: BigInt(row.calls),
          // A row without a successful request is somebody whose requests failed.
          used: true,
        })),
        total: BigInt(all.rows[0].pico),
        nameless: BigInt(all.rows[0].calls) > named,
      };
    });
  } catch (error) {
    if (error instanceof pg.DatabaseError && /^42(P01|703)$/.test(error.code ?? '')) {
      throw new Error(
        `LITELLM_DATABASE_URL has no ${table} table that we can read. Is it the database of your\nLiteLLM proxy? We tested LiteLLM 1.115.0.`,
      );
    }
    throw error;
  }
}

/** The highest `max_budget` with which a user of each plan cannot cost more than they pay. */
function budgets(payments: Payment[], { plans, storeFee }: Settings, by: By): string[] {
  const names = [...new Set(payments.flatMap(({ plan }) => plan ?? []))].sort();
  const lines = names.flatMap((name) => {
    const price = plans[name] ?? 0n;
    return price > 0n ? [`  ${plain(name)}  ${formatCents(price - feeOf(price, storeFee))}`] : [];
  });
  return lines.length > 0
    ? [
        `A monthly max_budget in LiteLLM above this lets a ${by} cost more than they pay:\n${lines.join('\n')}`,
      ]
    : [];
}

export const litellm: SpendSource = {
  name: 'LiteLLM',
  flag: '--litellm',
  read: (folder, { envFile, by }) =>
    readSpending(readAddress('LITELLM_DATABASE_URL', folder, envFile), by),
  idAs: (by) =>
    `Send your own id as ${by === 'user' ? '"user"' : 'the header x-litellm-customer-org-alias'} with each request`,
  noPrice: 'LiteLLM saved $0 for',
  estimate: 'Costs are the spend that LiteLLM saved, with any margin or discount you set there.',
  notes: budgets,
};
