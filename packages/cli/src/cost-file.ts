import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readTable } from './csv.ts';
import type { Spend, Spending, SpendSource } from './spend.ts';

/**
 * Reads a cost such as 0.000123 or 1.2e-05 as pico-dollars. It returns undefined for anything else, and
 * for a comma where it could separate thousands.
 */
export function parseCost(text: string, mark: '.' | ','): bigint | undefined {
  const match = /^\$?(\d{1,9})(?:([.,])(\d+))?(?:e([+-]?\d{1,2}))?$/i.exec(text);
  if (!match?.[1] || (match[2] && match[2] !== mark)) return undefined;
  const decimals = match[3] ?? '';
  const digits = BigInt(match[1] + decimals);
  const power = 12 + Number(match[4] ?? 0) - decimals.length;
  if (power >= 0) return digits * 10n ** BigInt(power);
  const divisor = 10n ** BigInt(-power);
  return (digits + divisor / 2n) / divisor;
}

/** Reads what each user cost, from any tool that can export it. A line without an id is spend of nobody. */
export function readCostFile(text: string): Spending {
  const { header, rows: lines, separator } = readTable(text);
  const [user = -1, cost = -1, model = -1] = ['user_id', 'cost', 'model'].map((name) =>
    header.indexOf(name),
  );
  if (user < 0 || cost < 0) {
    throw new Error(
      'The first line of the costs file should name a user_id or customer_id column, and one called cost.',
    );
  }
  // Only a file with semicolons can use a decimal comma, and then all of its amounts do.
  const mark =
    separator === ';' && lines.some(({ cells }) => cells[cost]?.includes(',')) ? ',' : '.';
  const rows: Spend[] = [];
  let total = 0n;
  let nameless = false;
  for (const { line, cells } of lines) {
    // The value stays out of the message, which can reach the company behind a coding agent.
    const wrong = (what: string) => new Error(`Line ${line} of the costs file ${what}.`);
    if (cells.length !== header.length) throw wrong('has a different number of columns');
    const pico = parseCost(cells[cost] ?? '', mark);
    if (pico === undefined) throw wrong('needs a cost in US dollars, like 0.0042');
    total += pico;
    const id = cells[user];
    const name = cells[model] ?? '';
    // Many tools list everybody, with 0 for the people who did nothing.
    const calls = pico > 0n || name ? 1n : 0n;
    if (id) rows.push({ user: id, model: name, pico, calls });
    else nameless ||= calls > 0n;
  }
  return { rows, total, nameless };
}

export const costFile = (file: string): SpendSource => ({
  name: 'Your costs file',
  flag: `--costs ${/^[\w./-]+$/.test(file) ? file : '<file>'}`,
  read: async (folder) => readCostFile(readFileSync(resolve(folder, file), 'utf8')),
  idAs: () => 'Put your own id in the user_id column',
  noPrice: 'the costs file has $0 for',
  estimate:
    'Costs are the ones in your file. Revfloor does not check that they cover the last 30 days.',
});
