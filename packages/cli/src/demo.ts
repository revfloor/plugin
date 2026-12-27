import type { Settings, Usage } from './bill.ts';

// The same made-up users as on the landing page: monthly input tokens, in thousands.
const thousands = [
  3200, 7200, 1600, 11200, 4400, 5600, 2000, 3600, 8800, 2400, 6000, 24400, 4000, 40000, 1600,
  28000, 8000, 15600, 2800, 12000, 5200, 2000, 6400, 3600,
];

export const demoSettings: Settings = { plans: { pro: 10000n }, storeFee: 15n };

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
