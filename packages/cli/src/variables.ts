import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** Every variable that we read. A Claude Code session that we start gets none of them. */
export const variables = [
  'DATABASE_URL',
  'LITELLM_DATABASE_URL',
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
  'LANGFUSE_BASE_URL',
  'AI_GATEWAY_API_KEY',
] as const;
export type Variable = (typeof variables)[number];

/** Takes one value from the environment, or from the file that the person names. */
export const readValue = (name: Variable, folder: string, envFile?: string): string | undefined =>
  (envFile ? parseEnv(readFileSync(resolve(folder, envFile), 'utf8'))[name] : process.env[name]) ||
  undefined;

export function readAddress(name: Variable, folder: string, envFile?: string): string {
  const url = readValue(name, folder, envFile);
  if (!url) throw new Error(`${name} is not set. Use --env-file <path> to take it from a file.`);
  return url;
}
