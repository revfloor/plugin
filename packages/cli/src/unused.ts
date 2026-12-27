import { doubts, withoutAi } from './advice.ts';
import { formatCents } from './bill.ts';
import type { Result } from './flow.ts';
import type { Numbers } from './numbers.ts';
import { count, plain } from './text.ts';

// A spreadsheet runs a cell that starts with one of these, and ids can come from anywhere. A phone number
// or an id with letters, digits and dashes cannot do harm, so it stays as it is.
const harmless = (text: string) =>
  /^(?:\+\d+|-[\w-]+)$/.test(text) ? text : plain(text).replace(/^[=@\t+-]/, "'$&");

const cell = (text: string) => {
  const safe = harmless(text);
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
    '> people.csv',
  ].join(' ');
}

/** How many people pay and use no AI. */
export function unusedLine({ bills, who }: Pick<Numbers, 'bills' | 'who'>): string {
  const paying = bills.filter(({ paid }) => paid > 0n).length;
  return `${withoutAi(bills).length} of ${count(paying, `paying ${who}`)} used no AI in the last 30 days.`;
}

/** The count, what can be wrong with it, and how to see the ids when they are hidden. */
export function unusedLines(numbers: Numbers): string[] {
  const { bills, named, source } = numbers;
  const unused = withoutAi(bills).length;
  if (unused === 0) return [unusedLine(numbers)];
  const everybody = unused === bills.filter(({ paid }) => paid > 0n).length;
  return [
    unusedLine(numbers),
    ...(everybody
      ? ['That is everybody who pays, so check that the ids and the calls are the right ones.']
      : []),
    ...doubts(source),
    ...(named
      ? []
      : ['Their ids are hidden. A person can save them from a terminal:', source.list ?? '']),
  ];
}

/** The people as a CSV, to use in a program that writes to them. The count is apart, so that it stays out of the file. */
export function unusedReport(numbers: Numbers): Result & { note: string } {
  const { bills, who, named } = numbers;
  const users = withoutAi(bills);
  const notes = unusedLines(numbers);
  const changed = named ? users.filter(({ user }) => harmless(user) !== user).length : 0;
  if (changed > 0) {
    notes.push(
      `${count(changed, 'id')} could run as a formula in a spreadsheet or had hidden characters, so the file has a changed copy.`,
    );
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
