import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const folder = mkdtempSync(join(tmpdir(), 'revfloor-'));
writeFileSync(join(folder, 'revfloor.sql'), 'select 1 -- a\r, pg_sleep(9) \u202e');

const hook = (command) =>
  spawnSync('node', [join(root, 'hooks/confirm-query.js')], {
    input: JSON.stringify({ cwd: folder, tool_input: { command } }),
    encoding: 'utf8',
  }).stdout;

const decision = (command) => JSON.parse(hook(command)).hookSpecificOutput;

it.each(['npx --yes revfloor approve', 'npx revfloor@0.1.0 approve --env-file .env'])(
  'shows the query from the file and asks before: %s',
  (command) => {
    expect(decision(command)).toMatchObject({
      permissionDecision: 'ask',
      permissionDecisionReason: expect.stringContaining('select 1 -- a\n, pg_sleep(9) ?'),
    });
  },
);

it.each([
  'echo "select 2" > revfloor.sql && npx --yes revfloor approve',
  'npx --yes revfloor approve; npx --yes revfloor report',
  'npx --yes revfloor approve\nrm revfloor.sql',
  'npx revfloor \\\n approve &',
  'npx --yes revfloor approve --env-file $(cat x)',
])('refuses an approval joined to something else: %s', (command) => {
  expect(decision(command).permissionDecision).toBe('deny');
});

it('stays out of the way of other commands', () => {
  expect(hook('npx --yes revfloor report')).toBe('');
  expect(hook('git commit -m "Let revfloor users approve queries"')).toBe('');
});

it('has the same name and version for both products', () => {
  const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const { name, version } = read('.claude-plugin/plugin.json');
  expect(read('.codex-plugin/plugin.json')).toMatchObject({ name, version });
});
