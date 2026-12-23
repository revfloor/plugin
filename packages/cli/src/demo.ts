import type { Settings, Usage } from './bill.ts';

// The same made-up users as on the landing page: monthly input tokens, in thousands.
const thousands = [
  600, 1400, 300, 2200, 900, 1100, 400, 700, 1800, 500, 1200, 4900, 800, 8000, 300, 5600, 1600,
  3100, 600, 2400, 1000, 400, 1300, 700,
];

export const demoSettings: Settings = { plans: { pro: 2000n }, storeFee: 15n };

export const demoUsage: Usage[] = thousands.map((tokens, index) => ({
  user: `user_${((index * 7919 + 36650) % 65536).toString(16).padStart(4, '0')}`,
  plan: 'pro',
  model: 'claude-sonnet-5-6',
  input: BigInt(tokens * 1000),
  cached: 0n,
  cacheWrite: 0n,
  output: BigInt(tokens * 192.5),
  complete: true,
}));
