import { type Bill, feeOf, formatCents, PICO_PER_CENT, type Settings, toCents } from './bill.ts';
import { count, oneLine } from './text.ts';

/** One thing to do, and what the numbers of the last 30 days say about it. */
export type Advice = { title: string; lines: string[] };

const those = (n: number, who: string) => (n === 1 ? `that ${who}` : `those ${n} ${who}s`);

export type AdviceInput = {
  bills: Bill[];
  settings: Settings;
  who: 'user' | 'customer';
  /** True when some calls carried no id. People who seem not to use the AI may have made them. */
  nameless?: boolean;
  /** Ids with AI use that nobody in the payments has. */
  strangers?: number;
  /** The command that lists who pays and does not use the AI. */
  list?: string;
};

const MAX_PLANS = 3;
const sum = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n);
const isBelow = (bill: Bill) => bill.paid > 0n && bill.left < 0n;
const lostOn = (bills: Bill[]) => -sum(bills.filter(isBelow).map((bill) => bill.left));

/** What the users of one plan leave at a price, rounded once as in the totals. */
export const leftAt = (bills: Bill[], price: bigint, storeFee: bigint) =>
  BigInt(bills.length) * (price - feeOf(price, storeFee)) - toCents(sum(bills.map((b) => b.pico)));

/**
 * How many users can leave before the app keeps less than it did. We cannot know who would leave, so this
 * takes users who pay and cost like the average. Undefined when there is nothing to lose.
 */
export function canLeave(users: number, before: bigint, after: bigint): number | undefined {
  if (before <= 0n || after <= before) return undefined;
  return Number((BigInt(users) * (after - before)) / after);
}

/** The first price, going up a dollar at a time, that brings in at least `missing` more. */
export function raiseFor(bills: Bill[], price: bigint, storeFee: bigint, missing: bigint): bigint {
  const now = leftAt(bills, price, storeFee);
  const enough = (dollars: bigint) =>
    leftAt(bills, price + dollars * 100n, storeFee) - now >= missing;
  // A close guess from below, because the fee is rounded for each user.
  let dollars = missing / (BigInt(bills.length) * (100n - storeFee));
  if (dollars > 0n) dollars -= 1n;
  while (!enough(dollars)) dollars += 1n;
  return price + dollars * 100n;
}

/** The price at which someone covers the store fee and their own AI. */
function priceToCover(bill: Bill, storeFee: bigint): bigint {
  const ai = toCents(bill.pico);
  let price = (ai * 100n) / (100n - storeFee);
  while (price - feeOf(price, storeFee) < ai) price += 1n;
  return price;
}

/** What these people would have to pay. It is more when part of their AI has no price. */
function toCover(below: Bill[], storeFee: bigint): string {
  const needed = below.map((bill) => priceToCover(bill, storeFee)).sort((a, b) => Number(a - b));
  const [least = 0n, most = 0n] = [needed[0], needed.at(-1)];
  const amount =
    least === most ? formatCents(least) : `from ${formatCents(least)} to ${formatCents(most)}`;
  const atLeast = below.some((bill) => !bill.complete) ? 'at least ' : '';
  return `They would have to pay ${atLeast}${amount} a month to cover their own AI.`;
}

const unpriced = (bills: Bill[], who: string) => {
  const unsure = bills.filter((bill) => !bill.complete).length;
  return unsure > 0
    ? [
        `The AI of ${count(unsure, who)} could not be priced in full, so you may need more than this.`,
      ]
    : [];
};

/** Why somebody who seems not to use the AI may have used it after all. */
export const doubts = ({
  who,
  nameless,
  strangers = 0,
}: Pick<AdviceInput, 'who' | 'nameless' | 'strangers'>) => [
  ...(nameless ? [`Some calls have no ${who}, so some of them may have used it after all.`] : []),
  ...(strangers > 0
    ? [
        `The AI use of ${count(strangers, `other ${who}`)} matches nobody in your payments. Check that the ids are written the same way on both sides.`,
      ]
    : []),
];

export function staying(users: number, before: bigint, after: bigint, who: string): string[] {
  const leave = canLeave(users, before, after);
  if (leave === undefined) return [];
  return leave === 0
    ? [`If even one average ${who} leaves, you keep less than today.`]
    : [
        `You still keep at least as much as today if up to ${leave} of the ${count(users, who)} leave, counting them as average.`,
      ];
}

/** For a lower price: how many more users like these make up for it. */
export function joining(users: number, before: bigint, after: bigint, who: string): string[] {
  if (after >= before || after <= 0n) return [];
  const missing = BigInt(users) * (before - after);
  const more = Number((missing + after - 1n) / after);
  return [`To keep as much as today, you need ${count(more, `more average ${who}`)}.`];
}

function forPlan(name: string, bills: Bill[], { settings, who }: AdviceInput): Advice[] {
  const { storeFee, plans } = settings;
  const price = plans[name] ?? 0n;
  const plan = oneLine(name);
  const unsure = unpriced(bills, who);
  const atLeast = unsure.length > 0 ? 'at least ' : '';
  const below = bills.filter(isBelow);
  const lost = lostOn(bills);
  const limit = price - feeOf(price, storeFee);

  const cap: Advice = {
    title: `Limit the AI of each ${who} on ${plan} to ${formatCents(limit)} a month`,
    lines: [
      `That is what ${formatCents(price)} leaves${storeFee > 0n ? ' after the store fee' : ''}. It would have stopped ${atLeast}${below.length} of ${count(bills.length, who)} and saved ${atLeast}${formatCents(lost)}.`,
    ],
  };

  const raised = raiseFor(bills, price, storeFee, lost);
  const [before, after] = [leftAt(bills, price, storeFee), leftAt(bills, raised, storeFee)];
  const still = bills.filter(
    (bill) => toCents(bill.pico) > raised - feeOf(raised, storeFee),
  ).length;
  const raise: Advice = {
    title: `Raise ${plan} from ${formatCents(price)} to ${formatCents(raised)}`,
    lines: [
      `If everybody stays, you keep ${formatCents(after - before)} more a month, which makes up for the ${formatCents(lost)} you lose.`,
      ...unsure,
      ...staying(bills.length, before, after, who),
      ...(still > 0
        ? [
            `${atLeast ? 'At least ' : ''}${count(still, `${who} would`, `${who}s would`)} still cost more than they pay.`,
          ]
        : []),
    ],
  };
  // When most people cost too much, the price is wrong, and a limit would stop most of them.
  if (below.length * 2 > bills.length) return [raise, cap];

  const higher: Advice = {
    title: `Offer ${those(below.length, who)} a higher plan`,
    lines: [toCover(below, storeFee)],
  };
  // Nobody should double a price for everybody because of a few people.
  return raised > price * 2n ? [cap, higher] : [cap, higher, raise];
}

/** For payments that are amounts: there is no plan with a price to change. */
function withoutPlans(bills: Bill[], { settings, who }: AdviceInput): Advice[] {
  const below = bills.filter(isBelow);
  if (below.length === 0) return [];
  const atLeast = bills.some((bill) => !bill.complete) ? 'at least ' : '';
  return [
    {
      title: `Limit the AI of each ${who} to what they pay${settings.storeFee > 0n ? ', after the store fee' : ''}`,
      lines: [
        `It would have stopped ${atLeast}${below.length} of ${count(bills.length, who)} and saved ${atLeast}${formatCents(lostOn(bills))}.`,
      ],
    },
    {
      title:
        who === 'customer'
          ? `Agree on a higher price with ${those(below.length, who)}`
          : `Offer ${those(below.length, who)} a higher plan`,
      lines: [toCover(below, settings.storeFee)],
    },
  ];
}

/** Free users are worth a look only when they cost more than the paying ones who lose money. */
function forFree(bills: Bill[], { who }: AdviceInput): Advice[] {
  const free = bills.filter((bill) => bill.paid === 0n);
  const all = sum(free.map((bill) => bill.pico));
  if (toCents(all) === 0n || toCents(all) <= lostOn(bills)) return [];
  const amounts = free.map((bill) => bill.pico).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  let heavy = 0;
  for (let part = 0n; part * 2n < all; heavy += 1) part += amounts[heavy] ?? 0n;
  return [
    {
      title: `Limit the AI of your free ${who}s`,
      lines: [
        `They cost you ${free.every((bill) => bill.complete) ? '' : 'at least '}${formatCents(toCents(all))} a month. ${heavy} of ${count(free.length, who)} ${heavy === 1 ? 'makes' : 'make'} up half of it or more.`,
      ],
    },
  ];
}

/** Paying people for whom we saw no AI at all, the ones who pay the most first. */
export const withoutAi = (bills: Bill[]) =>
  bills
    .filter((bill) => bill.paid > 0n && !bill.usedAi)
    .sort((a, b) => (a.paid < b.paid ? 1 : a.paid > b.paid ? -1 : 0));

function forUnused(bills: Bill[], input: AdviceInput): Advice[] {
  const { who, list } = input;
  const paying = bills.filter((bill) => bill.paid > 0n);
  const unused = withoutAi(bills);
  const active = paying.filter((bill) => bill.usedAi);
  // When nobody uses it, the ids or the query are more likely wrong than everybody's habits.
  if (unused.length === 0 || active.length === 0) return [];
  // AI without a price is not free, so people who used some do not count for the average.
  const priced = active.filter((bill) => bill.complete);
  const each =
    priced.length > 0 ? sum(priced.map((bill) => bill.pico)) / BigInt(priced.length) : 0n;
  const cost = each < PICO_PER_CENT / 2n ? 'less than $0.01' : formatCents(toCents(each));
  return [
    {
      title: `Show the AI to the ${unused.length === 1 ? `${who} who pays` : `${unused.length} ${who}s who pay`} and did not use it`,
      lines: [
        `That is ${unused.length} of ${count(paying.length, `paying ${who}`)} in the last 30 days.${each > 0n ? ` Someone who does use it costs you ${cost} a month on average.` : ''}`,
        ...doubts(input),
        ...(list ? ['To save who they are, run this yourself in a terminal:', list] : []),
      ],
    },
  ];
}

/**
 * What to do about the numbers, in the order to look at it. Everything comes from the last 30 days: it does
 * not know how people would react, so it says what would have happened and how many could leave.
 */
export function advise(input: AdviceInput): Advice[] {
  const { bills } = input;
  const paying = bills.filter((bill) => bill.paid > 0n);
  const plans = Map.groupBy(
    paying.filter((bill) => bill.plan !== undefined),
    (bill) => bill.plan ?? '',
  );
  const losing = [...plans]
    .map(([name, users]) => ({ name, users, lost: lostOn(users) }))
    .filter(({ lost }) => lost > 0n)
    .sort((a, b) => (a.lost < b.lost ? 1 : -1));
  return [
    ...losing.slice(0, MAX_PLANS).flatMap(({ name, users }) => forPlan(name, users, input)),
    ...(losing.length > MAX_PLANS
      ? [
          {
            title: `Then look at ${count(losing.length - MAX_PLANS, 'more plan')} where you lose less`,
            lines: losing
              .slice(MAX_PLANS)
              .map(({ name, lost }) => `${oneLine(name)}: ${formatCents(lost)} a month`),
          },
        ]
      : []),
    ...withoutPlans(
      paying.filter((bill) => bill.plan === undefined),
      input,
    ),
    ...forFree(bills, input),
    ...forUnused(bills, input),
  ];
}
