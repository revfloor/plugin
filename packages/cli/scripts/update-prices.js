// Refreshes src/prices.json from LiteLLM's public price list (MIT). Run it with `npm run prices`.
import { readFileSync, writeFileSync } from 'node:fs';

const source =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const file = process.argv[2];
const list = file ? JSON.parse(readFileSync(file, 'utf8')) : await (await fetch(source)).json();

// US dollars per million tokens. Rounding removes the noise of floating point, not real digits.
const perMillion = (cost) => Number((cost * 1e6).toFixed(6));
const models = {};
for (const [name, entry] of Object.entries(list)) {
  const { litellm_provider: provider, mode } = entry;
  const input = entry.input_cost_per_token;
  const output = entry.output_cost_per_token;
  if (!['anthropic', 'openai', 'gemini'].includes(provider)) continue;
  if (!['chat', 'responses'].includes(mode) || !input || !output || name.includes('audio'))
    continue;
  models[name.split('/').at(-1)] = {
    input: perMillion(input),
    cached: perMillion(entry.cache_read_input_token_cost ?? input),
    cacheWrite: perMillion(entry.cache_creation_input_token_cost ?? input),
    output: perMillion(output),
  };
}

const sorted = Object.fromEntries(Object.entries(models).sort(([a], [b]) => (a < b ? -1 : 1)));
const date = new Date().toISOString().slice(0, 10);
const target = new URL('../src/prices.json', import.meta.url);
writeFileSync(target, `${JSON.stringify({ source, date, models: sorted }, null, 2)}\n`);
console.log(`${Object.keys(sorted).length} models, ${date}`);
