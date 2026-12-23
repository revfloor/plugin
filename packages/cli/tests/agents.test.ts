import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentApprove, agentReport } from '../src/agent-report.ts';
import { approve, isApproved } from '../src/approval.ts';

const home = vi.hoisted(() => ({ folder: '' }));
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  userInfo: () => ({ homedir: home.folder }),
}));

const temporary = () => mkdtempSync(join(tmpdir(), 'revfloor-'));
const address = process.env.TEST_DATABASE_URL ?? 'postgres://u:p@localhost:1/app';
const sql = `SELECT 'secret-id' AS user_id, 'pro' AS plan, 'claude-sonnet-5-6' AS model,
  20000000 AS input_tokens, 0 AS cached_tokens, 0 AS cache_write_tokens, 0 AS output_tokens`;

let project: string;
beforeEach(() => {
  home.folder = temporary();
  vi.stubEnv('DATABASE_URL', address);
  project = temporary();
});

const setUp = () => {
  writeFileSync(join(project, 'revfloor.sql'), sql);
  writeFileSync(join(project, 'revfloor.json'), '{"plans":{"pro":"20"},"storeFeePercent":15}');
};

describe('approval', () => {
  it('covers one query on one database', () => {
    approve('select 1', 'local');
    expect(isApproved('select 1', 'local')).toBe(true);
    expect(isApproved('select 2', 'local')).toBe(false);
    expect(isApproved('select 1', 'production')).toBe(false);
  });
});

describe('report for an agent', () => {
  it('needs a query', async () => {
    await expect(agentReport(project, {})).rejects.toThrow('no revfloor.sql');
  });

  it('does not run a query that nobody approved', async () => {
    setUp();
    await expect(agentReport(project, {})).rejects.toThrow('Nobody has approved');
  });

  it('takes the address from a file', async () => {
    setUp();
    vi.stubEnv('DATABASE_URL', '');
    await expect(agentReport(project, {})).rejects.toThrow('--env-file');
    writeFileSync(join(project, '.env'), 'DATABASE_URL=postgres://u:p@other:5/app\nKEY=x');
    await expect(agentReport(project, { envFile: '.env' })).rejects.toThrow('on u@other:5/app');
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('leaves user ids out unless asked', async () => {
    setUp();
    expect(agentApprove(project).text).toContain('20000000 AS input_tokens');
    const { text } = await agentReport(project, {});
    expect(text).toMatch(/user 1 +\$20\.00 +\$43\.00 +-\$23\.00/);
    expect(text).not.toContain('secret-id');
    expect((await agentReport(project, { ids: true })).text).toContain('secret-id');
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('names the plans that need a price', async () => {
    setUp();
    agentApprove(project);
    rmSync(join(project, 'revfloor.json'));
    await expect(agentReport(project, {})).rejects.toThrow(
      'the store fee and a monthly price for these plans: pro',
    );
  });

  it('asks again when the query changes', async () => {
    setUp();
    agentApprove(project);
    writeFileSync(join(project, 'revfloor.sql'), sql.replace('2000', '3000'));
    await expect(agentReport(project, {})).rejects.toThrow('Nobody has approved');
  });

  it('refuses a query that changed after a person saw it', () => {
    setUp();
    const sha256 = createHash('sha256').update(sql).digest('hex');
    expect(agentApprove(project, { sha256 }).outcome).toBe('approved');
    writeFileSync(join(project, 'revfloor.sql'), 'select 2');
    expect(() => agentApprove(project, { sha256 })).toThrow('Nothing was approved');
  });

  it('ignores an approval that the project brings along', async () => {
    setUp();
    agentApprove(project);
    const brought = home.folder;
    home.folder = temporary();
    vi.stubEnv('XDG_CONFIG_HOME', join(brought, '.config'));
    vi.stubEnv('HOME', brought);
    await expect(agentReport(project, {})).rejects.toThrow('Nobody has approved');
  });

  it('accepts an absolute path to the env file', () => {
    setUp();
    const envFile = join(temporary(), 'app.env');
    writeFileSync(envFile, 'DATABASE_URL=postgres://u:p@other:5/app');
    expect(agentApprove(project, { envFile }).text).toContain('u@other:5/app');
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)(
    'does not pass on values from the database',
    async () => {
      setUp();
      const failing = [
        ["'pro'", "'ann@example.com'", 'does not seem to hold plan names'],
        ['20000000', "('ann@example.com')::int", 'can hold user data'],
        ['20000000', "'ann@example.com'", 'can hold user data'],
        ['20000000', 'no_such_column', 'no_such_column'],
      ] as const;
      for (const [from, to, message] of failing) {
        writeFileSync(join(project, 'revfloor.sql'), sql.replace(from, to));
        agentApprove(project);
        const error = await agentReport(project, {}).catch((reason: Error) => reason);
        expect(String(error)).toContain(message);
        expect(String(error)).not.toContain('ann@');
      }
    },
  );
});
