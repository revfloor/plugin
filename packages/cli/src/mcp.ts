import { type CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { formatCents, parsePrice } from './bill.ts';
import { atLimit, type Numbers, type ReadNumbers, reportOf, totals } from './numbers.ts';
import { plain } from './text.ts';

const amount = (what: string) =>
  z.string().max(12).describe(`${what}, in US dollars, such as "25" or "24.99"`);

function cents(text: string): bigint {
  const value = parsePrice(text);
  if (value === undefined) throw new Error('The amount should look like 25 or 24.99.');
  return value;
}

const people = (count: number, who: string) => `${count} ${who}${count === 1 ? '' : 's'}`;

/** Says it when some costs are missing, so nobody takes the answer for the whole truth. */
const caveat = (numbers: Numbers) => {
  const { incomplete } = totals(numbers);
  return incomplete > 0
    ? [`The AI of ${incomplete} of them could not be priced in full, so the real cost is higher.`]
    : [];
};

async function answer(write: () => Promise<string[]>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: (await write()).join('\n') }] };
  } catch (error) {
    const text = plain(error instanceof Error ? error.message : String(error));
    return { content: [{ type: 'text', text }], isError: true };
  }
}

/** Three questions, all read only. None of them can approve a query or change a price or a limit. */
export function mcpServer(read: ReadNumbers, version: string): McpServer {
  const server = new McpServer(
    { name: 'revfloor', version },
    {
      instructions:
        'Revfloor compares what each user of an app paid in the last 30 days with what their AI cost. Amounts are estimates in US dollars. It only reads: it changes no price and sets no limit.',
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
        return [
          `With ${plain(plan)} at ${formatCents(tried)} a month, if everybody stays:`,
          `- left after fees and AI: ${formatCents(after.left)}, now ${formatCents(before.left)}`,
          `- costing more than they pay: ${people(after.below.length, then.who)}, now ${before.below.length}`,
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
          `A limit of ${formatCents(most)} of AI a month would stop ${stopped} of ${people(of, `paying ${numbers.who}`)} and save ${formatCents(saved)}.`,
          ...caveat(numbers),
        ];
      }),
  );
  return server;
}

export const serveMcp = (read: ReadNumbers, version: string) =>
  serveStdio(() => mcpServer(read, version));
