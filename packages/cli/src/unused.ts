import { withoutAi } from './advice.ts';
import { formatCents } from './bill.ts';
import type { Result } from './flow.ts';
import type { Numbers } from './numbers.ts';
import { count, plain } from './text.ts';

const cell = (text: string) => {
  // A spreadsheet runs a cell that starts with one of these, and ids can come from anywhere. A number,
  // such as a phone number, stays as it is.
  const safe = plain(text).replace(/^(?:[=@\t]|[+-](?!\d+$))/, "'$&");
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** The command that lists these people. Odd file names stay out of it. */
export function listCommand(
  { paid, envFile, by }: { paid?: string; envFile?: string; by?: string },
  flag?: string,
): string {
  const file = (name: string) => (/^[\w./-]+$/.test(name) ? name : '<file>');
  return [
    'npx revfloor unused --ids',
    ...(flag ? [flag] : []),
    ...(paid ? [`--paid ${file(paid)}`] : []),
    ...(envFile ? [`--env-file ${file(envFile)}`] : []),
    ...(by === 'customer' ? ['--by customer'] : []),
  ].join(' ');
}

/** How many people pay and use no AI. */
export function unusedLine({ bills, who }: Pick<Numbers, 'bills' | 'who'>): string {
  const paying = bills.filter(({ paid }) => paid > 0n).length;
  return `${withoutAi(bills).length} of ${count(paying, `paying ${who}`)} used no AI in the last 30 days.`;
}

/** The people as a CSV, to use in a program that writes to them. The count is apart, so that it stays out of the file. */
export function unusedReport(numbers: Numbers): Result & { note: string } {
  const { bills, who, named, source } = numbers;
  const users = withoutAi(bills);
  const notes = [unusedLine(numbers)];
  if (users.length > 0 && users.length === bills.filter(({ paid }) => paid > 0n).length) {
    notes.push(
      'That is everybody who pays, so check that the ids and the calls are the right ones.',
    );
  }
  if ((source.nameless ?? 0n) > 0n) {
    notes.push(`Some calls have no ${who}, so some of them may have used it after all.`);
  }
  if (!named && users.length > 0) {
    notes.push('Their ids are hidden. Add --ids to list them.');
  }
  const rows = users.map(({ user, plan, paid }) =>
    [cell(user), cell(plan ?? ''), formatCents(paid).replace(/[$,]/g, '')].join(','),
  );
  return {
    outcome: 'report',
    users: bills.length,
    note: notes.join('\n'),
    text: named && rows.length > 0 ? [`${who}_id,plan,paid`, ...rows].join('\n') : undefined,
  };
}
