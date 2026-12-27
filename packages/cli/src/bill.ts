import list from './prices.json' with { type: 'json' };

/** One user and one model, summed over the period. Input tokens leave out the cached ones. */
export type Usage = {
  user: string;
  plan: string | null;
  model: string | null;
  input: bigint;
  cached: bigint;
  cacheWrite: bigint;
  output: bigint;
  /** False when calls were stored without their token counts. */
  complete: boolean;
};

export type Settings = {
  /** Monthly price of each plan, in cents. */
  plans: Record<string, bigint>;
  /** In whole percent. */
  storeFee: bigint;
};

/** Amounts are in cents. When a bill is not complete, the real cost is higher. */
export type Bill = {
  user: string;
  paid: bigint;
  cost: bigint;
  /** The AI part of the cost, in pico-dollars, to add up users who cost less than a cent. */
  pico: bigint;
  left: bigint;
  complete: boolean;
  /** False when we saw no AI call of theirs. */
  usedAi: boolean;
  /** Missing when the payments hold amounts instead of plans. */
  plan?: string;
};

export type Bills = { bills: Bill[]; unknownModels: Set<string> };

type Price = { input: number; cached: number; cacheWrite: number; output: number };

export const pricesDate = list.date;
const prices: Record<string, Price | undefined> = list.models;

// $1 per million tokens is 1,000,000 pico-dollars per token, so small prices stay whole numbers.
const perToken = (dollarsPerMillion: number) => BigInt(Math.round(dollarsPerMillion * 1e6));
export const PICO_PER_CENT = 10_000_000_000n;

/** Finds the list price of a model. It never guesses: a model that is not listed has no price. */
export function findPrice(model: string): Price | undefined {
  let name = model.trim().toLowerCase().split('/').at(-1) ?? '';
  name = name.replace(/^(?:[a-z]+\.)?anthropic\./, '').replace(/-v\d+(?::\d+)?$/, '');
  if (name.startsWith('claude')) name = name.replace(/(\d)\.(\d)/g, '$1-$2');
  const undated = name.replace(/(?:[-@]\d{8}|-\d{4}-\d{2}-\d{2}|-latest)$/, '');
  return Object.hasOwn(prices, name)
    ? prices[name]
    : Object.hasOwn(prices, undated)
      ? prices[undated]
      : undefined;
}

export function makeBills(rows: Usage[], settings: Settings): Bills {
  const users = new Map<string, Omit<Bill, 'user' | 'cost' | 'left'>>();
  const unknownModels = new Set<string>();
  for (const row of rows) {
    const paid = row.plan === null ? 0n : settings.plans[row.plan];
    if (paid === undefined)
      throw new Error(`revfloor.json has no price for the plan "${row.plan}".`);
    const user = users.get(row.user) ?? {
      paid,
      pico: 0n,
      complete: true,
      usedAi: false,
      ...(row.plan !== null && { plan: row.plan }),
    };
    if (user.paid !== paid)
      throw new Error('A user has more than one plan. The query should return one for each.');
    users.set(row.user, user);
    const tokens = row.input + row.cached + row.cacheWrite + row.output;
    // Images are often stored with a model and no tokens. They cost something, but we do not know what.
    // Only people without calls have neither.
    if (!row.complete || (row.model !== null && tokens === 0n)) {
      user.usedAi = true;
      user.complete = false;
    }
    if (tokens === 0n) continue;
    user.usedAi = true;
    const price = row.model === null ? undefined : findPrice(row.model);
    if (!price) {
      unknownModels.add(row.model ?? 'calls without a model name');
      user.complete = false;
      continue;
    }
    user.pico +=
      row.input * perToken(price.input) +
      row.cached * perToken(price.cached) +
      row.cacheWrite * perToken(price.cacheWrite) +
      row.output * perToken(price.output);
  }
  const bills = [...users].map(([user, usage]) => makeBill({ user, ...usage }, settings.storeFee));
  return { bills: worstFirst(bills), unknownModels };
}

/** What the store keeps. Someone who got all their money back has no fee. */
export const feeOf = (paid: bigint, storeFee: bigint) =>
  paid > 0n ? (paid * storeFee + 50n) / 100n : 0n;

export const toCents = (pico: bigint) => (pico + PICO_PER_CENT / 2n) / PICO_PER_CENT;

export function makeBill(usage: Omit<Bill, 'cost' | 'left'>, storeFee: bigint): Bill {
  const cost = feeOf(usage.paid, storeFee) + toCents(usage.pico);
  return { ...usage, cost, left: usage.paid - cost };
}

export const worstFirst = (bills: Bill[]) =>
  bills.sort((a, b) => (a.left < b.left ? -1 : a.left > b.left ? 1 : 0));

/** Reads "19.99" as cents. Returns undefined for anything that is not a price. */
export function parsePrice(text: string): bigint | undefined {
  const match = /^\s*\$?(\d{1,6})(?:[.,](\d{1,2}))?\s*$/.exec(text);
  return match?.[1] ? BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')) : undefined;
}

export function formatCents(cents: bigint): string {
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',');
  return `${cents < 0n ? '-' : ''}$${whole}.${digits.slice(-2)}`;
}
