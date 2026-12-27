#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import * as ui from '@clack/prompts';
import { instructions } from './agent.ts';
import { agentApprove, agentReport } from './agent-report.ts';
import { makeBills } from './bill.ts';
import { intro } from './chart.ts';
import { costFile } from './cost-file.ts';
import { demoSettings, demoUsage } from './demo.ts';
import { Cancelled, type Result, run } from './flow.ts';
import { dashboard } from './grafana.ts';
import { langfuse } from './langfuse.ts';
import { litellm } from './litellm.ts';
import { serveMcp } from './mcp.ts';
import { serveMetrics } from './metrics.ts';
import { type NumbersOptions, numbersFrom } from './numbers.ts';
import { report } from './report.ts';
import { type SpendSource, spendReport } from './spend.ts';
import { notice, send, telemetryOn } from './telemetry.ts';
import { plain } from './text.ts';
import { unusedReport } from './unused.ts';
import { vercel } from './vercel.ts';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const help = `revfloor ${version}
See which users of your app cost more than they pay.

  npx revfloor          use your own data
  npx revfloor --demo   use made-up users

With LiteLLM, using the spend it already saved for each user:

  npx revfloor litellm                  plans from an approved revfloor.sql
  npx revfloor litellm --paid paid.csv  payments from a file with user_id and paid, or plan

It reads the database of your LiteLLM proxy in LITELLM_DATABASE_URL, read only.

With another tool that knows what each user costs:

  npx revfloor langfuse --paid paid.csv               Langfuse, with LANGFUSE_PUBLIC_KEY,
                                                      LANGFUSE_SECRET_KEY and LANGFUSE_BASE_URL
  npx revfloor vercel --paid paid.csv                 Vercel AI Gateway, with AI_GATEWAY_API_KEY.
                                                      Not tried with a real account yet
  npx revfloor csv --costs costs.csv --paid paid.csv  a file with user_id and cost, in US dollars

They also take the plans from an approved revfloor.sql, without --paid.

It also says what you can do: a limit or a price for each plan that loses money, and how many people
pay without using the AI. To list those people as a CSV file:

  npx revfloor unused --ids > people.csv   with the approved query, or a source as below

For a coding agent, without questions:

  npx revfloor instructions   how to write the query
  npx revfloor approve        allow the query in revfloor.sql on this database
  npx revfloor report         run the approved query and print the result

To ask from any program that speaks MCP, and to follow it in Grafana:

  npx revfloor mcp            answer questions over MCP, with the approved query
  npx revfloor metrics        give the numbers to Prometheus on 127.0.0.1:9464
  npx revfloor grafana        print a Grafana dashboard for those numbers

Add --litellm, --langfuse, --vercel or --costs <file> to unused, mcp or metrics to take the costs
from there, and --demo for made-up users.

It asks Claude Code to write one query to revfloor.sql, lets you read it, and runs it on the
PostgreSQL database in DATABASE_URL, read only. Plan prices go in revfloor.json.

  --env-file <path>   take the addresses from this file
  --ids               show user ids, where they are hidden
  --port <number>     for metrics: another port
  --host <address>    for metrics: let other computers read them, such as 0.0.0.0
  --by customer       for litellm: one row per customer organization, for apps sold to companies
  --help, --version

REVFLOOR_TELEMETRY=0 turns off anonymous counts.`;

const options = {
  demo: { type: 'boolean' },
  'env-file': { type: 'string' },
  by: { type: 'string' },
  costs: { type: 'string' },
  host: { type: 'string' },
  ids: { type: 'boolean' },
  langfuse: { type: 'boolean' },
  litellm: { type: 'boolean' },
  paid: { type: 'string' },
  port: { type: 'string' },
  sha256: { type: 'string' },
  vercel: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

const commands = [
  'instructions',
  'approve',
  'report',
  'litellm',
  'langfuse',
  'vercel',
  'csv',
  'unused',
  'mcp',
  'metrics',
  'grafana',
] as const;
type Command = (typeof commands)[number];
/** The commands that keep running. */
const isServer = (command?: Command) => command === 'mcp' || command === 'metrics';

/** The commands that can take the costs from any source, or from the approved query. */
const takesAny = (command?: Command) => isServer(command) || command === 'unused';

/** The commands that take the costs from a tool that already has them. */
const isSpend = (command?: Command) =>
  ['litellm', 'langfuse', 'vercel', 'csv'].includes(command ?? '');

function readArguments() {
  const { values, positionals } = parseArgs({ options, allowPositionals: true });
  const [name, ...rest] = positionals;
  const command = commands.find((known) => known === name);
  if (rest.length > 0 || (name && !command)) {
    throw new Error(`Unknown command: ${positionals.join(' ')}`);
  }
  if (values.ids && command !== 'report' && !isSpend(command) && !takesAny(command)) {
    throw new Error(
      '--ids works only with report, litellm, langfuse, vercel, csv, unused, mcp and metrics.',
    );
  }
  if ((values.litellm || values.langfuse || values.vercel) && !takesAny(command)) {
    throw new Error('--litellm, --langfuse and --vercel work only with unused, mcp and metrics.');
  }
  if (values.costs && command !== 'csv' && !takesAny(command)) {
    throw new Error('--costs works only with csv, unused, mcp and metrics.');
  }
  if (command === 'csv' && !values.costs) {
    throw new Error('csv needs a file with the columns user_id and cost: add --costs <file>.');
  }
  const sources: SpendSource[] = [
    ...(command === 'litellm' || values.litellm ? [litellm] : []),
    ...(command === 'langfuse' || values.langfuse ? [langfuse] : []),
    ...(command === 'vercel' || values.vercel ? [vercel] : []),
    ...(values.costs ? [costFile(values.costs)] : []),
  ];
  const [spend] = sources;
  if (sources.length > 1 || (spend && values.demo)) {
    throw new Error('Choose one of --litellm, --langfuse, --vercel, --costs and --demo.');
  }
  if (values.paid && !spend) {
    throw new Error(
      '--paid works only with litellm, langfuse, vercel or csv, or an option for them.',
    );
  }
  if (values.by && spend !== litellm) throw new Error('--by works only with litellm.');
  if ((values.port || values.host) && command !== 'metrics') {
    throw new Error('--port and --host work only with metrics.');
  }
  const port = Number(values.port ?? 9464);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error('--port takes a number up to 65535.');
  }
  if (values.demo && command && !takesAny(command)) {
    throw new Error('--demo works alone, or with unused, mcp and metrics.');
  }
  const by = values.by ?? 'user';
  if (by !== 'user' && by !== 'customer') throw new Error('--by takes user or customer.');
  if (values.sha256 && command !== 'approve') throw new Error('--sha256 works only with approve.');
  if (values['env-file'] && (!command || ['instructions', 'grafana'].includes(command))) {
    throw new Error('--env-file does not work with this command.');
  }
  return { ...values, by, port, command, spend } as const;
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

async function forAgent(run: () => Promise<Result> | Result): Promise<Result> {
  try {
    const result = await run();
    if (result.text) console.log(result.text);
    return result;
  } catch (error) {
    if (error instanceof Cancelled) return { outcome: 'cancelled' };
    console.error(messageOf(error));
    return { outcome: 'failed' };
  }
}

/** Starts a command that keeps running. Its messages go to stderr, because MCP speaks on stdout. */
async function serve(
  command: 'mcp' | 'metrics',
  options: NumbersOptions & { host?: string; port: number },
): Promise<number> {
  const numbers = numbersFrom(process.cwd(), options);
  try {
    if (command === 'mcp') serveMcp(numbers, version);
    else console.error(await serveMetrics(numbers, options));
    return 0;
  } catch (error) {
    console.error(messageOf(error));
    return 1;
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
  if (args.command === 'grafana') {
    console.log(JSON.stringify(dashboard, null, 2));
    return 0;
  }
  if (args.command === 'mcp' || args.command === 'metrics') {
    return serve(args.command, { ...args, envFile: args['env-file'] });
  }
  const asks = !args.demo && !args.command;
  if (asks && !(process.stdin.isTTY && process.stdout.isTTY)) {
    console.error('This asks questions, so a person has to run it in a terminal.');
    return 1;
  }
  if (telemetryOn()) console.error(`${notice}\n`);

  let result: Result;
  if (args.command === 'unused') {
    const ids = args.ids || Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const read = numbersFrom(process.cwd(), { ...args, ids, envFile: args['env-file'] });
    result = await forAgent(async () => {
      const { note, ...found } = unusedReport(await read());
      console.error(note);
      return found;
    });
  } else if (args.demo) {
    const text = report(makeBills(demoUsage, demoSettings), demoSettings);
    console.log(`\n${intro(version)}\n\nMade-up users\n\n${text}`);
    result = { outcome: 'demo' };
  } else if (args.command) {
    const { spend, 'env-file': envFile } = args;
    const folder = process.cwd();
    const options = { ...args, envFile };
    result = await forAgent(() => {
      if (spend) return spendReport(folder, spend, options);
      return args.command === 'approve'
        ? agentApprove(folder, options)
        : agentReport(folder, options);
    });
  } else {
    result = await interactive();
  }
  await send(result.outcome, result.users, version);
  return result.outcome === 'failed' ? 1 : 0;
}

process.exitCode = await main();
