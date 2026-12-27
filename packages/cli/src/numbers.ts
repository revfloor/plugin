import { readApproved, savedSettings } from './agent-report.ts';
import { type Bill, type Bills, feeOf, makeBills, type Settings, toCents } from './bill.ts';
import { toUsage } from './database.ts';
import { demoSettings, demoUsage } from './demo.ts';
import { ownPrices, report, type Source } from './report.ts';
import { type By, type SpendSource, spendBills } from './spend.ts';
import { listCommand } from './unused.ts';

export type NumbersOptions = {
  demo?: boolean;
  /** Where the costs are, when they are not in the app's own database. */
  spend?: SpendSource;
  envFile?: string;
  ids?: boolean;
  paid?: string;
  by: By;
};

export type Numbers = Bills & {
  settings: Settings;
  who: By;
  source: Source;
  /** False when users have numbers instead of their ids. */
  named: boolean;
};

/** Reads the current numbers. `prices` replaces the price of some plans, to try them. */
export type ReadNumbers = (prices?: Settings['plans']) => Promise<Numbers>;

const KEEP = 60_000;

/**
 * The numbers for the commands that keep running. They ask nothing, so they need an approved query and
 * saved prices. A program can ask many times in a row, so an answer is kept for a minute.
 */
export function numbersFrom(folder: string, options: NumbersOptions): ReadNumbers {
  const change = (settings: Settings, prices: Settings['plans'] = {}): Settings => {
    const unknown = Object.keys(prices).find((plan) => !Object.hasOwn(settings.plans, plan));
    if (unknown !== undefined) {
      const known = Object.keys(settings.plans).join(', ') || 'none';
      throw new Error(`There is no plan with that name in revfloor.json. Plans: ${known}.`);
    }
    return { ...settings, plans: { ...settings.plans, ...prices } };
  };

  async function read(prices?: Settings['plans']): Promise<Omit<Numbers, 'named'>> {
    const { spend } = options;
    if (spend) {
      const { result, settings, word } = await spendBills(folder, spend, options, (payments) => {
        if (prices && payments.some(({ paid }) => paid !== undefined)) {
          throw new Error('The payments file has amounts, not plans, so a price cannot be tried.');
        }
        return change(savedSettings(folder, payments), prices);
      });
      const source = {
        who: word,
        noPrice: spend.noPrice,
        notes: [],
        estimate: spend.estimate,
        nameless: result.nameless,
        list: listCommand(options, spend.flag),
      };
      return { ...result, settings, who: word, source };
    }
    const usage = options.demo ? demoUsage : await readApproved(folder, options.envFile, toUsage);
    const saved = options.demo ? demoSettings : savedSettings(folder, usage);
    const settings = change(saved, prices);
    return {
      ...makeBills(usage, settings),
      settings,
      who: 'user',
      source: { ...ownPrices, list: listCommand(options) },
    };
  }

  const kept = new Map<string, { until: number; numbers: ReturnType<typeof read> }>();
  return async (prices) => {
    const key = JSON.stringify(Object.entries(prices ?? {}).map(([k, v]) => [k, String(v)]));
    const before = kept.get(key);
    let numbers = before && before.until > Date.now() ? before.numbers : undefined;
    if (!numbers) {
      numbers = read(prices);
      // A price someone tried is not asked for again and again, so only the last few are kept.
      if (kept.size > 20) kept.clear();
      kept.set(key, { until: Date.now() + KEEP, numbers });
      numbers.catch(() => kept.delete(key));
    }
    const { bills, ...rest } = await numbers;
    // Ids can reach the company behind an agent, or a screen in the office, so they are off by default.
    const named = Boolean(options.ids || options.demo);
    const shown = named
      ? bills
      : bills.map((bill, index) => ({ ...bill, user: `${rest.who} ${index + 1}` }));
    return { ...rest, bills: shown, named };
  };
}

const sum = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n);

/**
 * The totals of all users. Free users pay nothing and still cost, so they lower what is left. Each total is
 * rounded once, so they add up, and can differ by some cents from the sum of the rounded bills.
 */
export function totals({ bills, settings }: Pick<Numbers, 'bills' | 'settings'>) {
  const paid = sum(bills.map((bill) => bill.paid));
  const ai = toCents(sum(bills.map((bill) => bill.pico)));
  const fee = sum(bills.map((bill) => feeOf(bill.paid, settings.storeFee)));
  const below = bills.filter((bill) => bill.paid > 0n && bill.left < 0n);
  return {
    paid,
    ai,
    fee,
    left: paid - fee - ai,
    below,
    lost: -sum(below.map((bill) => bill.left)),
    free: bills.filter((bill) => bill.paid === 0n).length,
    incomplete: bills.filter((bill) => !bill.complete).length,
  };
}

/** What a monthly limit on the AI of each paying user would stop. */
export function atLimit(bills: Bill[], limit: bigint) {
  const over = bills.filter((bill) => bill.paid > 0n && toCents(bill.pico) > limit);
  return {
    stopped: over.length,
    saved: sum(over.map((bill) => toCents(bill.pico) - limit)),
    of: bills.filter((bill) => bill.paid > 0n).length,
  };
}

/** The report without the advice, which has a question of its own over MCP. */
export const reportOf = ({ bills, unknownModels, settings, source }: Numbers) =>
  bills.length === 0
    ? 'No users in the last 30 days.'
    : report({ bills, unknownModels }, settings, source, false);
