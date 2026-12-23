import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { formatCents, parsePrice, type Settings } from './bill.ts';

/** Reads revfloor.json, which people may edit by hand. */
export function readSettings(file: string): Settings | undefined {
  if (!existsSync(file)) return undefined;
  const wrong = (what: string) => new Error(`revfloor.json: ${what}. Fix it or delete the file.`);
  let data: { plans?: Record<string, unknown>; storeFeePercent?: unknown };
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw wrong('this is not valid JSON');
  }
  const plans: Settings['plans'] = {};
  for (const [name, price] of Object.entries(data?.plans ?? {})) {
    const cents = parsePrice(String(price));
    if (cents === undefined) throw wrong(`the price of "${name}" should look like "19.99"`);
    plans[name] = cents;
  }
  const fee = String(data?.storeFeePercent);
  if (!/^\d{1,2}$/.test(fee)) throw wrong('storeFeePercent should be a whole number, such as 15');
  return { plans, storeFee: BigInt(fee) };
}

export function writeSettings(file: string, { plans, storeFee }: Settings) {
  const prices = Object.entries(plans).map(([name, cents]) => [
    name,
    formatCents(cents).replace(/[$,]/g, ''),
  ]);
  const data = { plans: Object.fromEntries(prices), storeFeePercent: Number(storeFee) };
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
