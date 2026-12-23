import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { approve, isApproved } from './approval.ts';
import { makeBills } from './bill.ts';
import { cleanQuery, describeTarget, readUsage } from './database.ts';
import type { Result } from './flow.ts';
import { report } from './report.ts';
import { readSettings } from './settings.ts';
import { plain } from './text.ts';

type Source = { sql: string; url: string; target: string };

function readSource(folder: string, envFile?: string): Source {
  const file = join(folder, 'revfloor.sql');
  if (!existsSync(file)) throw new Error('There is no revfloor.sql in this folder.');
  const url = envFile
    ? parseEnv(readFileSync(join(folder, envFile), 'utf8')).DATABASE_URL
    : process.env.DATABASE_URL;
  if (!url)
    throw new Error('DATABASE_URL is not set. Use --env-file <path> to take it from a file.');
  return { sql: cleanQuery(readFileSync(file, 'utf8')), url, target: describeTarget(url) };
}

/** Records the approval. The plugin makes sure that a person confirms this command. */
export function agentApprove(folder: string, envFile?: string): Result {
  const { sql, target } = readSource(folder, envFile);
  approve(sql, target);
  return { outcome: 'approved', text: `Approved on ${target}, read only:\n\n${plain(sql)}` };
}

/**
 * The report for a coding agent. It asks nothing, so it runs only an approved query. What it prints
 * reaches the company behind the agent, so ids are left out by default.
 */
export async function agentReport(
  folder: string,
  { envFile, ids }: { envFile?: string; ids?: boolean },
): Promise<Result> {
  const { sql, url, target } = readSource(folder, envFile);
  if (!isApproved(sql, target)) {
    throw new Error(
      `Nobody has approved revfloor.sql on ${target}, or it changed since.\nA person has to confirm npx revfloor approve, or run npx revfloor in a terminal.`,
    );
  }
  const usage = await readUsage(url, sql);
  if (usage.length === 0) {
    return { outcome: 'report', users: 0, text: 'No users in the last 30 days.' };
  }
  const settings = readSettings(join(folder, 'revfloor.json'));
  const plans = [...new Set(usage.flatMap((row) => row.plan ?? []))].sort();
  const missing = plans.filter((plan) => !Object.hasOwn(settings?.plans ?? {}, plan));
  if (!settings || missing.length > 0) {
    throw new Error(
      `revfloor.json needs ${settings ? '' : 'the store fee and '}a monthly price for these plans: ${missing.join(', ') || 'none'}.`,
    );
  }
  const { bills, unknownModels } = makeBills(usage, settings);
  const shown = ids ? bills : bills.map((bill, index) => ({ ...bill, user: `user ${index + 1}` }));
  return {
    outcome: 'report',
    users: bills.length,
    text: report({ bills: shown, unknownModels }, settings),
  };
}
