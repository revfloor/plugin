import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  addLogging,
  agentEnvironment,
  loggingBranch,
  readFinding,
  readOnlyArgs,
} from '../src/agent.ts';
import { cleanQuery, describeTarget, readUsage, toUsage } from '../src/database.ts';
import { findProgram } from '../src/program.ts';
import { readSettings, writeSettings } from '../src/settings.ts';
import { makeEvent, telemetryOn } from '../src/telemetry.ts';
import { variables } from '../src/variables.ts';

const row = {
  user_id: 7,
  plan: 'pro',
  model: 'm',
  input_tokens: '12',
  cached_tokens: 0,
  cache_write_tokens: 0,
  output_tokens: '3.000',
};

describe('query result', () => {
  it('reads numbers that PostgreSQL returns as text', () => {
    expect(toUsage(row)).toMatchObject({ user: '7', input: 12n, output: 3n, cached: 0n });
  });

  it.each([
    [{ ...row, input_tokens: '1.5' }, 'whole number'],
    [{ ...row, input_tokens: '-4' }, 'whole number'],
    [{ ...row, user_id: null }, 'without a user_id'],
    [{ user_id: 1 }, 'missing: plan, model'],
    [{ ...row, cached_tokens: undefined, cache_write_tokens: 'x' }, 'whole number'],
  ])('rejects %j', (bad, message) => expect(() => toUsage(bad)).toThrow(message));

  it('tells missing counts from zero', () => {
    expect(toUsage({ ...row, input_tokens: null }).complete).toBe(false);
    expect(toUsage({ ...row, model: null, input_tokens: null }).complete).toBe(true);
  });
});

describe('query text', () => {
  it('shows a new line wherever PostgreSQL ends a comment', () => {
    expect(cleanQuery('select 1 -- a\r, pg_sleep(9)\r\n')).toBe('select 1 -- a\n, pg_sleep(9)');
  });

  it.each(['select 1;', 'select 1; -- last 30 days', 'select 1;\n/* a; b */\n'])(
    'removes the end of %j',
    (sql) => expect(cleanQuery(sql)).toBe('select 1'),
  );
});

it('is quick with a long separator after the semicolon', () => {
  const sql = `select 1; ${'-'.repeat(500)}\nselect 2 ${'/* a */'.repeat(200)}`;
  expect(cleanQuery(sql)).toBe(sql);
});

it('tells two databases on a shared server apart', () => {
  const target = (address: string) => describeTarget(`postgres://${address}`);
  expect(target('postgres.a:p@pool:6543/db')).not.toBe(target('postgres.b:p@pool:6543/db'));
  expect(target('u:p@h/db?options=project%3Da')).not.toBe(target('u:p@h/db?options=project%3Db'));
  expect(target('u:secret@h/db')).not.toContain('secret');
});

it('names the database that the driver will use', () => {
  expect(describeTarget('postgres://u:p@localhost/app?host=prod.example.com')).toBe(
    'u@prod.example.com:5432/app',
  );
});

describe('programs', () => {
  const tool = (folder: string, name: string, script: string) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return join(folder, name);
  };
  const temporary = () => mkdtempSync(join(tmpdir(), 'revfloor-'));

  it('never come from the project', () => {
    const project = temporary();
    const real = tool(temporary(), 'claude', '');
    tool(project, 'claude', '');
    tool(join(project, 'node_modules/.bin'), 'claude', '');
    const path = ['.', '', project, join(project, 'node_modules/.bin'), join(real, '..')];
    expect(findProgram('claude', project, path.slice(0, 4).join(delimiter))).toBeUndefined();
    expect(findProgram('claude', project, path.join(delimiter))).toBe(real);
  });

  it('report what the logging session did', () => {
    const project = temporary();
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project });
    const bin = temporary();
    const idle = tool(bin, 'idle', 'exit 0');
    expect(addLogging(idle, project)).toBe('no_git');
    git('init', '-q');
    writeFileSync(join(project, 'a'), '');
    expect(addLogging(idle, project)).toBe('unsaved');
    git('add', '.');
    git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'a');
    expect(addLogging(tool(bin, 'broken', 'exit 1'), project)).toBe('failed');
    expect(String(git('branch', '--show-current')).trim()).toBe(loggingBranch);
    expect(addLogging(idle, project)).toBe('unchanged');
    const asks = tool(bin, 'busy', '[ "$1 $2" = "--permission-mode default" ] && echo x > b');
    expect(addLogging(asks, project)).toBe('changed');
  });
});

describe('agent', () => {
  const answer = (value: object) => JSON.stringify({ structured_output: value });

  it('gets only tools that read', () => {
    expect(readOnlyArgs[readOnlyArgs.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(readOnlyArgs).toContain('--restricted');
    expect(readOnlyArgs).toContain('--strict-mcp-config');
    expect(readOnlyArgs.join()).toContain('Read(**/.env*)');
    expect(readOnlyArgs.join()).toContain('Read(**/*.env)');
  });

  it('must write a query when it says it found one', () => {
    const empty = answer({ status: 'query', sql: ' ', files: [], note: '' });
    expect(() => readFinding(empty)).toThrow('wrote no query');
  });

  it('passes on the reason when it fails', () => {
    const failed = JSON.stringify({ is_error: true, result: 'Please log in' });
    expect(() => readFinding(failed, 'DeprecationWarning')).toThrow('Please log in');
    expect(() => readFinding('', 'a\nno network')).toThrow('no network');
    expect(() => readFinding('')).toThrow('gave no answer');
  });
});

describe('revfloor.json', () => {
  const file = () => join(mkdtempSync(join(tmpdir(), 'revfloor-')), 'revfloor.json');

  it('reads back what it wrote', () => {
    const path = file();
    const settings = { plans: { pro: 123_456n, free: 0n }, storeFee: 15n };
    writeSettings(path, settings);
    expect(readSettings(path)).toEqual(settings);
  });

  it.each(['{', '{"plans":{"pro":"x"},"storeFeePercent":15}', '{"plans":{}}', 'null'])(
    'explains what is wrong with %s',
    (text) => {
      const path = file();
      writeFileSync(path, text);
      expect(() => readSettings(path)).toThrow('Fix it or delete the file');
    },
  );
});

describe('anonymous counts', () => {
  it.each([
    [{}, true],
    [{ REVFLOOR_TELEMETRY: '0' }, false],
    [{ DO_NOT_TRACK: '1' }, false],
    [{ CI: 'true' }, false],
  ])('with %j is %s', (env, on) => expect(telemetryOn(env, 'key')).toBe(on));

  it('are off without a key', () => expect(telemetryOn({}, '')).toBe(false));

  it('contain nothing else', () => {
    const { properties } = makeEvent('report', 24, '1.0.0', 'key');
    expect(properties).toEqual({
      outcome: 'report',
      version: '1.0.0',
      users: '10-99',
      $process_person_profile: false,
      $geoip_disable: true,
      $ip: null,
    });
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('on a real PostgreSQL', () => {
  const run = (sql: string) => readUsage(url ?? '', sql);
  const good =
    "SELECT 1 AS user_id, 'pro' AS plan, 'm' AS model, 5 AS input_tokens, 0 AS cached_tokens, 0 AS cache_write_tokens, 6 AS output_tokens";

  it('reads a query, with a comment and a semicolon at the end', async () => {
    expect(await run(`${good} -- done\n;`)).toHaveLength(1);
  });

  it.each([
    'DROP TABLE IF EXISTS revfloor_test',
    'WITH x AS (CREATE TABLE revfloor_test (a int)) SELECT 1',
    "SELECT set_config('transaction_read_only', 'off', false), nextval('revfloor_missing')",
    'SELECT 1) AS a; COMMIT; CREATE TABLE revfloor_test (a int); SELECT * FROM (SELECT 1',
    'SELECT lo_create(0)',
  ])('refuses %s', async (sql) => {
    await expect(run(sql)).rejects.toThrow();
    const check = good.replace('5 AS', "(to_regclass('revfloor_test') IS NOT NULL)::int AS");
    expect((await run(check))[0]?.input).toBe(0n);
  });

  it('says so when the database user cannot see all the rows', async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const drop = 'DROP TABLE IF EXISTS revfloor_rls; DROP ROLE IF EXISTS revfloor_reader';
    try {
      await client.query(`${drop}; CREATE ROLE revfloor_reader LOGIN PASSWORD 'reader';
        CREATE TABLE revfloor_rls (id int); ALTER TABLE revfloor_rls ENABLE ROW LEVEL SECURITY;
        GRANT SELECT ON revfloor_rls TO revfloor_reader`);
      const reader = new URL(url ?? '');
      // A pooler puts the name of the project after a dot.
      reader.username = reader.username.replace(/^[^.]+/, 'revfloor_reader');
      reader.password = 'reader';
      await expect(readUsage(reader.href, 'SELECT * FROM revfloor_rls')).rejects.toThrow(
        'cannot see all the rows',
      );
    } finally {
      await client.query(drop).finally(() => client.end());
    }
  });
});

it('gives a Claude Code session none of the keys that the sources read', () => {
  for (const name of variables) vi.stubEnv(name, 'secret');
  vi.stubEnv('OTHER', 'kept');
  const environment = agentEnvironment();
  expect(Object.values(environment)).not.toContain('secret');
  expect(environment.OTHER).toBe('kept');
  vi.unstubAllEnvs();
});
