import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSpending } from '../src/litellm.ts';
import { paidPerUser, readPaymentFile, wordFor } from '../src/payments.ts';
import { report } from '../src/report.ts';
import { match, type Spend } from '../src/spend.ts';

const cent = 10_000_000_000n;
const spend = (user: string, cents: bigint, model = 'chat', calls = 1n): Spend => ({
  user,
  model,
  pico: cents * cent,
  calls,
});
const settings = { plans: { pro: 2000n, max: 5000n }, storeFee: 15n };

describe('payments file', () => {
  it('reads what a spreadsheet writes', () => {
    const text = '\uFEFFuser_id;Paid\r\n"a;1";"19,99"\r\n\r\nb;-5\r\n';
    expect(readPaymentFile(text)).toEqual([
      { user: 'a;1', plan: null, paid: 1999n },
      { user: 'b', plan: null, paid: -500n },
    ]);
  });

  it('takes customer_id too, and then speaks of customers', () => {
    const text = '\uFEFF"Customer_ID";paid\r\nacme;500';
    expect(readPaymentFile(text)).toEqual([{ user: 'acme', plan: null, paid: 50_000n }]);
    expect(wordFor(text)).toBe('customer');
    expect(wordFor('paid,customer_id\n1,a')).toBe('customer');
    expect(wordFor('user_id,paid\ncustomer_id,1')).toBe('user');
  });

  it('keeps empty cells and other columns in their place', () => {
    expect(readPaymentFile('note,plan,user_id\n,pro,a\nx,,b')).toEqual([
      { user: 'a', plan: 'pro' },
      { user: 'b', plan: null },
    ]);
  });

  it.each([
    ['id,paid\na,1', 'first line'],
    ['user_id,paid,plan\na,1,pro', 'first line'],
    ['user_id,paid\na,1,2', 'number of columns'],
    ['user_id,paid\n,1', 'has no id'],
    ['user_id,paid\na,1.234', 'an amount like'],
  ])('refuses %j', (text, message) => expect(() => readPaymentFile(text)).toThrow(message));

  it('subtracts refunds and counts a plan once', () => {
    const paid = readPaymentFile('user_id,paid\na,20\na,-20\nb,20\nb,20');
    expect(Object.fromEntries(paidPerUser(paid, settings))).toEqual({ a: 0n, b: 4000n });
    const plans = readPaymentFile('user_id,plan\na,pro\na,pro');
    expect(paidPerUser(plans, settings).get('a')).toBe(2000n);
    const both = readPaymentFile('user_id,plan\na,pro\na,max');
    expect(() => paidPerUser(both, settings)).toThrow('more than one plan');
  });
});

describe('spend and payments together', () => {
  const paid = new Map([
    ['a', 2000n],
    ['b', 2000n],
    ['refunded', 0n],
  ]);

  it('takes the store fee and the spend from what a user paid', () => {
    const rows = [spend('a', 1000n), spend('a', 800n, 'image'), spend('refunded', 10n)];
    const { bills } = match({ rows, total: 1810n * cent }, paid, 15n);
    expect(bills.map(({ user, left }) => [user, left])).toEqual([
      ['a', -100n],
      ['refunded', -10n],
      ['b', 1700n],
    ]);
  });

  it('speaks of customers, and leaves out a store fee of 0', () => {
    const fees = new Map([
      ['a', 50_000n],
      ['b', 0n],
    ]);
    const bills = match({ rows: [spend('a', 94_200n), spend('b', 5n)], total: 0n }, fees, 0n);
    const text = report(
      bills,
      { plans: {}, storeFee: 0n },
      {
        who: 'customer',
        noPrice: '',
        notes: [],
        estimate: '',
      },
    );
    expect(text).toContain('2 customers, last 30 days\n');
    expect(text).toContain('1 customer loses you $442.00 a month.');
    expect(text).toContain('1 free customer costs you $0.05 a month.');
    expect(text).not.toContain('user');
  });

  it('marks users of a model that LiteLLM has no price for', () => {
    const rows = [spend('a', 0n, 'mine'), spend('b', 5n)];
    const { bills, unknownModels } = match({ rows, total: 5n * cent }, paid, 15n);
    expect([...unknownModels]).toEqual(['mine']);
    expect(bills.find(({ user }) => user === 'a')?.complete).toBe(false);
    expect(bills.find(({ user }) => user === 'b')?.complete).toBe(true);
  });

  it('accepts $0 for an answer from the cache and for a failed call', () => {
    const rows = [spend('a', 0n), spend('b', 5n), spend('a', 0n, 'broken', 0n)];
    expect(match({ rows, total: 5n * cent }, paid, 15n).unknownModels.size).toBe(0);
  });

  it('keeps spend apart when nobody can be billed for it', () => {
    const rows = [spend('a', 5n), spend('visitor', 7n)];
    const result = match({ rows, total: 20n * cent }, paid, 15n);
    expect(result.strangers).toEqual({ users: 1, pico: 7n * cent });
    expect(result.nameless).toBe(8n * cent);
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('on a real PostgreSQL', () => {
  const sql = async (text: string) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query(text).finally(() => client.end());
  };
  const drop = 'DROP TABLE IF EXISTS "LiteLLM_DailyEndUserSpend", "LiteLLM_DailyUserSpend"';
  // The columns and types that LiteLLM 1.115.0 creates.
  const columns =
    'date text, model text, spend double precision, successful_requests bigint DEFAULT 1';
  beforeAll(() =>
    sql(`${drop};
      CREATE TABLE "LiteLLM_DailyEndUserSpend" (end_user_id text, ${columns});
      CREATE TABLE "LiteLLM_DailyUserSpend" (user_id text, ${columns});
      INSERT INTO "LiteLLM_DailyEndUserSpend"
        SELECT 'a', to_char((now() AT TIME ZONE 'utc')::date - days, 'YYYY-MM-DD'), 'm', 0.0035
        FROM unnest(array[0, 29, 30]) days;
      INSERT INTO "LiteLLM_DailyUserSpend"
        SELECT NULL, date, model, spend * 2 FROM "LiteLLM_DailyEndUserSpend"`),
  );
  afterAll(() => sql(drop));

  it('adds up today and the 29 days before', async () => {
    expect(await readSpending(url ?? '', 'user')).toEqual({
      rows: [{ user: 'a', model: 'm', pico: 7_000_000_000n, calls: 2n, used: true }],
      total: 14_000_000_000n,
      nameless: false,
    });
  });

  it('counts somebody whose requests all failed, and calls at $0 without a user', async () => {
    const today = `to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD')`;
    await sql(`
      INSERT INTO "LiteLLM_DailyEndUserSpend" VALUES ('failed', ${today}, 'm', 0, 0);
      INSERT INTO "LiteLLM_DailyUserSpend" VALUES (NULL, ${today}, 'mine', 0, 5)`);
    const spending = await readSpending(url ?? '', 'user');
    expect(spending.nameless).toBe(true);
    const paid = new Map(['a', 'failed', 'nobody'].map((user) => [user, 2000n]));
    const used = match(spending, paid, 0n).bills.map(({ user, usedAi }) => [user, usedAi]);
    expect(Object.fromEntries(used)).toEqual({ a: true, failed: true, nobody: false });
  });

  it('says so when the database is not the one of LiteLLM', async () => {
    await expect(readSpending(url ?? '', 'customer')).rejects.toThrow('LITELLM_DATABASE_URL');
  });
});
