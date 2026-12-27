import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type AdviceInput, advise, canLeave, joining, leftAt, raiseFor } from '../src/advice.ts';
import { type Bill, feeOf, makeBill, makeBills, PICO_PER_CENT, toCents } from '../src/bill.ts';
import { costFile } from '../src/cost-file.ts';
import { demoSettings, demoUsage } from '../src/demo.ts';
import { numbersFrom } from '../src/numbers.ts';
import { spendReport } from '../src/spend.ts';
import { unusedReport } from '../src/unused.ts';

const settings = { plans: { pro: 2000n, max: 10_000n }, storeFee: 15n };
let next = 0;
const bill = (cents: bigint, change: Partial<Bill> = {}): Bill =>
  makeBill(
    {
      user: `u${next++}`,
      paid: 2000n,
      plan: 'pro',
      pico: cents * PICO_PER_CENT,
      complete: true,
      usedAi: cents > 0n,
      ...change,
    },
    settings.storeFee,
  );
const many = (count: number, cents: bigint, change?: Partial<Bill>) =>
  Array.from({ length: count }, () => bill(cents, change));
const advice = (bills: Bill[], more: Partial<AdviceInput> = {}) =>
  advise({ bills, settings, who: 'user', ...more });
const titles = (bills: Bill[], more?: Partial<AdviceInput>) =>
  advice(bills, more).map(({ title }) => title);

/** Random numbers that are the same in every run. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

describe('advice', () => {
  it('says what the example users would have saved and brought in', () => {
    const { bills } = makeBills(demoUsage, demoSettings);
    const [limit, higher, raise, ...rest] = advise({ bills, settings: demoSettings, who: 'user' });
    expect(limit?.lines[0]).toContain('stopped 3 of 24 users and saved $107.67');
    expect(higher?.lines[0]).toContain('from $112.67 to $184.71');
    expect(raise?.title).toBe('Raise pro from $100.00 to $106.00');
    expect(raise?.lines.join(' ')).toContain('up to 2 of the 24 users leave');
    expect(rest).toEqual([]);
  });

  it('has nothing to say when nobody loses money and everybody uses the AI', () => {
    expect(advice(many(5, 100n))).toEqual([]);
    expect(advice([])).toEqual([]);
  });

  it('starts from the price when most people on a plan cost too much', () => {
    expect(titles([...many(3, 3000n), ...many(2, 100n)])[0]).toMatch(/^Raise pro/);
  });

  it('does not double the price for everybody because of one person', () => {
    const found = titles([...many(3, 100n), bill(50_000n)]);
    expect(found).toHaveLength(2);
    expect(found.join()).not.toContain('Raise');
    expect(found[1]).toBe('Offer that user a higher plan');
  });

  it('starts from the plan that loses the most, and names the others', () => {
    const plans = { a: 2000n, b: 2000n, c: 2000n, d: 2000n, e: 2000n };
    const bills = Object.keys(plans).flatMap((plan, index) => [
      ...many(4, 100n, { plan }),
      bill(2000n + BigInt(index) * 100n, { plan }),
    ]);
    const found = advise({ bills, settings: { plans, storeFee: 15n }, who: 'user' });
    expect(found[0]?.title).toContain('on e to');
    const last = found.at(-1);
    expect(last?.title).toBe('Then look at 2 more plans where you lose less');
    expect(last?.lines).toEqual(['b: $4.00 a month', 'a: $3.00 a month']);
  });

  it('has no plan to change when the payments are amounts', () => {
    const bills = [bill(3000n, { plan: undefined }), bill(100n, { plan: undefined })];
    expect(titles(bills, { who: 'customer' })).toEqual([
      'Limit the AI of each customer to what they pay, after the store fee',
      'Agree on a higher price with that customer',
    ]);
  });

  it('looks at free users only when they cost more than the losses', () => {
    const free = [
      ...many(9, 10n, { paid: 0n, plan: undefined }),
      bill(500n, { paid: 0n, plan: undefined }),
    ];
    expect(advice([...many(3, 100n), ...free])).toEqual([
      {
        title: 'Limit the AI of your free users',
        lines: ['They cost you $5.90 a month. 1 of 10 users makes up half of it or more.'],
      },
    ]);
    expect(titles([...many(3, 100n), bill(5000n), ...free]).join()).not.toContain('free');
  });

  it('counts who pays and used no AI, and says when it cannot be sure', () => {
    const bills = [...many(3, 0n), ...many(2, 100n), bill(0n, { paid: 0n, plan: undefined })];
    const [found] = advice(bills, { nameless: true });
    expect(found?.title).toBe('Show the AI to the 3 users who pay and did not use it');
    expect(found?.lines.join(' ')).toContain('3 of 5 paying users');
    expect(found?.lines.join(' ')).toContain('$1.00 a month on average');
    expect(found?.lines.join(' ')).toContain('Some calls have no user');
    // When nobody at all used it, the ids are more likely wrong.
    expect(advice(many(3, 0n))).toEqual([]);
  });

  it('does not present unknown costs as known ones', () => {
    const unknown = bill(4000n, { complete: false });
    const text = JSON.stringify(advice([...many(9, 100n), unknown]));
    expect(text).toContain('stopped at least 1 of 10 users and saved at least $23.00');
    expect(text).toContain('have to pay at least $47.06');
    expect(text).toContain('The AI of 1 user could not be priced in full');
    const amounts = [unknown, bill(100n)].map((one) => ({ ...one, plan: undefined }));
    expect(JSON.stringify(advice(amounts))).toContain('have to pay at least $47.06');

    // Nobody whose AI has no price is in the average, and without anybody there is none.
    const free = bill(0n, { complete: false, usedAi: true });
    expect(advice([free, bill(0n)])[0]?.lines[0]).toBe(
      'That is 1 of 2 paying users in the last 30 days.',
    );
    expect(advice([free, bill(0n), bill(200n)])[0]?.lines[0]).toContain('$2.00 a month');
  });

  it('keeps the names of plans from writing on the screen', () => {
    const plan = 'pro\u001b[2J';
    const bills = [...many(3, 100n, { plan }), bill(3000n, { plan })];
    const found = advise({
      bills,
      settings: { ...settings, plans: { [plan]: 2000n } },
      who: 'user',
    });
    expect(JSON.stringify(found)).not.toContain('\\u001b');
  });

  it('agrees with a slow count on made-up apps', () => {
    const pick = random(7);
    for (let round = 0; round < 1500; round += 1) {
      const storeFee = BigInt([0, 3, 15, 30, 99][pick(5)] ?? 0);
      const price = BigInt(1 + pick(20_000));
      const bills = Array.from({ length: 1 + pick(40) }, () =>
        makeBill(
          {
            user: 'x',
            paid: price,
            plan: 'pro',
            pico: BigInt(pick(30_000)) * (PICO_PER_CENT / 7n),
            complete: true,
            usedAi: true,
          },
          storeFee,
        ),
      );
      const kept = (at: bigint, users = bills) =>
        users.reduce((total) => total + at - feeOf(at, storeFee), 0n) -
        toCents(users.reduce((total, user) => total + user.pico, 0n));
      expect(leftAt(bills, price, storeFee)).toBe(kept(price));

      const missing = BigInt(1 + pick(5000));
      const raised = raiseFor(bills, price, storeFee, missing);
      expect((raised - price) % 100n).toBe(0n);
      expect(kept(raised) - kept(price)).toBeGreaterThanOrEqual(missing);
      if (raised > price) expect(kept(raised - 100n) - kept(price)).toBeLessThan(missing);

      const [before, after] = [kept(price), kept(raised)];
      const leave = canLeave(bills.length, before, after);
      if (before <= 0n) expect(leave).toBeUndefined();
      else if (leave !== undefined) {
        const users = BigInt(bills.length);
        const stay = (gone: number) => after * (users - BigInt(gone));
        expect(stay(leave)).toBeGreaterThanOrEqual(before * users);
        expect(stay(leave + 1)).toBeLessThan(before * users);
      }
    }
  });

  it('says how many more people a lower price needs', () => {
    expect(joining(10, 1000n, 500n, 'user')[0]).toContain('10 more average users');
    expect(joining(10, 1000n, 1001n, 'user')).toEqual([]);
    // At a price that leaves nothing, no number of people is enough.
    expect(joining(10, 1000n, 0n, 'user')).toEqual([]);
  });
});

describe('who pays and used no AI', () => {
  const folder = mkdtempSync(join(tmpdir(), 'revfloor-'));
  const file = (name: string, text: string) => writeFileSync(join(folder, name), text);
  file('revfloor.json', '{"plans": {"pro": "20.00", "max": "100.00"}, "storeFeePercent": 15}');
  file('plans.csv', 'user_id,plan\nana,pro\nben,pro\n=cmd(),pro\n"a,b",max\n+39333,pro\nfree,\n');
  file('costs.csv', 'user_id,cost\nana,2\nzed,1\n,3\n');
  const read = (ids: boolean) =>
    numbersFrom(folder, { spend: costFile('costs.csv'), paid: 'plans.csv', by: 'user', ids })();

  it('lists them as a CSV, the ones who pay the most first', async () => {
    const { text, note } = unusedReport(await read(true));
    expect(text).toBe(
      'user_id,plan,paid\n"a,b",max,100.00\nben,pro,20.00\n\'=cmd(),pro,20.00\n+39333,pro,20.00',
    );
    expect(note).toBe(
      '4 of 5 paying users used no AI in the last 30 days.\nSome calls have no user, so some of them may have used it after all.\nThe AI use of 1 other user matches nobody in your payments. Check that the ids are written the same way on both sides.\n1 id could run as a formula in a spreadsheet or had hidden characters, so the file has a changed copy.',
    );
  });

  it('hides the ids unless asked', async () => {
    const { text, note } = unusedReport(await read(false));
    expect(text).toBeUndefined();
    expect(note).toContain('A person can save them from a terminal:');
    expect(note).not.toContain('=cmd');
  });

  it('is in the report, with the command that lists them', async () => {
    const { text = '' } = await spendReport(folder, costFile('costs.csv'), {
      paid: 'plans.csv',
      by: 'user',
    });
    expect(text).toContain('Show the AI to the 4 users who pay and did not use it');
    expect(text).toContain(
      '\n   npx revfloor unused --ids --costs costs.csv --paid plans.csv > people.csv\n',
    );
  });

  it('keeps ids that start with a dash, and counts a line at $0 as no use', async () => {
    file('dash.csv', 'user_id,plan\nana,pro\n-OaBcD12,pro\nzero,pro\nmodel,pro\n');
    file('zero.csv', 'user_id,cost,model\nana,2,m\nzero,0,\nmodel,0,m\n');
    const read = numbersFrom(folder, {
      spend: costFile('zero.csv'),
      paid: 'dash.csv',
      by: 'user',
      ids: true,
    });
    const { text, note } = unusedReport(await read());
    expect(text).toBe('user_id,plan,paid\n-OaBcD12,pro,20.00\nzero,pro,20.00');
    expect(note).toBe('2 of 4 paying users used no AI in the last 30 days.');
  });

  it('writes only the list to the file', () => {
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const run = (...args: string[]) =>
      spawnSync(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings', cli, 'unused', ...args],
        { cwd: folder, encoding: 'utf8' },
      );
    const { stdout, stderr, status } = run('--ids', '--costs', 'costs.csv', '--paid', 'plans.csv');
    expect(stdout.split('\n')[0]).toBe('user_id,plan,paid');
    expect(stderr).toContain('4 of 5 paying users');
    expect(status).toBe(0);
    expect(run('--costs', 'none.csv', '--paid', 'plans.csv').status).toBe(1);
    expect(run('--demo').stderr).toContain('0 of 24 paying users');
  });
});
