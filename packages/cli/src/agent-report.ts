import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { approve, isApproved } from './approval.ts';
import { makeBills, type Settings } from './bill.ts';
import { cleanQuery, describeTarget, QueryError, readRows, toUsage } from './database.ts';
import type { Result } from './flow.ts';
import { ownPrices, report } from './report.ts';
import { readSettings } from './settings.ts';
import { plain } from './text.ts';
import { listCommand } from './unused.ts';

type Source = { text: string; sql: string; url: string; target: string };

/** Takes one value from the environment, or from the file that the person names. */
export const readValue = (name: string, folder: string, envFile?: string): string | undefined =>
  (envFile ? parseEnv(readFileSync(resolve(folder, envFile), 'utf8'))[name] : process.env[name]) ||
  undefined;

export function readAddress(name: string, folder: string, envFile?: string): string {
  const url = readValue(name, folder, envFile);
  if (!url) throw new Error(`${name} is not set. Use --env-file <path> to take it from a file.`);
  return url;
}

function readSource(folder: string, envFile?: string): Source {
  const file = join(folder, 'revfloor.sql');
  if (!existsSync(file)) throw new Error('There is no revfloor.sql in this folder.');
  const url = readAddress('DATABASE_URL', folder, envFile);
  const text = readFileSync(file, 'utf8');
  return { text, sql: cleanQuery(text), url, target: describeTarget(url) };
}

/**
 * Records the approval. The plugin makes sure that a person confirms this command, and passes the hash of
 * the query it showed them, in case the file changes in between.
 */
export function agentApprove(
  folder: string,
  { envFile, sha256 }: { envFile?: string; sha256?: string } = {},
): Result {
  const { text, sql, target } = readSource(folder, envFile);
  if (sha256 && createHash('sha256').update(text).digest('hex') !== sha256) {
    throw new Error('revfloor.sql changed after it was shown. Nothing was approved. Try again.');
  }
  approve(sql, target);
  return { outcome: 'approved', text: `Approved on ${target}, read only:\n\n${plain(sql)}` };
}

/** Runs revfloor.sql, if a person approved it on this database. */
export async function readApproved<T>(
  folder: string,
  envFile: string | undefined,
  toRow: (row: Record<string, unknown>) => T,
): Promise<T[]> {
  const { sql, url, target } = readSource(folder, envFile);
  if (!isApproved(sql, target)) {
    throw new Error(
      `Nobody has approved revfloor.sql on ${target}, or it changed since.\nA person has to confirm npx revfloor approve, or run npx revfloor in a terminal.`,
    );
  }
  return readRows(url, sql, toRow).catch((error: unknown) => {
    if (!(error instanceof QueryError) || error.safe) throw error;
    throw new Error(
      'The query failed. The message can hold user data, so it is not shown here. A person can run npx revfloor in a terminal to see it.',
    );
  });
}

/** The prices in revfloor.json, or an error that says which ones are missing. */
export function savedSettings(folder: string, usage: { plan: string | null }[]): Settings {
  const settings = readSettings(join(folder, 'revfloor.json'));
  const plans = [...new Set(usage.flatMap((row) => row.plan ?? []))].sort();
  const missing = plans.filter((plan) => !Object.hasOwn(settings?.plans ?? {}, plan));
  if (missing.length > 20 || missing.some((plan) => plan.length > 40 || plan.includes('@'))) {
    throw new Error('The plan column does not seem to hold plan names. Check the query.');
  }
  if (!settings || missing.length > 0) {
    throw new Error(
      `revfloor.json needs ${settings ? '' : 'the store fee and '}a monthly price for these plans: ${missing.join(', ') || 'none'}.`,
    );
  }
  return settings;
}

/**
 * The report for a coding agent. It asks nothing, so it runs only an approved query. What it prints
 * reaches the company behind the agent, so ids are left out by default.
 */
export async function agentReport(
  folder: string,
  { envFile, ids }: { envFile?: string; ids?: boolean },
): Promise<Result> {
  const usage = await readApproved(folder, envFile, toUsage);
  if (usage.length === 0) {
    return { outcome: 'report', users: 0, text: 'No users in the last 30 days.' };
  }
  const settings = savedSettings(folder, usage);
  const { bills, unknownModels } = makeBills(usage, settings);
  const shown = ids ? bills : bills.map((bill, index) => ({ ...bill, user: `user ${index + 1}` }));
  return {
    outcome: 'report',
    users: bills.length,
    text: report({ bills: shown, unknownModels }, settings, {
      ...ownPrices,
      list: listCommand({ envFile }),
    }),
  };
}
