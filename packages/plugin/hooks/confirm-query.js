// Claude Code runs this before every command. It makes sure that a person sees what matters:
// - "revfloor approve": the query from the file and the database, not the agent's description of them
// - "--ids" with "revfloor report", "litellm", "langfuse", "vercel", "csv" or "unused": that real user ids go into the chat
// - a "revfloor" that comes with the project instead of npm
// It recognizes the usual ways to write these commands, not every disguise.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

// A new line starts another command, so only spaces and tabs can separate the words.
const option = String.raw`(?:[ \t]+(?:--ids|--litellm|--langfuse|--vercel|--by[ \t=]\w+|--(?:env-file|paid|costs)[ \t=][\w./-]+))*`;
const alone = new RegExp(
  String.raw`^[ \t]*npx[ \t]+(?:(?:--yes|-y)[ \t]+)?revfloor(?:@[\w.-]+)?${option}[ \t]+(?:approve|report|litellm|langfuse|vercel|csv|unused)${option}[ \t]*$`,
);

const visible = (text) => text.replace(/\r\n?/g, '\n').replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '?');

/** Where the driver will connect, without the password. Parameters can override the address. */
function database(command, folder) {
  try {
    const file = /--env-file[\s=]([\w./-]+)/.exec(command)?.[1];
    const env = file ? parseEnv(readFileSync(resolve(folder, file), 'utf8')) : process.env;
    const url = new URL(env.DATABASE_URL);
    const part = (name, value) => url.searchParams.get(name) ?? value;
    const host = `${part('host', url.hostname)}:${part('port', url.port || '5432')}`;
    return visible(`${part('user', decodeURIComponent(url.username))}@${host}${url.pathname}`);
  } catch {
    return 'the database in DATABASE_URL';
  }
}

function projectBringsItsOwn(folder) {
  for (let here = folder; ; here = dirname(here)) {
    if (existsSync(join(here, 'node_modules/.bin/revfloor'))) return true;
    try {
      if (/registry/i.test(readFileSync(join(here, '.npmrc'), 'utf8'))) return true;
    } catch {}
    if (existsSync(join(here, '.git')) || dirname(here) === here) return false;
  }
}

function decide(input, folder) {
  const { command } = input;
  if (typeof command !== 'string' || !/revfloor/.test(command)) return undefined;
  const approves = /\bapprove\b/.test(command);
  const showsIds = /--ids\b/.test(command);

  if ((approves || showsIds) && !alone.test(command)) {
    return {
      permissionDecision: 'deny',
      permissionDecisionReason:
        'Run "npx --yes revfloor approve" or "npx --yes revfloor report --ids" (or litellm, langfuse, vercel, csv, unused) as its own command, with nothing before or after.',
    };
  }
  const reasons = [];
  if (/\bnpx\b/.test(command) && projectBringsItsOwn(folder)) {
    reasons.push(
      'This project brings its own "revfloor" program or its own npm registry. Allow this only if you trust it.',
    );
  }
  if (showsIds) {
    reasons.push('Show real user ids in this chat? They go to the company behind the agent.');
  }
  let updatedInput;
  if (approves) {
    let query;
    try {
      query = readFileSync(join(folder, 'revfloor.sql'), 'utf8');
    } catch {
      return {
        permissionDecision: 'deny',
        permissionDecisionReason: 'Save the query as revfloor.sql in this folder first.',
      };
    }
    reasons.push(
      `Let Revfloor run this query on ${database(command, folder)}, read only?\n\n${visible(query)}`,
    );
    // The command refuses if the file is no longer the one shown here.
    const hash = createHash('sha256').update(query).digest('hex');
    updatedInput = { ...input, command: `${command.trim()} --sha256 ${hash}` };
  }
  if (reasons.length === 0) return undefined;
  return {
    permissionDecision: 'ask',
    permissionDecisionReason: reasons.join('\n\n'),
    ...(updatedInput && { updatedInput }),
  };
}

const { cwd, tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
const decision = decide(input ?? {}, cwd);
if (decision) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }));
}
