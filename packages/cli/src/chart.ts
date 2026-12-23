import { styleText } from 'node:util';
import { amber, loss } from './text.ts';

const BLOCKS = ' ▁▂▃▄▅▆▇█';

/**
 * Draws one bar per amount: above the line when money is left, below it when it is lost. Both sides
 * use the same scale.
 */
export function chart(amounts: number[], rowsAbove: number): string {
  const largest = Math.max(...amounts.map(Math.abs));
  // Eighths of a row above the line. Terminals have only half blocks that hang from the top.
  const scale = largest === 0 ? 0 : (rowsAbove * 8) / largest;
  const lines: string[] = [];
  for (let row = rowsAbove - 1; row >= 0; row--) {
    const cells = amounts.map((amount) => {
      const height = amount > 0 ? Math.max(1, Math.round(amount * scale)) : 0;
      return BLOCKS[Math.min(8, Math.max(0, height - row * 8))];
    });
    if (cells.some((cell) => cell !== ' ')) lines.push(cells.join(' ').trimEnd());
  }
  lines.push(amber('━'.repeat(amounts.length * 2 - 1)));
  const depths = amounts.map((amount) =>
    amount < 0 ? Math.max(1, Math.round((-amount * scale) / 4)) : 0,
  );
  for (let row = 0; row * 2 < Math.max(...depths); row++) {
    const cells = depths.map((depth) => (depth >= row * 2 + 2 ? '█' : depth > row * 2 ? '▀' : ' '));
    lines.push(loss(cells.join(' ').trimEnd()));
  }
  return lines.join('\n');
}

/** The name, the sign of the brand and what the command does. */
export function intro(version: string): string {
  const sign = chart([6, 4, 7, 3, 6, 5, -2, 7, -7, 4, 6, 5], 1).split('\n');
  const text = [
    `${styleText('bold', 'revfloor')}${amber('_')} ${styleText('dim', version)}`,
    'Find the users who cost you more than they pay.',
  ];
  return sign.map((line, index) => (text[index] ? `${line}   ${text[index]}` : line)).join('\n');
}
