import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Outside the project, so a repository cannot arrive with its own query already approved. The path comes
 * from the operating system, because a project can set HOME or XDG_CONFIG_HOME for its commands.
 */
const file = () => join(userInfo().homedir, '.config', 'revfloor', 'approved.json');

/** One approval covers one query on one database. A change to either asks again. */
const fingerprint = (sql: string, target: string) =>
  createHash('sha256')
    .update(JSON.stringify([sql, target]))
    .digest('hex');

function approvals(): string[] {
  if (!existsSync(file())) return [];
  try {
    const list: unknown = JSON.parse(readFileSync(file(), 'utf8'));
    return Array.isArray(list) ? list.filter((entry) => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

export const isApproved = (sql: string, target: string) =>
  approvals().includes(fingerprint(sql, target));

export function approve(sql: string, target: string) {
  if (isApproved(sql, target)) return;
  mkdirSync(dirname(file()), { recursive: true, mode: 0o700 });
  const list = [...approvals(), fingerprint(sql, target)];
  writeFileSync(file(), `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
}
