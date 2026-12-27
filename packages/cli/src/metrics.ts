import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { withoutAi } from './advice.ts';
import { type Numbers, type ReadNumbers, totals } from './numbers.ts';
import { plain } from './text.ts';

/** Prometheus keeps one series for each user, so only the ones who lose the most get their own. */
const MAX_USERS = 50;

const dollars = (cents: bigint) => {
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, '0');
  return `${cents < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
};

const label = (text: string) =>
  plain(text).slice(0, 80).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', ' ');

/** The numbers as text that Prometheus reads. They cover the last 30 days, so they are gauges. */
export function metrics(numbers: Numbers): string {
  const { bills, who } = numbers;
  const { paid, fee, ai, left, below, lost, free, incomplete } = totals(numbers);
  const gauge = (name: string, help: string, rows: [labels: string, value: string | number][]) =>
    [
      `# HELP revfloor_${name} ${help}`,
      `# TYPE revfloor_${name} gauge`,
      ...rows.map(([labels, value]) => `revfloor_${name}${labels} ${value}`),
    ].join('\n');
  const users = below.slice(0, MAX_USERS);
  const each = (value: (bill: (typeof users)[number]) => bigint): [string, string][] =>
    users.map((bill) => [`{${who}="${label(bill.user)}"}`, dollars(value(bill))]);
  return `${[
    gauge('paid_dollars', 'What all users paid in the last 30 days.', [['', dollars(paid)]]),
    gauge('store_fees_dollars', 'What the stores kept of it.', [['', dollars(fee)]]),
    gauge('ai_cost_dollars', 'What the AI of all users cost.', [['', dollars(ai)]]),
    gauge('left_dollars', 'What is left after fees and AI.', [['', dollars(left)]]),
    gauge('lost_dollars', 'What the users who cost more than they pay cost above it.', [
      ['', dollars(lost)],
    ]),
    gauge('users', 'Users in the last 30 days.', [
      ['{state="losing"}', below.length],
      ['{state="covered"}', bills.length - below.length - free],
      ['{state="free"}', free],
    ]),
    gauge('paying_users_without_ai', 'Users who pay and used no AI in the last 30 days.', [
      ['', withoutAi(bills).length],
    ]),
    gauge('users_not_fully_priced', 'Users whose real cost is higher than shown.', [
      ['', incomplete],
    ]),
    gauge(
      'user_left_dollars',
      `What is left of each ${who} who costs more than they pay, up to ${MAX_USERS}.`,
      each((bill) => bill.left),
    ),
    gauge(
      'user_cost_dollars',
      `What each of those ${who}s costs, fees included.`,
      each((bill) => bill.cost),
    ),
  ].join('\n')}\n`;
}

/** Answers Prometheus until the program stops. Without `host`, only this computer can read it. */
export async function serveMetrics(
  read: ReadNumbers,
  { host = '127.0.0.1', port }: { host?: string; port: number },
): Promise<string> {
  await read();
  const server = createServer(async (request, response) => {
    if (request.method !== 'GET' || request.url?.split('?')[0] !== '/metrics') {
      response.writeHead(404).end('The numbers are at /metrics\n');
      return;
    }
    try {
      const text = metrics(await read());
      response.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
      response.end(text);
    } catch (error) {
      // Prometheus marks the target as down. The reason stays in this terminal.
      console.error(plain(error instanceof Error ? error.message : String(error)));
      response.writeHead(503).end('Could not read the numbers\n');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address() as AddressInfo;
  return `Prometheus can read the numbers at http://${host}:${address.port}/metrics\nFor the dashboard: npx revfloor grafana > revfloor-dashboard.json, then import that file in Grafana.`;
}
