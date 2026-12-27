import { styleText } from 'node:util';

/**
 * Text from the project, the agent or the database. Control characters could rewrite the screen, and
 * invisible ones could make a query look different from what it does.
 */
export const plain = (text: string) => text.replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '?');

/** For an id or a name inside a line, so that nobody can add lines of their own. */
export const oneLine = (text: string, most = 40) => plain(text).replace(/\s/g, ' ').slice(0, most);

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Breaks long lines between words, leaving room for the frame on the left. */
export function wrap(text: string): string {
  const width = Math.min(process.stdout.columns || 80, 90) - 6;
  return text.replace(new RegExp(`(.{1,${width}})(?:\\s+|$)`, 'g'), '$1\n').trimEnd();
}

/** A brand color where the terminal can show it, and the nearest basic color elsewhere. */
function brand(rgb: string, basic: 'yellow' | 'redBright') {
  return (text: string) =>
    process.stdout.isTTY && process.stdout.hasColors(2 ** 24)
      ? `\x1b[38;2;${rgb}m${text}\x1b[39m`
      : styleText(basic, text);
}

export const amber = brand('255;178;36', 'yellow');
export const loss = brand('255;92;57', 'redBright');
