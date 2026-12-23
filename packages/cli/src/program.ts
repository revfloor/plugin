import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative } from 'node:path';

/**
 * Finds a program on the PATH and skips the project, so that a repository cannot bring its own
 * "claude" and have us run it. Windows would look in the current folder first.
 */
export function findProgram(name: string, project: string, path = process.env.PATH ?? '') {
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  for (const folder of path.split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const inside = relative(project, folder);
    if (!inside.startsWith('..') && !isAbsolute(inside)) continue;
    const program = join(folder, file);
    try {
      accessSync(program, constants.X_OK);
      if (statSync(program).isFile()) return program;
    } catch {}
  }
  return undefined;
}
