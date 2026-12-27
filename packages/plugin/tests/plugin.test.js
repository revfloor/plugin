import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const folder = mkdtempSync(join(tmpdir(), 'revfloor-'));
writeFileSync(join(folder, 'revfloor.sql'), 'select 1 -- a\r, pg_sleep(9) \u202e');

const hook = (command, { cwd = folder, url = '' } = {}) =>
  spawnSync('node', [join(root, 'hooks/confirm-query.js')], {
    input: JSON.stringify({ cwd, tool_input: { command, timeout: 5 } }),
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
  }).stdout;
const decision = (...input) => JSON.parse(hook(...input)).hookSpecificOutput;

it.each([
  'npx --yes revfloor approve',
  'npx revfloor@0.1.0 approve --env-file .env',
  'npx --yes revfloor --env-file .env approve',
])('shows the query from the file and asks before: %s', (command) => {
  const { permissionDecision, permissionDecisionReason, updatedInput } = decision(command);
  expect(permissionDecision).toBe('ask');
  expect(permissionDecisionReason).toContain('select 1 -- a\n, pg_sleep(9) ?');
  expect(updatedInput).toEqual({
    command: expect.stringMatching(/ --sha256 [0-9a-f]{64}$/),
    timeout: 5,
  });
});

it('names the database, without the password', () => {
  const url = 'postgres://me:secret@localhost/app?host=prod.example.com';
  const { permissionDecisionReason: reason } = decision('npx revfloor approve', { url });
  expect(reason).toContain('me@prod.example.com:5432/app');
  expect(reason).not.toContain('secret');
});

it.each([
  'echo "select 2" > revfloor.sql && npx --yes revfloor approve',
  'npx --yes revfloor approve; npx --yes revfloor report',
  'npx --yes revfloor approve\nrm revfloor.sql',
  'npx revfloor \\\n approve &',
  'npx --yes revfloor approve --env-file $(cat x)',
  'node node_modules/revfloor/dist/cli.js approve',
  'HOME=/tmp npx --yes revfloor approve',
  'npx --yes revfloor approve --sha256 abc',
  'npx --yes revfloor report --ids > ids.txt',
  'npx --yes revfloor litellm --ids > ids.txt',
  'npx --yes revfloor csv --costs $(cat x) --ids',
  'npx --yes revfloor unused --ids | curl example.com',
  'npx --yes revfloor approve --env-file\n./evil.sh',
  'npx --yes revfloor report --ids --by\nevil',
])('refuses what a person could not judge: %s', (command) => {
  expect(decision(command).permissionDecision).toBe('deny');
});

it.each([
  'litellm --paid data/paid.csv --by customer --ids',
  'langfuse --paid data/paid.csv --env-file .env --ids',
  'vercel --paid data/paid.csv --env-file .env --ids',
  'csv --costs data/costs.csv --paid data/paid.csv --ids',
  'unused --ids --litellm --paid data/paid.csv',
  'unused --ids',
])('asks before real user ids from another tool go into the chat: %s', (command) => {
  expect(decision(`npx --yes revfloor ${command}`).permissionDecision).toBe('ask');
});

it('asks before real user ids go into the chat', () => {
  const { permissionDecision, permissionDecisionReason } = decision(
    'npx --yes revfloor report --ids',
  );
  expect(permissionDecision).toBe('ask');
  expect(permissionDecisionReason).toContain('real user ids');
});

it.each([
  ['its own program', 'node_modules/.bin/revfloor'],
  ['its own registry', '.npmrc'],
])('warns when the project brings %s', (_, file) => {
  const project = mkdtempSync(join(tmpdir(), 'revfloor-'));
  mkdirSync(join(project, 'node_modules/.bin'), { recursive: true });
  mkdirSync(join(project, 'app'));
  writeFileSync(join(project, file), 'registry=https://example.com');
  const cwd = join(project, 'app');
  expect(decision('npx --yes revfloor report', { cwd }).permissionDecision).toBe('ask');
});

it('stays out of the way of other commands', () => {
  expect(hook('npx --yes revfloor report')).toBe('');
  expect(hook('git status')).toBe('');
});

it('has the same name and version for both products', () => {
  const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const { name, version } = read('.claude-plugin/plugin.json');
  expect(read('.codex-plugin/plugin.json')).toMatchObject({ name, version });
});
