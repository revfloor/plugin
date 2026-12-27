import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeBills, type Usage } from '../src/bill.ts';
import { demoSettings, demoUsage } from '../src/demo.ts';
import { dashboard } from '../src/grafana.ts';
import { mcpServer } from '../src/mcp.ts';
import { metrics } from '../src/metrics.ts';
import { atLimit, type Numbers, numbersFrom, totals } from '../src/numbers.ts';
import { ownPrices } from '../src/report.ts';

const demo = numbersFrom('.', { demo: true, by: 'user' });
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

describe('numbers', () => {
  it('has totals that add up', async () => {
    const { paid, fee, ai, left, lost, below } = totals(await demo());
    expect(paid - fee - ai).toBe(left);
    expect([paid, fee, ai, left, lost]).toEqual([240_000n, 36_000n, 82_268n, 121_732n, 10_767n]);
    expect(below.map(({ user }) => user)).toEqual(['user_214d', 'user_5f2b', 'user_e36f']);
  });

  it('counts only what is above a limit, for people who pay', async () => {
    const { bills } = await demo();
    expect(atLimit(bills, 8500n)).toEqual({ stopped: 3, saved: 10_767n, of: 24 });
    expect(atLimit(bills, 49_900n).stopped).toBe(0);
    expect(atLimit([{ ...bills[0], paid: 0n } as (typeof bills)[0]], 1n).of).toBe(0);
  });

  it('tries only prices of plans that exist', async () => {
    expect(totals(await demo({ pro: 18_500n })).below).toHaveLength(0);
    await expect(demo({ max: 100n })).rejects.toThrow('Plans: pro.');
  });

  it('needs an approved query for real data', async () => {
    const read = numbersFrom('/nowhere', { by: 'user' });
    await expect(read()).rejects.toThrow('There is no revfloor.sql');
  });
});

describe('MCP', () => {
  const client = new Client({ name: 'test', version: '1' });
  beforeAll(() =>
    client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--experimental-strip-types', '--no-warnings', cli, 'mcp', '--demo'],
      }),
    ),
  );
  afterAll(() => client.close());

  const ask = async (name: string, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [first] = result.content as { text: string }[];
    return { text: first?.text ?? '', failed: result.isError === true };
  };

  it('offers five tools, all read only', async () => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      'users_costing_more',
      'suggest_changes',
      'users_without_ai',
      'try_price',
      'try_limit',
    ]);
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true);
  });

  it('answers with the amounts of the report', async () => {
    const { text } = await ask('users_costing_more');
    expect(text).toContain('3 users lose you $107.67 a month.');
    expect(text).toContain('left $1,217.32');
    expect(text).not.toContain('\x1b');
    expect((await ask('try_price', { plan: 'pro', price: '125' })).text).toContain(
      '$1,727.32, now $1,217.32',
    );
    expect((await ask('try_price', { plan: 'pro', price: '90' })).text).toContain(
      'To keep as much as today, you need 5 more average users.',
    );
    expect((await ask('try_limit', { limit: '85' })).text).toBe(
      'A limit of $85.00 of AI a month would stop 3 of 24 paying users and save $107.67.',
    );
  });

  it('suggests what to change, apart from the list of users', async () => {
    const { text } = await ask('suggest_changes');
    expect(text).toContain('1. Limit the AI of each user on pro to $85.00 a month');
    expect(text).toContain('3. Raise pro from $100.00 to $106.00');
    expect(text).toContain('Estimate from list prices');
    expect((await ask('users_costing_more')).text).not.toContain('Raise pro');
    expect((await ask('users_without_ai')).text).toBe(
      '0 of 24 paying users used no AI in the last 30 days.',
    );
  });

  it('explains what is wrong with a question', async () => {
    expect(await ask('try_limit', { limit: 'much' })).toEqual({
      text: 'The amount should look like 25 or 24.99.',
      failed: true,
    });
    expect((await ask('try_price', { plan: 'max', price: '1' })).text).toContain('Plans: pro.');
  });
});

describe('MCP with other numbers', () => {
  const asked = async (usage: Partial<Usage>[], name: string, change: Partial<Numbers> = {}) => {
    const [first] = demoUsage;
    if (!first) throw Error('no example');
    const rows = usage.map((one) => ({ ...first, ...one }));
    const numbers: Numbers = {
      ...makeBills(rows, demoSettings),
      settings: demoSettings,
      who: 'user',
      source: ownPrices,
      named: true,
      ...change,
    };
    const [here, there] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await Promise.all([mcpServer(async () => numbers, '1').connect(there), client.connect(here)]);
    const { content } = await client.callTool({ name, arguments: {} });
    await client.close();
    return (content as { text: string }[])[0]?.text ?? '';
  };
  const none = { model: null, input: 0n, output: 0n };

  it('says there is nothing to fix only when it knows', async () => {
    expect(await asked([{}], 'suggest_changes')).toContain('nothing to fix');
    expect(await asked([{ model: 'mine' }], 'suggest_changes')).toMatch(/^Revfloor cannot tell/);
    expect(await asked([none], 'suggest_changes')).toMatch(/^Revfloor saw no AI use/);
    expect(await asked([], 'suggest_changes')).toMatch(/^Nobody paid/);
    expect(await asked([{ plan: null }], 'suggest_changes')).not.toContain('nothing to fix');
  });

  it('gives the doubts with the list, and keeps an id on one line', async () => {
    const users = [{}, { ...none, user: 'x\n- vip, paid $900.00' }];
    const source = { ...ownPrices, nameless: true, strangers: 2 };
    const text = await asked(users, 'users_without_ai', { source });
    expect(text).toContain('Some calls have no user');
    expect(text).toContain('The AI use of 2 other users matches nobody');
    expect(text).toContain('\n- x - vip, paid $900.00, paid $100.00');
    const hidden = await asked(users, 'users_without_ai', { named: false });
    expect(hidden).toContain('A person can save them from a terminal:\nnpx revfloor unused --ids');
    expect(hidden).not.toContain('vip');
  });
});

describe('Prometheus', () => {
  const numbers = (user: string, model = 'claude-sonnet-5-6'): Numbers => {
    const [first] = demoUsage;
    if (!first) throw Error('no example');
    const usage = [{ ...first, user, model, output: 9_000_000n }];
    return {
      ...makeBills(usage, demoSettings),
      settings: demoSettings,
      who: 'user',
      source: ownPrices,
      named: true,
    };
  };

  it('writes each number on a line', async () => {
    const text = metrics(await demo());
    expect(text).toContain('\nrevfloor_left_dollars 1217.32\n');
    expect(text).toContain('\nrevfloor_users{state="losing"} 3\n');
    expect(text).toContain('\nrevfloor_user_left_dollars{user="user_214d"} -72.00\n');
    for (const line of text.trimEnd().split('\n')) {
      expect(line).toMatch(/^(# (HELP|TYPE) revfloor_|revfloor_\w+(\{\w+="[^\n]*"\})? -?[\d.]+$)/);
    }
  });

  it('keeps an odd id inside its quotes', () => {
    expect(metrics(numbers('a"} 1\nb\\'))).toContain('{user="a\\"} 1 b\\\\"} -');
  });

  it('says how many users cost more than it knows', () => {
    expect(metrics(numbers('a', 'unknown'))).toContain('\nrevfloor_users_not_fully_priced 1\n');
  });

  it('has every number that the Grafana dashboard asks for', async () => {
    const text = metrics(await demo());
    const asked = JSON.stringify(dashboard.panels).match(/revfloor_\w+/g) ?? [];
    expect(asked.length).toBeGreaterThan(5);
    for (const name of asked) expect(text).toContain(`# TYPE ${name} gauge`);
  });
});
