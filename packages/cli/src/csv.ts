/** The cells of one line. A cell in quotes can hold the separator, and a quote written twice. */
function split(line: string, separator: string): string[] {
  const cells = [''];
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line.charAt(i);
    if (char === '"' && quoted && line.charAt(i + 1) === '"') {
      cells[cells.length - 1] += char;
      i += 1;
    } else if (char === '"') quoted = !quoted;
    else if (char === separator && !quoted) cells.push('');
    else cells[cells.length - 1] += char;
  }
  return cells.map((cell) => cell.trim());
}

/** The lines of a CSV file, with the number each has in the file. */
export function readTable(text: string) {
  const [first = '', ...lines] = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const separator = first.includes(';') ? ';' : ',';
  const header = split(first, separator).map((name) =>
    name.toLowerCase().replace(/^customer_id$/, 'user_id'),
  );
  const rows = lines.flatMap((line, index) =>
    line.trim() ? [{ line: index + 2, cells: split(line, separator) }] : [],
  );
  return { header, rows, separator };
}
