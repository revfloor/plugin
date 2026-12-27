import { type CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { advise, joining, leftAt, staying, withoutAi } from './advice.ts';
import { formatCents, parsePrice } from './bill.ts';
import { atLimit, type Numbers, type ReadNumbers, reportOf, totals } from './numbers.ts';
import { adviceText } from './report.ts';
import { count, oneLine, plain } from './text.ts';
import { unusedLines } from './unused.ts';

/** How many people one answer lists. */
const MAX_LISTED = 100;

const amount = (what: string) =>
  z.string().max(12).describe(`${what}, in US dollars, such as "25" or "24.99"`);

function cents(text: string): bigint {
  const value = parsePrice(text);
  if (value === undefined) throw new Error('The amount should look like 25 or 24.99.');
  return value;
}

/** Says it when some costs are missing, so nobody takes the answer for the whole truth. */
const caveat = (numbers: Numbers) => {
  const { incomplete } = totals(numbers);
  return incomplete > 0
    ? [`The AI of ${incomplete} of them could not be priced in full, so the real cost is higher.`]
    : [];
};

/** Why there is no advice. Only one of the reasons is good news. */
function nothingToSuggest({ bills, who }: Numbers): string {
  const paying = bills.filter(({ paid }) => paid > 0n);
  if (paying.length === 0)
    return `Nobody paid in the last 30 days, so there is no price to look at.`;
  if (!paying.some(({ usedAi }) => usedAi)) {
    return `Revfloor saw no AI use of anybody who pays, so it cannot suggest anything. Check that the ids and the calls are the right ones.`;
  }
  const unsure = paying.filter(({ complete }) => !complete).length;
  if (unsure > 0) {
    return `Revfloor cannot tell. No paying ${who} costs more than they pay with the AI it could price, but ${count(unsure, who)} used AI without a known price, so the real cost is higher.`;
  }
  return `No paying ${who} costs more than they pay, so there is nothing to fix. To see what another price would leave, use try_price.`;
}

async function answer(write: () => Promise<string[]>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: (await write()).join('\n') }] };
  } catch (error) {
    const text = plain(error instanceof Error ? error.message : String(error));
    return { content: [{ type: 'text', text }], isError: true };
  }
}

/** Five questions, all read only. None of them can approve a query or change a price or a limit. */
export function mcpServer(read: ReadNumbers, version: string): McpServer {
  const server = new McpServer(
    { name: 'revfloor', version },
    {
      instructions:
        'Revfloor compares what each user of an app paid in the last 30 days with what their AI cost. Amounts are estimates in US dollars. It only reads: it changes no price and sets no limit. When someone asks how to earn more or what to change, start with suggest_changes, then compare other prices and limits with try_price and try_limit.',
    },
  );
  const annotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'users_costing_more',
    {
      title: 'Which users cost more than they pay',
      description:
        'Lists the users who cost more in AI and store fees than they paid in the last 30 days, with the amounts, and what they cost together.',
      annotations,
    },
    () =>
      answer(async () => {
        const numbers = await read();
        const { paid, fee, ai, left } = totals(numbers);
        const whole = `All together: paid ${formatCents(paid)}, store fees ${formatCents(fee)}, AI ${formatCents(ai)}, left ${formatCents(left)}.`;
        return [reportOf(numbers), '', whole];
      }),
  );

  server.registerTool(
    'suggest_changes',
    {
      title: 'What to change to keep more',
      description:
        'Suggests what to do about the numbers of the last 30 days: a limit or a price for each plan that loses money, how many users could leave before it stops paying off, and how many people pay without using the AI. It changes nothing.',
      annotations,
    },
    () =>
      answer(async () => {
        const numbers = await read();
        const advice = advise({ ...numbers.source, ...numbers });
        return advice.length > 0
          ? [adviceText(advice), '', ...caveat(numbers), numbers.source.estimate]
          : [nothingToSuggest(numbers)];
      }),
  );

  server.registerTool(
    'users_without_ai',
    {
      title: 'Who pays and does not use the AI',
      description:
        'Counts the users who paid in the last 30 days and used no AI, and lists them when the server was started with --ids.',
      annotations,
    },
    () =>
      answer(async () => {
        const numbers = await read();
        const { bills, named } = numbers;
        const users = withoutAi(bills);
        const shown = users.slice(0, MAX_LISTED);
        return [
          ...unusedLines(numbers),
          ...(users.length === 0
            ? []
            : named
              ? shown.map(({ user, paid }) => `- ${oneLine(user, 80)}, paid ${formatCents(paid)}`)
              : []),
          ...(named && users.length > MAX_LISTED ? [`and ${users.length - MAX_LISTED} more`] : []),
        ];
      }),
  );

  server.registerTool(
    'try_price',
    {
      title: 'Try another price',
      description:
        'Works out what the app would keep and how many users would still lose money if a plan had another monthly price and everybody stayed. It changes nothing.',
      inputSchema: z.object({
        plan: z.string().max(40).describe('The name of the plan, as in revfloor.json'),
        price: amount('The monthly price to try'),
      }),
      annotations,
    },
    ({ plan, price }) =>
      answer(async () => {
        const tried = cents(price);
        const [now, then] = await Promise.all([read(), read({ [plan]: tried })]);
        const [before, after] = [totals(now), totals(then)];
        const { storeFee, plans } = now.settings;
        const users = now.bills.filter((bill) => bill.paid > 0n && bill.plan === plan);
        const [kept, keeps] = [plans[plan] ?? 0n, tried].map((at) => leftAt(users, at, storeFee));
        return [
          `With ${oneLine(plan)} at ${formatCents(tried)} a month, if everybody stays:`,
          `- left after fees and AI: ${formatCents(after.left)}, now ${formatCents(before.left)}`,
          `- costing more than they pay: ${count(after.below.length, then.who)}, now ${before.below.length}`,
          ...staying(users.length, kept ?? 0n, keeps ?? 0n, now.who),
          ...joining(users.length, kept ?? 0n, keeps ?? 0n, now.who),
          ...caveat(now),
        ];
      }),
  );

  server.registerTool(
    'try_limit',
    {
      title: 'Try a limit on the AI of each user',
      description:
        'Works out how many paying users would reach a monthly limit on their AI and how much AI it would have saved in the last 30 days. It sets no limit.',
      inputSchema: z.object({ limit: amount('The most AI a user can use in a month') }),
      annotations,
    },
    ({ limit }) =>
      answer(async () => {
        const most = cents(limit);
        const numbers = await read();
        const { stopped, saved, of } = atLimit(numbers.bills, most);
        return [
          `A limit of ${formatCents(most)} of AI a month would stop ${stopped} of ${count(of, `paying ${numbers.who}`)} and save ${formatCents(saved)}.`,
          ...caveat(numbers),
        ];
      }),
  );
  return server;
}

export const serveMcp = (read: ReadNumbers, version: string) =>
  serveStdio(() => mcpServer(read, version));
