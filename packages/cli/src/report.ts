import { styleText } from 'node:util';
import { type Advice, advise } from './advice.ts';
import { type Bill, type Bills, formatCents, pricesDate, type Settings, toCents } from './bill.ts';
import { chart } from './chart.ts';
import { count, loss, oneLine, plain, wrap } from './text.ts';

const MAX_ROWS = 10;
const date = new Date(pricesDate).toLocaleDateString('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const sum = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n);

function table(title: string, bills: Bill[]): string {
  const name = (bill: Bill) => oneLine(bill.user);
  const width = Math.max(title.length, ...bills.map((bill) => name(bill).length)) + 1;
  const row = (first: string, cells: string[]) =>
    first.padEnd(width) + cells.map((cell) => cell.padStart(12)).join('');
  return [
    styleText('dim', row(title, ['paid', 'cost', 'left'])),
    ...bills.map((bill) => {
      const left = `${bill.complete ? '' : '<'}${formatCents(bill.left)}`.padStart(12);
      const cost = `${bill.complete ? '' : '>'}${formatCents(bill.cost)}`;
      const cells = row(name(bill), [formatCents(bill.paid), cost]);
      return cells + (bill.left < 0n ? loss(left) : left);
    }),
  ].join('\n');
}

/** One bar per paying user, from the most left to the least. Only where a person looks at it. */
function drawing(paying: Bill[], who: string): string[] {
  const room = Math.floor((Math.min(process.stdout.columns ?? 0, 90) + 1) / 2);
  if (!process.stdout.isTTY || paying.length < 2 || room < 10) return [];
  const shown = paying.slice(0, room).reverse();
  const bars = chart(
    shown.map((bill) => Number(bill.left)),
    4,
  );
  const which =
    shown.length < paying.length
      ? `the ${shown.length} who leave you the least`
      : `one bar per paying ${who}`;
  return [`${bars}\n${styleText('dim', which)}`];
}

/** What differs when the costs do not come from our own price list. */
export type Source = {
  who: 'user' | 'customer';
  noPrice: string;
  notes: string[];
  estimate: string;
  /** True when some calls carried no id. */
  nameless?: boolean;
  /** Ids with AI use that nobody in the payments has. */
  strangers?: number;
  /** The command that lists who pays and does not use the AI. */
  list?: string;
};

/** A command stays on one line, so that people can copy it. */
const isCommand = (line: string) => line.startsWith('npx ');

/** The advice as a numbered list. */
export const adviceText = (advice: Advice[]) =>
  advice
    .map(({ title, lines }, index) => {
      const [first = '', ...rest] = wrap(title).split('\n');
      const text = [
        ...rest,
        ...lines.flatMap((line) => (isCommand(line) ? line : wrap(line).split('\n'))),
      ];
      return [
        styleText('bold', `${index + 1}. ${first}`),
        ...text.map((line) => `   ${line}`),
      ].join('\n');
    })
    .join('\n\n');

export const ownPrices: Source = {
  who: 'user',
  noPrice: 'no list price for',
  notes: [],
  list: 'npx revfloor unused --ids',
  estimate: `Estimate from list prices of ${date}. It ignores discounts, refunds, currencies\nand higher prices for long prompts.`,
};

/** The text that the command prints. Free users cost money by design, so they are counted apart. */
export function report(
  { bills, unknownModels }: Bills,
  settings: Settings,
  source = ownPrices,
  withAdvice = true,
): string {
  const { who } = source;
  const paying = bills.filter((bill) => bill.paid > 0n);
  const free = bills.filter((bill) => bill.paid === 0n);
  const below = paying.filter((bill) => bill.left < 0n);
  const parts = [
    `${count(bills.length, who)}, last 30 days${settings.storeFee > 0n ? `, store fee ${settings.storeFee}%` : ''}`,
    ...drawing(paying, who),
  ];

  if (below.length > 0) {
    parts.push(table('below the floor', below.slice(0, MAX_ROWS)));
    const more = below.length - MAX_ROWS;
    if (more > 0) parts.push(`and ${more} more`);
    const lost = formatCents(-sum(below.map((bill) => bill.left)));
    parts.push(
      styleText(
        'bold',
        `${count(below.length, `${who} loses`, `${who}s lose`)} you ${loss(lost)} a month.`,
      ),
    );
  } else if (paying.length > 0) {
    const unsure = paying.filter((bill) => !bill.complete).length;
    parts.push(
      unsure === 0
        ? `No paying ${who} is below the floor. These leave you the least:`
        : `We can't price all the AI that ${count(unsure, `paying ${who}`)} used, so some may be below the\nfloor. These leave you the least:`,
    );
    parts.push(table(who, paying.slice(0, 3)));
  }
  if (free.length > 0) {
    const cost = formatCents(toCents(sum(free.map((bill) => bill.pico))));
    parts.push(
      `${count(free.length, `free ${who} costs`, `free ${who}s cost`)} you ${cost} a month.`,
    );
  }
  if (bills.some((bill) => !bill.complete)) {
    const names = [...unknownModels].map(plain).join(', ');
    const reason = names ? `${source.noPrice} ${names}` : 'calls stored without token counts';
    parts.push(`Not counted: ${reason}.\nWhere you see > or <, the real cost is higher.`);
  }
  parts.push(...source.notes);
  const advice = withAdvice ? advise({ bills, settings, ...source }) : [];
  if (advice.length > 0) parts.push(styleText('dim', 'what you can do'), adviceText(advice));
  parts.push(styleText('dim', source.estimate));
  return parts.join('\n\n');
}
