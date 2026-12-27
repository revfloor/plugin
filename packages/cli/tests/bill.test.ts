import { describe, expect, it } from 'vitest';
import { findPrice, makeBills, parsePrice, type Usage } from '../src/bill.ts';
import { demoSettings, demoUsage } from '../src/demo.ts';
import { report } from '../src/report.ts';

const row = (change: Partial<Usage>): Usage => ({
  user: 'a',
  plan: 'pro',
  model: 'claude-sonnet-5-6',
  input: 0n,
  cached: 0n,
  cacheWrite: 0n,
  output: 0n,
  complete: true,
  ...change,
});

describe('findPrice', () => {
  it.each([
    'claude-sonnet-5-6',
    'anthropic/claude-sonnet-5.6',
    'us.anthropic.claude-sonnet-5-6-v1:0',
    'Claude-Sonnet-5-6-20260901',
  ])('knows %s', (name) => expect(findPrice(name)?.input).toBe(2));

  it.each(['claude-sonnet-99', 'my-model', '', 'constructor'])('does not guess %j', (name) =>
    expect(findPrice(name)).toBeUndefined(),
  );
});

const settings = { plans: { pro: 2000n }, storeFee: 15n };

describe('makeBills', () => {
  it('knows who used the AI, also without tokens', () => {
    const rows = [
      row({ user: 'image', model: 'gpt-image-1' }),
      row({ user: 'nobody', model: null }),
      row({ user: 'lost', model: 'gpt-6.1-terra', complete: false }),
    ];
    const used = makeBills(rows, settings).bills.map(({ user, usedAi }) => [user, usedAi]);
    expect(Object.fromEntries(used)).toEqual({ image: true, nobody: false, lost: true });
    // An image without tokens is not free.
    const priced = makeBills(rows, settings).bills.map(({ user, complete }) => [user, complete]);
    expect(Object.fromEntries(priced)).toEqual({ image: false, nobody: true, lost: false });
  });

  it('adds up the models of one user before it rounds', () => {
    const rows = [row({ input: 2_000n }), row({ model: 'gpt-6.1-terra', input: 2_000n })];
    // 0.4 and 0.2 cents: each alone rounds to nothing.
    expect(makeBills(rows, settings).bills[0]?.cost).toBe(301n);
  });

  it('charges cache writes and reads at their own price', () => {
    const rows = [row({ cached: 1_000_000n, cacheWrite: 1_000_000n })];
    expect(makeBills(rows, settings).bills[0]?.cost).toBe(300n + 10n + 250n);
  });

  it('reports a model without a price instead of counting it as free', () => {
    const result = makeBills([row({ model: 'my-model', input: 5n })], settings);
    const text = report(result, settings);
    expect(text).toContain('no list price for my-model');
    expect(text).toMatch(/>\$3\.00 +<\$17\.00/);
    expect(text).not.toContain('No paying user is below the floor');
  });

  it('does not call a user profitable when token counts are missing', () => {
    const text = report(makeBills([row({ complete: false })], settings), settings);
    expect(text).toContain('some may be below the');
    expect(text).toContain('calls stored without token counts');
  });

  it('refuses a user with two plans', () => {
    const two = { plans: { pro: 2000n, max: 5000n }, storeFee: 15n };
    expect(() => makeBills([row({}), row({ plan: 'max' })], two)).toThrow('more than one plan');
  });
});

describe('report', () => {
  it('prints the example of the landing page', () => {
    const text = report(makeBills(demoUsage, demoSettings), demoSettings);
    expect(text).toMatch(/user_214d +\$100\.00 +\$172\.00 +-\$72\.00/);
    expect(text).toContain('3 users lose you $107.67 a month.');
  });

  it('counts free users apart', () => {
    const free = row({ user: 'free', plan: null, input: 1_000_000n });
    const rows = [free, row({ user: 'paying', model: null })];
    const text = report(makeBills(rows, settings), settings);
    expect(text).toContain('No paying user is below the floor');
    expect(text).toContain('1 free user costs you $2.00 a month.');
  });

  it('adds up free users who each cost less than half a cent', () => {
    const rows = Array.from({ length: 1000 }, (_, i) =>
      row({ user: `free ${i}`, plan: null, input: 1_500n }),
    );
    const text = report(makeBills(rows, settings), settings);
    expect(text).toContain('1000 free users cost you $3.00 a month.');
  });

  it('keeps control characters out of the terminal', () => {
    const text = report(makeBills([row({ user: 'a\u001b[2Jb' })], settings), settings);
    expect(text).not.toContain('\u001b');
  });
});

it.each([
  ['20', 2000n],
  ['$19.99', 1999n],
  ['8,5', 850n],
  ['1.234', undefined],
  ['-3', undefined],
])('reads the price %s', (text, cents) => expect(parsePrice(text)).toBe(cents));
