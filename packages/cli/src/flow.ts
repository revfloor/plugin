import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ui from '@clack/prompts';
import { addLogging, findUsage, instructions, loggingBranch, loggingPrompt } from './agent.ts';
import { approve } from './approval.ts';
import { formatCents, makeBills, parsePrice, type Settings } from './bill.ts';
import { cleanQuery, describeTarget, readUsage } from './database.ts';
import { findProgram } from './program.ts';
import { report } from './report.ts';
import { readSettings, writeSettings } from './settings.ts';
import type { Outcome } from './telemetry.ts';
import { plain, wrap } from './text.ts';

export type Result = { outcome: Outcome; users?: number; text?: string };

export class Cancelled extends Error {}

/** Clack returns a symbol when someone presses Ctrl+C. */
function answered<T>(value: T): Exclude<T, symbol> {
  if (ui.isCancel(value)) throw new Cancelled();
  return value as Exclude<T, symbol>;
}

const confirm = async (message: string) =>
  answered(await ui.confirm({ message, initialValue: false }));

async function writeQuery(folder: string, file: string): Promise<Result | undefined> {
  const claude = findProgram('claude', folder);
  if (!claude) {
    ui.log.info(
      'Claude Code is not installed here. Give this to your coding agent, then run\nnpx revfloor again.',
    );
    console.log(`\n${instructions}\n`);
    return { outcome: 'no_agent' };
  }
  ui.log.info(
    'Claude Code can find where your app stores AI usage and write the query.\nIt can read this project. It cannot run commands, change files or open .env files.',
  );
  if (!(await confirm('Let Claude Code read this project?'))) throw new Cancelled();

  const spinner = ui.spinner();
  spinner.start('Reading your project. This can take a few minutes');
  const finding = await findUsage(claude, folder).catch((error: unknown) => {
    spinner.error('Claude Code could not finish');
    throw error;
  });
  spinner.stop('Read your project');

  const places = plain(finding.files.slice(0, 5).join('\n'));
  if (finding.status === 'no_ai') {
    ui.log.warn('This project does not seem to call AI. Is this the right folder?');
    return { outcome: 'no_ai' };
  }
  if (finding.status === 'not_stored') {
    ui.log.warn(
      `Your app calls AI but does not store who made each call and how much it used,\nso there is no way to tell what each user costs.${places ? `\n\n${places}` : ''}`,
    );
    if (finding.note) ui.log.info(wrap(plain(finding.note)));
    ui.log.info(
      'Claude Code can add it on a new branch. For this it runs as usual: it can change files\nand run commands, and it asks you first.',
    );
    if (await confirm('Start Claude Code to add it?')) startLogging(claude, folder);
    return { outcome: 'not_stored' };
  }
  writeFileSync(file, `${cleanQuery(finding.sql)};\n`, { flag: 'wx' });
  ui.log.success('Wrote revfloor.sql');
  if (finding.note)
    ui.log.warn(`Claude Code was not sure about this:\n${wrap(plain(finding.note))}`);
  return undefined;
}

function startLogging(claude: string, folder: string) {
  const branch = `You are on the branch ${loggingBranch}.`;
  switch (addLogging(claude, folder)) {
    case 'changed':
      ui.log.success(
        `${branch} Review the changes, release them, and run\nnpx revfloor again after a few days of use.`,
      );
      break;
    case 'unchanged':
      ui.log.warn(`Claude Code changed nothing. ${branch}`);
      break;
    case 'failed':
      ui.log.error(`Claude Code stopped with an error and changed nothing. ${branch}`);
      break;
    case 'unsaved':
      ui.log.warn('You have changes that are not committed. Commit them and run this again.');
      break;
    case 'no_branch':
      ui.log.warn(`Could not create the branch ${loggingBranch}. Does it exist already?`);
      break;
    case 'no_git':
      ui.log.warn('This folder is not a git repository. Give this to your coding agent instead:');
      console.log(`\n${loggingPrompt}\n`);
  }
}

export async function askSettings(
  folder: string,
  usage: { plan: string | null }[],
  usualFee = '15',
): Promise<Settings> {
  const file = join(folder, 'revfloor.json');
  const saved = readSettings(file);
  const plans = { ...saved?.plans };
  const names = [...new Set(usage.flatMap((row) => row.plan ?? []))].sort();
  if (names.length > 20) {
    throw new Error(
      `The query returns ${names.length} plans, so its plan column is probably wrong.`,
    );
  }
  if (names.some((name) => !Object.hasOwn(plans, name))) {
    ui.log.info(
      'Prices are per month. For a yearly plan, divide by 12. For a trial or a plan that was\npaid once, write 0: those users are counted with the free ones.',
    );
  }
  let changed = false;
  for (const name of names) {
    if (Object.hasOwn(plans, name)) continue;
    const text = answered(
      await ui.text({
        message: `What does the plan "${plain(name)}" cost per month, in US dollars?`,
        placeholder: '20.00',
        validate: (value) =>
          parsePrice(value ?? '') === undefined ? 'Write it like 19.99, or 0 if free' : undefined,
      }),
    );
    plans[name] = parsePrice(text) ?? 0n;
    changed = true;
  }
  let storeFee = saved?.storeFee;
  if (storeFee === undefined) {
    const text = answered(
      await ui.text({
        message: 'What percentage does the store take? Write 0 if you send invoices.',
        initialValue: usualFee,
        validate: (value) =>
          /^\d{1,2}$/.test(value ?? '') ? undefined : 'Write a whole number, such as 15',
      }),
    );
    storeFee = BigInt(text);
    changed = true;
  }
  const settings = { plans, storeFee };
  if (changed) {
    writeSettings(file, settings);
    ui.log.success('Saved the prices in revfloor.json');
  } else {
    const list = names.map((name) => `${plain(name)} ${formatCents(plans[name] ?? 0n)}`);
    ui.log.info(`Prices from revfloor.json: ${list.join(', ') || 'no paid plans'}`);
  }
  return settings;
}

/** Goes from the project to the result, and asks before each step that reads something. */
export async function run(folder: string): Promise<Result> {
  const file = join(folder, 'revfloor.sql');
  if (!existsSync(file)) {
    const stopped = await writeQuery(folder, file);
    if (stopped) return stopped;
  }
  const sql = cleanQuery(readFileSync(file, 'utf8'));
  const url = process.env.DATABASE_URL;
  if (!url) {
    ui.log.info(
      'Read revfloor.sql. To run it, set DATABASE_URL and start npx revfloor again.\nA copy of your database or a read-only user is safest.',
    );
    return { outcome: 'query_written' };
  }
  const target = describeTarget(url);
  const choice = answered(
    await ui.select({
      message: `Run revfloor.sql on ${plain(target)}, read only?`,
      options: [
        { value: 'show', label: 'Show me the query first' },
        { value: 'run', label: 'Run it' },
        { value: 'stop', label: 'Stop' },
      ],
    }),
  );
  if (choice === 'stop') throw new Cancelled();
  if (choice === 'show') {
    console.log(`\n${plain(sql)}\n`);
    if (!(await confirm('Run this query, read only?'))) throw new Cancelled();
  }
  try {
    approve(sql, target);
  } catch {
    ui.log.warn('Could not save your approval, so a coding agent will have to ask for it again.');
  }
  const usage = await readUsage(url, sql);
  if (usage.length === 0) {
    ui.log.warn('The query found no users in the last 30 days.');
    return { outcome: 'report', users: 0 };
  }
  const settings = await askSettings(folder, usage);
  const bills = makeBills(usage, settings);
  return { outcome: 'report', users: bills.bills.length, text: report(bills, settings) };
}
