import { parsePrice, type Settings } from './bill.ts';
import { readTable } from './csv.ts';

/** One line of what people pay: the plan they are on, or an amount in cents. */
export type Payment = { user: string; plan: string | null; paid?: bigint };

/** Someone who names the column customer_id wants to read about customers, not users. */
export const wordFor = (text: string) =>
  /^\W*customer_id\W|[,;]"?customer_id\b/i.test(text.split('\n', 1)[0] ?? '') ? 'customer' : 'user';

/** Reads a file from Stripe, a store or a spreadsheet, once its columns are called user_id or customer_id, and paid or plan. */
export function readPaymentFile(text: string): Payment[] {
  const { header, rows } = readTable(text);
  const [user, paid, plan] = ['user_id', 'paid', 'plan'].map((name) => header.indexOf(name));
  if (user === undefined || user < 0 || (paid === -1) === (plan === -1)) {
    throw new Error(
      'The first line of the payments file should name a user_id or customer_id column, and one called paid or plan.',
    );
  }
  return rows.map(({ line, cells }): Payment => {
    // The value stays out of the message, which can reach the company behind a coding agent.
    const wrong = (what: string) => new Error(`Line ${line} of the payments file ${what}.`);
    if (cells.length !== header.length) throw wrong('has a different number of columns');
    const id = cells[user];
    if (!id) throw wrong('has no id');
    if (plan !== undefined && plan >= 0) return { user: id, plan: cells[plan] || null };
    const amount = cells[paid ?? -1] ?? '';
    const cents = parsePrice(amount.replace(/^-/, ''));
    if (cents === undefined) throw wrong('needs an amount like 19.99, or -19.99 for a refund');
    return { user: id, plan: null, paid: amount.startsWith('-') ? -cents : cents };
  });
}

export function toPayment(row: Record<string, unknown>): Payment {
  if (row.user_id === undefined || row.user_id === null || !('plan' in row)) {
    throw new Error('The query should return a user_id and a plan for each user.');
  }
  return { user: String(row.user_id), plan: row.plan ? String(row.plan) : null };
}

/** Adds up the payments of each user. A plan counts once, however many rows repeat it. */
export function paidPerUser(payments: Payment[], { plans }: Settings): Map<string, bigint> {
  const users = new Map<string, bigint>();
  for (const { user, plan, paid } of payments) {
    const before = users.get(user);
    if (paid !== undefined) {
      users.set(user, (before ?? 0n) + paid);
      continue;
    }
    const price = plan === null ? 0n : plans[plan];
    if (price === undefined) throw new Error(`revfloor.json has no price for the plan "${plan}".`);
    if (before !== undefined && before !== price) {
      throw new Error('A user has more than one plan. There should be one for each.');
    }
    users.set(user, price);
  }
  return users;
}
