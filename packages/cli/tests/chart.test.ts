import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';
import { chart } from '../src/chart.ts';
import { plain, wrap } from '../src/text.ts';

const draw = (amounts: number[], rows: number) =>
  stripVTControlCharacters(chart(amounts, rows)).split('\n');

describe('chart', () => {
  it('draws what is left above the line and what is lost below it', () => {
    expect(draw([8, 4, -8], 1)).toEqual(['█ ▄', '━━━━━', '    █']);
  });

  it('keeps the smallest loss visible', () => {
    expect(draw([1000, -1], 2)).toEqual(['█', '█', '━━━', '  ▀']);
  });

  it('draws only the line when nobody leaves or loses anything', () => {
    expect(draw([0, 0], 3)).toEqual(['━━━']);
  });
});

describe('plain', () => {
  it('shows characters that hide or reorder text', () => {
    expect(plain('a\u001b[2Jb \u202ec\u200bd\n\te')).toBe('a?[2Jb ?c?d\n\te');
  });
});

it('wraps between words and keeps every word', () => {
  const text = 'one two three '.repeat(20).trim();
  expect(wrap(text).split('\n').join(' ')).toBe(text);
  expect(
    Math.max(
      ...wrap(text)
        .split('\n')
        .map((line) => line.length),
    ),
  ).toBeLessThanOrEqual(84);
});
