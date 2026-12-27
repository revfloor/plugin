# Revfloor

See which users of your app cost more in AI calls and store fees than they pay.

```
npx revfloor --demo   # made-up users
npx revfloor          # your own data
```

Or ask from a chat. In Claude Code:

```
/plugin marketplace add revfloor/plugin
/plugin install revfloor@revfloor
```

In Codex:

```
codex plugin marketplace add revfloor/plugin
codex plugin add revfloor@revfloor
```

Then: "Set up Revfloor, then tell me which users cost me money."

It works with PostgreSQL, Supabase included. A person approves the query before it runs, and it runs read only. If LiteLLM,
Langfuse or another tool already knows what each user costs, it can take the costs from there.
[What it can touch, and what the numbers leave out](packages/cli/README.md).

## What is here

- [`packages/cli`](packages/cli/README.md): the command
- [`packages/plugin`](packages/plugin/README.md): the plugin for Claude Code and Codex

This is an early version. It has been tried on small sample apps, on Linux only. If a number looks
wrong, open an issue, and leave out your query and your users' data.

MIT licensed.
