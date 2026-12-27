import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readApproved, savedSettings } from './agent-report.ts';
import { type Bills, formatCents, makeBill, type Settings, toCents, worstFirst } from './bill.ts';
import { askSettings, type Result } from './flow.ts';
import { type Payment, paidPerUser, readPaymentFile, toPayment, wordFor } from './payments.ts';
import { report } from './report.ts';
import { count } from './text.ts';
import { listCommand } from './unused.ts';

export type By = 'user' | 'customer';

/** What one user cost with one model. Amounts are in pico-dollars. */
export type Spend = {
  user: string;
  model: string;
  pico: bigint;
  calls: bigint;
  /** True when they used the AI in a way that is not a call to a model we know. */
  used?: boolean;
};

/** `total` is all the spend, calls without a user included. */
export type Spending = {
  rows: Spend[];
  total: bigint;
  /** True when users who are not in the payments may be missing from the rows. */
  partial?: boolean;
  /** True when there were calls without an id, also when they have no price. */
  nameless?: boolean;
};

export type SpendOptions = { envFile?: string; ids?: boolean; paid?: string; by: By };

/** A place that already knows what each user costs. */
export type SpendSource = {
  name: string;
  /** The option that chooses it, for the commands that work with every source. */
  flag: string;
  /** `users` are the ids in the payments, for a source that cannot list everybody at once. */
  read: (folder: string, options: SpendOptions, users: string[]) => Promise<Spending>;
  /** How the app sends the id of a user, for the messages that say it is missing. */
  idAs: (by: By) => string;
  /** Goes before the names of models at $0. */
  noPrice: string;
  estimate: string;
  notes?: (payments: Payment[], settings: Settings, word: By) => string[];
};

export type Match = Bills & {
  /** Spend of ids that nobody in the payments has. */
  strangers: { users: number; pico: bigint };
  /** Spend of calls that carried no id. */
  nameless: bigint;
  hasNameless: boolean;
};

/** Puts what people paid next to what they cost. The ids have to be the same on both sides. */
export function match(
  { rows, total, nameless: seen = false }: Spending,
  paid: Map<string, bigint>,
  storeFee: bigint,
): Match {
  const perModel = new Map<string, bigint>();
  for (const { model, pico, calls } of rows) {
    if (calls > 0n) perModel.set(model, (perModel.get(model) ?? 0n) + pico);
  }
  // A source saves $0 for a model it has no price for. One answer from a cache is also $0, so look at
  // everybody's calls to a model together.
  const free = new Set([...perModel].filter(([, sum]) => sum === 0n).map(([model]) => model));

  const costs = new Map<string, { pico: bigint; complete: boolean; usedAi: boolean }>();
  const unknownModels = new Set<string>();
  let named = 0n;
  for (const row of rows) {
    named += row.pico;
    const cost = costs.get(row.user) ?? { pico: 0n, complete: true, usedAi: false };
    cost.pico += row.pico;
    if (row.used || row.calls > 0n || row.pico > 0n) cost.usedAi = true;
    if (row.calls > 0n && free.has(row.model)) {
      cost.complete = false;
      unknownModels.add(row.model || 'calls without a model name');
    }
    costs.set(row.user, cost);
  }
  const strangers = { users: 0, pico: 0n };
  for (const [user, cost] of costs) {
    if (paid.has(user)) continue;
    strangers.users += 1;
    strangers.pico += cost.pico;
  }
  const bills = [...paid].map(([user, amount]) => {
    const cost = costs.get(user) ?? { pico: 0n, complete: true, usedAi: false };
    return makeBill({ user, paid: amount, ...cost }, storeFee);
  });
  const nameless = total > named ? total - named : 0n;
  const hasNameless = seen || nameless > 0n;
  return { bills: worstFirst(bills), unknownModels, strangers, nameless, hasNameless };
}

export type BothSides = { payments: Payment[]; spending: Spending; word: By };

/** Reads what people pay and what they cost. */
export async function readBoth(
  folder: string,
  source: SpendSource,
  options: SpendOptions,
): Promise<BothSides> {
  const { envFile, paid: file, by } = options;
  if (!file && !existsSync(join(folder, 'revfloor.sql'))) {
    throw new Error(
      'Revfloor also needs to know what each user pays. Choose one:\n- a CSV file with the columns user_id and paid, or user_id and plan: add --paid <file>\n- a query in revfloor.sql that returns user_id and plan: run npx revfloor approve once',
    );
  }
  const text = file ? readFileSync(resolve(folder, file), 'utf8') : undefined;
  const word = by === 'customer' || text === undefined ? by : wordFor(text);
  const payments =
    text !== undefined ? readPaymentFile(text) : await readApproved(folder, envFile, toPayment);
  if (payments.length === 0) throw new Error(`There are no ${word}s in your payments.`);

  const users = [...new Set(payments.map(({ user }) => user))];
  const spending = await source.read(folder, options, users);
  const { rows, total } = spending;
  if (rows.length === 0) {
    throw new Error(
      `${source.name} has no ${word} for any call in the last 30 days, and ${cost(total).toLowerCase()} of spend in total.\n${source.idAs(by)}, then run this again.`,
    );
  }
  const known = new Set(users);
  if (!rows.some(({ user }) => known.has(user))) {
    throw new Error(
      `None of the ids in ${source.name} are in your payments. They have to be the same on both sides.\n${source.idAs(by)}.`,
    );
  }
  return { payments, spending, word };
}

/** The bills at these prices. */
export function spendBills({ payments, spending }: BothSides, settings: Settings): Match {
  const result = match(spending, paidPerUser(payments, settings), settings.storeFee);
  const plans = new Map(
    payments.flatMap(({ user, plan }) => (plan === null ? [] : [[user, plan]])),
  );
  result.bills = result.bills.map((bill) => {
    const plan = plans.get(bill.user);
    return plan === undefined ? bill : { ...bill, plan };
  });
  return result;
}

const cost = (amount: bigint) =>
  amount > 0n && toCents(amount) === 0n ? 'Less than $0.01' : formatCents(toCents(amount));

export async function spendReport(
  folder: string,
  source: SpendSource,
  options: SpendOptions,
): Promise<Result> {
  const { ids, by } = options;
  const person = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  // First, so that nobody answers questions about prices and then finds out that a key is missing.
  const both = await readBoth(folder, source, options);
  const { payments, word } = both;
  const settings = person
    ? await askSettings(folder, payments, word === 'customer' ? '0' : '15')
    : savedSettings(folder, payments);
  const result = spendBills(both, settings);
  const { strangers, nameless, hasNameless } = result;

  const notes = source.notes?.(payments, settings, word) ?? [];
  if (strangers.users > 0) {
    notes.push(
      `${source.name} has ${both.spending.partial ? 'at least ' : ''}${count(strangers.users, `${word} who is`, `${word}s who are`)} not in your payments${word === 'user' ? ', such as free users,' : ''} with ${cost(strangers.pico).toLowerCase()} of spend.`,
    );
  }
  if (nameless > 0n) {
    notes.push(`${cost(nameless)} of spend has no ${word}. ${source.idAs(by)} to see whose it is.`);
  } else if (hasNameless) {
    notes.push(`Some calls have no ${word}. ${source.idAs(by)} to see whose they are.`);
  }
  const bills =
    ids || person
      ? result.bills
      : result.bills.map((bill, index) => ({ ...bill, user: `${word} ${index + 1}` }));
  return {
    outcome: 'report',
    users: bills.length,
    text: report({ bills, unknownModels: result.unknownModels }, settings, {
      who: word,
      noPrice: source.noPrice,
      notes,
      nameless: hasNameless,
      strangers: strangers.users,
      list: listCommand(options, source.flag),
      estimate: `${source.estimate}\nCheck them against the bill of your AI provider.`,
    }),
  };
}
