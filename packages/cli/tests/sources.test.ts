import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { costFile, parseCost, readCostFile } from '../src/cost-file.ts';
import { lastDays } from '../src/http.ts';
import { type Access, langfuse, readLangfuse } from '../src/langfuse.ts';
import { numbersFrom, totals } from '../src/numbers.ts';
import { match, spendReport } from '../src/spend.ts';
import { readGateway, vercel } from '../src/vercel.ts';

const folder = mkdtempSync(join(tmpdir(), 'revfloor-'));
const file = (name: string, text: string) => writeFileSync(join(folder, name), text);
file('revfloor.json', '{"plans": {"pro": "20.00"}, "storeFeePercent": 15}');
file('paid.csv', 'user_id,paid\nana,20\nben,20\ncarl,0\n');
file('plans.csv', 'user_id,plan\nana,pro\nben,pro\ncarl,\n');
file('costs.csv', 'user_id,cost\nana,25.5\nben,1.004\nben,0.001\ncarl,0.3\nzoe,2\n,0.75\n');

describe('costs file', () => {
  it.each([
    ['0.000123', '.', 123_000_000n],
    ['$12', '.', 12_000_000_000_000n],
    ['1.2e-05', '.', 12_000_000n],
    ['1E+2', '.', 100_000_000_000_000n],
    ['0,5', ',', 500_000_000_000n],
    // Half a pico-dollar goes up, and less is nothing.
    ['0.0000000000005', '.', 1n],
    ['4e-13', '.', 0n],
  ] as const)('reads %s', (text, mark, pico) => expect(parseCost(text, mark)).toBe(pico));

  it.each(['', '-1', 'abc', '1,234.50', '1.2.3', '€5', 'NaN', '0x10', '1e999'])(
    'refuses "%s"',
    (text) => expect(parseCost(text, '.')).toBeUndefined(),
  );

  it('does not take a comma between thousands for a decimal one', () => {
    expect(() => readCostFile('user_id,cost\na,"1,234"')).toThrow('Line 2 of the costs file needs');
    expect(() => readCostFile('user_id;cost\na;0,5\nb;1.234')).toThrow('Line 3');
    expect(readCostFile('user_id;cost\na;0,5').total).toBe(500_000_000_000n);
  });

  it('keeps a line without an id as spend of nobody', () => {
    const { rows, total } = readCostFile(
      '\uFEFFmodel,Cost,Customer_ID\r\ngpt,1,a\r\n\r\ngpt,2,\r\n',
    );
    expect(rows).toEqual([{ user: 'a', model: 'gpt', pico: 10n ** 12n, calls: 1n }]);
    expect(total).toBe(3n * 10n ** 12n);
  });

  it('keeps the values out of its messages', () => {
    expect(() => readCostFile('user_id,cost\nana@example.com,secret')).toThrow(
      /^(?!.*(ana|secret))/,
    );
    expect(() => readCostFile('user,cost\na,1')).toThrow('The first line of the costs file');
    expect(() => readCostFile('user_id,cost\na,1,2')).toThrow('number of columns');
  });

  it('gives a report with what it could not place', async () => {
    const { text = '' } = await spendReport(folder, costFile('costs.csv'), {
      paid: 'paid.csv',
      by: 'user',
      ids: true,
    });
    expect(text).toContain('1 user loses you $8.50 a month.');
    expect(text).toContain('1 free user costs you $0.30 a month.');
    expect(text).toContain('Your costs file has 1 user who is not in your payments');
    expect(text).toContain('$0.75 of spend has no user.');
    expect(text).not.toContain('LiteLLM');
  });

  it('tries another price, for MCP and Grafana', async () => {
    const read = numbersFrom(folder, {
      spend: costFile('costs.csv'),
      paid: 'plans.csv',
      by: 'user',
    });
    const now = totals(await read());
    expect([now.paid, now.fee, now.ai, now.left]).toEqual([4000n, 600n, 2681n, 719n]);
    expect(totals(await read({ pro: 3500n })).below).toHaveLength(0);
  });
});

describe('Vercel AI Gateway', () => {
  afterEach(() => vi.unstubAllGlobals());
  type Row = Record<string, unknown>;
  // The fields are those of the docs and of @ai-sdk/gateway 4.0.181.
  function gateway({ system = [], byok = [], all = [] }: Record<string, Row[]>) {
    const asked: URL[] = [];
    vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
      const url = new URL(address);
      asked.push(url);
      expect(init.headers).toEqual({ authorization: 'Bearer key' });
      const type = url.searchParams.get('credential_type');
      return Response.json({ results: type === 'system' ? system : type === 'byok' ? byok : all });
    });
    return asked;
  }

  it('asks for today and the 29 days before', async () => {
    expect(lastDays(Date.parse('2026-03-01T00:30:00Z'))).toEqual({
      first: '2026-01-31',
      last: '2026-03-01',
    });
    const asked = gateway({});
    await readGateway('key');
    expect(asked.map((url) => url.searchParams.get('group_by')).sort()).toEqual([
      'credential_type',
      'user',
      'user',
    ]);
  });

  it('takes the charge, and the market price for calls with your own keys', async () => {
    gateway({
      system: [
        { user: 'ana', total_cost: 0.1, market_cost: 9, request_count: 2 },
        { total_cost: 1, request_count: 1 },
      ],
      byok: [{ user: 'ana', total_cost: 0, market_cost: 0.2, request_count: 1 }],
      all: [
        { credential_type: 'system', total_cost: 1.1, market_cost: 10 },
        { credential_type: 'byok', total_cost: 0, market_cost: 0.2 },
      ],
    });
    const { rows, total } = await readGateway('key');
    expect(rows.map(({ user, pico }) => [user, pico])).toEqual([
      ['ana', 100_000_000_000n],
      ['ana', 200_000_000_000n],
    ]);
    expect(total).toBe(1_300_000_000_000n);
  });

  it('does not count calls without a price as free', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'key');
    gateway({
      system: [{ user: 'ana', total_cost: 1, request_count: 1 }],
      byok: [{ user: 'ben', total_cost: 0, request_count: 4 }],
      all: [{ credential_type: 'system', total_cost: 1 }],
    });
    const { text } = await spendReport(folder, vercel, { paid: 'paid.csv', by: 'user' });
    expect(text).toContain('reported $0 for calls with your own keys and no market price');
    expect(text).not.toContain('of spend has no user');
  });

  it.each([
    [401, 'does not accept the key'],
    [403, 'Pro or Enterprise'],
    [500, '(500)'],
    [200, 'cannot read'],
  ])('explains an answer with status %i', async (status, message) => {
    vi.stubGlobal('fetch', async () => new Response('<html>', { status }));
    await expect(readGateway('key')).rejects.toThrow(message);
  });

  it('refuses amounts that are not amounts', async () => {
    gateway({ system: [{ user: 'a', total_cost: '1' }] });
    await expect(readGateway('key')).rejects.toThrow('cannot read');
  });

  it('never prints the key', async () => {
    await expect(readGateway('se\ncret')).rejects.toThrow(
      /^AI_GATEWAY_API_KEY is not a valid key\.$/,
    );
    vi.stubGlobal('fetch', async () => {
      throw new Error('Bearer key');
    });
    await expect(readGateway('key')).rejects.toThrow(/^Could not reach/);
  });
});

describe('Langfuse', () => {
  afterEach(() => vi.unstubAllGlobals());
  const access: Access = { url: 'https://lf.example', publicKey: 'pk', secretKey: 'sk' };
  type Row = { userId: string | null; providedModelName: string | null; cost: number };
  // It behaves as Langfuse 4.106.0 did: one filter, the most expensive first, at most 1,000 rows.
  function server(rows: Row[]) {
    const asked: string[][] = [];
    vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
      expect(init.headers).toEqual({ authorization: `Basic ${btoa('pk:sk')}` });
      const query = JSON.parse(new URL(address).searchParams.get('query') ?? '');
      const [filter] = query.filters;
      asked.push(filter?.value ?? []);
      const data = rows
        .filter(({ userId }) =>
          !filter ? true : filter.type === 'null' ? !userId : filter.value.includes(userId),
        )
        .sort((a, b) => b.cost - a.cost)
        .slice(0, query.config.row_limit)
        .map(({ cost, ...row }) => ({ ...row, sum_totalCost: cost, count_count: 1 }));
      return Response.json({ data });
    });
    return asked;
  }
  const chat = (userId: string | null, cost: number, providedModelName: string | null = 'm') => ({
    userId,
    providedModelName,
    cost,
  });

  it('needs one request for a small app', async () => {
    const asked = server([
      chat('ana', 2),
      chat(null, 1),
      chat('ben', 0, 'mine'),
      chat('ben', 0, null),
    ]);
    const { rows, total } = await readLangfuse(access, ['ana', 'ben']);
    expect(asked).toHaveLength(1);
    expect(total).toBe(3n * 10n ** 12n);
    // A step without a model is not a call, so it says nothing about prices.
    expect(rows.map(({ user, model, calls }) => [user, model, calls])).toEqual([
      ['ana', 'm', 1n],
      ['ben', 'mine', 1n],
      ['ben', '', 0n],
    ]);
  });

  it('does not say that somebody with a call without a model used no AI', async () => {
    server([chat('ana', 0, null)]);
    const spending = await readLangfuse(access, ['ana', 'ben']);
    const paid = new Map([
      ['ana', 2000n],
      ['ben', 2000n],
    ]);
    const { bills } = match(spending, paid, 15n);
    expect(bills.map(({ user, usedAi }) => [user, usedAi])).toEqual([
      ['ana', true],
      ['ben', false],
    ]);
  });

  it('knows of calls without a user that have no price', async () => {
    server([chat('ana', 2), chat(null, 0, 'mine')]);
    const spending = await readLangfuse(access, ['ana']);
    expect(match(spending, new Map([['ana', 2000n]]), 15n)).toMatchObject({
      nameless: 0n,
      hasNameless: true,
    });
    server([chat('ana', 2), chat(null, 0, null)]);
    expect((await readLangfuse(access, ['ana'])).nameless).toBe(false);
  });

  it('sends the keys from a file to the server that is set here', async () => {
    file('keys.env', 'LANGFUSE_PUBLIC_KEY=a\nLANGFUSE_SECRET_KEY=b\n');
    vi.stubEnv('LANGFUSE_BASE_URL', 'https://langfuse.internal.example');
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (address: string) => {
      asked.push(String(address));
      return new Response('{}', { status: 401 });
    });
    const run = spendReport(folder, langfuse, {
      paid: 'paid.csv',
      by: 'user',
      envFile: 'keys.env',
    });
    await expect(run).rejects.toThrow('does not accept the keys');
    expect(asked.every((one) => one.startsWith('https://langfuse.internal.example/'))).toBe(true);
    vi.unstubAllEnvs();
  });

  it('reads the source once, however many prices are tried', async () => {
    let reads = 0;
    const counted = costFile('costs.csv');
    const read = numbersFrom(folder, {
      spend: {
        ...counted,
        read: (...all) => {
          reads += 1;
          return counted.read(...all);
        },
      },
      paid: 'plans.csv',
      by: 'user',
    });
    for (const price of [2100n, 2200n, 2300n]) await read({ pro: price });
    await expect(read({ max: 1n })).rejects.toThrow('Plans: pro.');
    expect(totals(await read()).paid).toBe(4000n);
    expect(reads).toBe(1);
  });

  it('finds the users that do not fit in the first answer', async () => {
    const users = Array.from({ length: 1500 }, (_, i) => `u${i}`);
    const asked = server([
      ...users.map((user, i) => chat(user, i / 1000)),
      chat('stranger', 9),
      chat(null, 0.0001),
    ]);
    const { rows, total, partial } = await readLangfuse(access, users);
    expect(partial).toBe(true);
    expect(asked).toHaveLength(17);
    expect(new Set(rows.map(({ user }) => user)).size).toBe(1501);
    expect(rows).toHaveLength(1501);
    expect(total).toBe(1_133_250_100_000_000n);
  });

  it('asks again in halves when users have many models', async () => {
    const users = Array.from({ length: 60 }, (_, i) => `u${i}`);
    server(users.flatMap((user) => Array.from({ length: 30 }, (_, i) => chat(user, 1, `m${i}`))));
    const { rows, total } = await readLangfuse(access, users);
    expect(rows).toHaveLength(1800);
    expect(total).toBe(1800n * 10n ** 12n);
  });

  it.each([
    [401, 'LANGFUSE_BASE_URL'],
    [404, 'version 4'],
    [429, '100 reports a day'],
    [500, '(500)'],
    [200, 'cannot read'],
  ])('explains an answer with status %i', async (status, message) => {
    vi.stubGlobal('fetch', async () => new Response('<html>', { status }));
    await expect(readLangfuse(access, [])).rejects.toThrow(message);
  });

  it('does not take an address that hides another host', async () => {
    vi.stubEnv('LANGFUSE_BASE_URL', 'https://cloud.langfuse.com@evil.example');
    await expect(spendReport(folder, langfuse, { paid: 'paid.csv', by: 'user' })).rejects.toThrow(
      'LANGFUSE_BASE_URL should look like',
    );
    vi.unstubAllEnvs();
  });
});

describe('the command', () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', cli, ...args], {
      cwd: folder,
      encoding: 'utf8',
      env: { ...process.env, AI_GATEWAY_API_KEY: '' },
    });

  it('reads both files and hides the ids', () => {
    const { stdout, status } = run('csv', '--costs', 'costs.csv', '--paid', 'paid.csv');
    expect(status).toBe(0);
    expect(stdout).toContain('user 1');
    expect(stdout).not.toContain('ana');
  });

  it.each([
    [['csv'], 'add --costs'],
    [['vercel', '--paid', 'paid.csv'], 'AI_GATEWAY_API_KEY is not set'],
    [['csv', '--costs', 'costs.csv'], 'what each user pays'],
    [['report', '--costs', 'costs.csv'], '--costs works only'],
    [['litellm', '--costs', 'costs.csv'], '--costs works only'],
    [['mcp', '--litellm', '--vercel'], 'Choose one'],
    [['mcp', '--demo', '--costs', 'costs.csv'], 'Choose one'],
    [['vercel', '--by', 'customer'], '--by works only'],
    [['report', '--paid', 'paid.csv'], '--paid works only'],
  ])('%j says what is wrong', (args, message) => {
    const { stderr, status } = run(...args);
    expect(status).toBe(1);
    expect(stderr).toContain(message);
  });
});
