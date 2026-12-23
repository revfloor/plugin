#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import * as ui from '@clack/prompts';
import { instructions } from './agent.ts';
import { agentApprove, agentReport } from './agent-report.ts';
import { makeBills } from './bill.ts';
import { intro } from './chart.ts';
import { demoSettings, demoUsage } from './demo.ts';
import { Cancelled, type Result, run } from './flow.ts';
import { report } from './report.ts';
import { notice, send, telemetryOn } from './telemetry.ts';
import { plain } from './text.ts';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const help = `revfloor ${version}
See which users of your app cost more than they pay.

  npx revfloor          use your own data
  npx revfloor --demo   use made-up users

For a coding agent, without questions:

  npx revfloor instructions   how to write the query
  npx revfloor approve        allow the query in revfloor.sql on this database
  npx revfloor report         run the approved query and print the result

It asks Claude Code to write one query to revfloor.sql, lets you read it, and runs it on the
PostgreSQL database in DATABASE_URL, read only. Plan prices go in revfloor.json.

  --env-file <path>   for approve and report: take DATABASE_URL from this file
  --ids               for report: show user ids
  --help, --version

REVFLOOR_TELEMETRY=0 turns off anonymous counts.`;

const options = {
  demo: { type: 'boolean' },
  'env-file': { type: 'string' },
  ids: { type: 'boolean' },
  sha256: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

const commands = ['instructions', 'approve', 'report'] as const;
type Command = (typeof commands)[number];

function readArguments() {
  const { values, positionals } = parseArgs({ options, allowPositionals: true });
  const [name, ...rest] = positionals;
  const command = commands.find((known) => known === name);
  if (rest.length > 0 || (name && !command)) {
    throw new Error(`Unknown command: ${positionals.join(' ')}`);
  }
  if (values.ids && command !== 'report') throw new Error('--ids works only with report.');
  if (values.sha256 && command !== 'approve') throw new Error('--sha256 works only with approve.');
  if (values['env-file'] && command !== 'report' && command !== 'approve') {
    throw new Error('--env-file works only with approve and report.');
  }
  return { ...values, command };
}

const messageOf = (error: unknown) => plain(error instanceof Error ? error.message : String(error));

/** Goes through the steps with a person, inside Clack's frame. */
async function interactive(): Promise<Result> {
  console.log(`\n${intro(version)}\n`);
  ui.intro('Your own data');
  try {
    const result = await run(process.cwd());
    ui.outro(result.outcome === 'report' ? 'Read your data' : 'Nothing was run on your database');
    if (result.text) console.log(`${result.text}\n`);
    return result;
  } catch (error) {
    if (error instanceof Cancelled) {
      ui.cancel('Stopped');
      return { outcome: 'cancelled' };
    }
    ui.log.error(messageOf(error));
    return { outcome: 'failed' };
  }
}

async function forAgent(
  command: Exclude<Command, 'instructions'>,
  options: { envFile?: string; ids?: boolean; sha256?: string },
): Promise<Result> {
  try {
    const folder = process.cwd();
    const result =
      command === 'approve' ? agentApprove(folder, options) : await agentReport(folder, options);
    console.log(result.text);
    return result;
  } catch (error) {
    console.error(messageOf(error));
    return { outcome: 'failed' };
  }
}

async function main(): Promise<number> {
  let args: ReturnType<typeof readArguments>;
  try {
    args = readArguments();
  } catch (error) {
    console.error(`${messageOf(error)}\n\n${help}`);
    return 1;
  }
  if (args.help || args.version) {
    console.log(args.help ? help : version);
    return 0;
  }
  if (args.command === 'instructions') {
    console.log(instructions);
    return 0;
  }
  const asks = !args.demo && !args.command;
  if (asks && !(process.stdin.isTTY && process.stdout.isTTY)) {
    console.error('This asks questions, so a person has to run it in a terminal.');
    return 1;
  }
  if (telemetryOn()) console.error(`${notice}\n`);

  let result: Result;
  if (args.demo) {
    const text = report(makeBills(demoUsage, demoSettings), demoSettings);
    console.log(`\n${intro(version)}\n\nMade-up users\n\n${text}`);
    result = { outcome: 'demo' };
  } else if (args.command) {
    const { ids, sha256, 'env-file': envFile } = args;
    result = await forAgent(args.command, { envFile, ids, sha256 });
  } else {
    result = await interactive();
  }
  await send(result.outcome, result.users, version);
  return result.outcome === 'failed' ? 1 : 0;
}

process.exitCode = await main();
