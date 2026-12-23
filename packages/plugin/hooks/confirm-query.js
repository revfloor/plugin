// Claude Code runs this before every shell command. A person has to confirm "revfloor approve", and sees
// the query from the file instead of the agent's description of it. The command must stand alone:
// joined to another one, that one could still change the file after the person has read it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const mentionsApprove = /\brevfloor(?:@\S+)?[\s\\'"]+(?:-\S+[\s\\]+)*['"]?approve\b/;
const standsAlone =
  /^\s*(?:npx\s+(?:(?:--yes|-y)\s+)?)?revfloor(?:@[\w.-]+)?\s+approve(?:\s+--env-file[\s=][\w./-]+)?\s*$/;

function decide(command, folder) {
  if (!mentionsApprove.test(command)) return undefined;
  if (!standsAlone.test(command)) {
    return [
      'deny',
      'Run "npx --yes revfloor approve" as its own command, with nothing before or after.',
    ];
  }
  try {
    const query = readFileSync(join(folder, 'revfloor.sql'), 'utf8')
      .replace(/\r\n?/g, '\n')
      .replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '?');
    return ['ask', `Let Revfloor run this query on your database, read only?\n\n${query}`];
  } catch {
    return ['deny', 'Save the query as revfloor.sql in this folder first.'];
  }
}

const { cwd, tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
const decision = decide(input?.command ?? '', cwd);
if (decision) {
  const [permissionDecision, permissionDecisionReason] = decision;
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision,
        permissionDecisionReason,
      },
    }),
  );
}
