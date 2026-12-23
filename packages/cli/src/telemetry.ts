export type Outcome =
  | 'demo'
  | 'report'
  | 'query_written'
  | 'not_stored'
  | 'no_ai'
  | 'no_agent'
  | 'approved'
  | 'cancelled'
  | 'failed';

/** PostHog's public project key. While it is empty, nothing is sent. */
const KEY = '';
const HOST = 'https://eu.i.posthog.com';

export const notice =
  'Revfloor sends us anonymous counts: how the run ended and roughly how many users it found.\nNo ids, amounts, code or queries. Turn it off with REVFLOOR_TELEMETRY=0.';

export function telemetryOn(env: NodeJS.ProcessEnv = process.env, key = KEY): boolean {
  const off = env.REVFLOOR_TELEMETRY === '0' || env.REVFLOOR_TELEMETRY === 'false';
  const doNotTrack = env.DO_NOT_TRACK !== undefined && env.DO_NOT_TRACK !== '0';
  return key !== '' && !off && !doNotTrack && !env.CI;
}

/** A range instead of the number, so that a run cannot be matched to an app. */
export function roughly(count: number): string {
  if (count === 0) return '0';
  if (count < 10) return '1-9';
  if (count < 100) return '10-99';
  if (count < 1000) return '100-999';
  return '1000+';
}

export function makeEvent(outcome: Outcome, users: number | undefined, version: string, key = KEY) {
  return {
    api_key: key,
    event: 'cli_run',
    // New for every run, so runs cannot be linked to each other.
    distinct_id: crypto.randomUUID(),
    properties: {
      outcome,
      version,
      ...(users === undefined ? {} : { users: roughly(users) }),
      $process_person_profile: false,
      $geoip_disable: true,
      $ip: null,
    },
  };
}

/** Never slows the command down by more than a second, and never fails it. */
export async function send(outcome: Outcome, users: number | undefined, version: string) {
  if (!telemetryOn()) return;
  try {
    await fetch(`${HOST}/i/v0/e/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makeEvent(outcome, users, version)),
      signal: AbortSignal.timeout(1000),
    });
  } catch {}
}
