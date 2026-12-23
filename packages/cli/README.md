# revfloor

See which users of your app cost more than they pay.

```
npx revfloor --demo   # made-up users
npx revfloor          # your own data
```

## What it does

1. It asks Claude Code to find where your app stores AI usage and to write one query. Without Claude
   Code, it prints the instructions for another coding agent.
2. It saves the query as `revfloor.sql` and offers to show it before anything runs.
3. After you say yes, it runs the query on the PostgreSQL database in `DATABASE_URL`.
4. It asks what each plan costs and what the store takes, and saves that in `revfloor.json`.

If your app does not store who made each AI call, it says so and offers to have Claude Code add it on a
new branch.

## Use it from Claude Code or Codex

The [plugin](../plugin/README.md) does the same from a chat. It uses three commands that ask nothing:

- `npx revfloor instructions` says how to write the query.
- `npx revfloor approve` allows the query in `revfloor.sql` on one database. The approval is kept in
  `~/.config/revfloor`, outside the project. A changed query needs a new one.
- `npx revfloor report` runs an approved query and prints the result. Users appear as "user 1", because
  the output goes to the company behind the agent. `--ids` shows the real ids.

`--env-file .env` takes `DATABASE_URL` from a file, so the agent does not have to open it. The approval
keeps these commands honest. It does not limit what else your agent may do in your terminal.

## What it can touch

This is about `npx revfloor` in your terminal. From a chat, your agent keeps its usual tools and
permissions, and only its instructions tell it to leave `.env` files alone.

- **Your code, to write the query.** Claude Code gets three tools: read, search and list files in this
  folder. It cannot run commands or change files. It cannot open `.env*`, `*.env`, `.npmrc`, `.netrc`,
  `*.pem`, `*.key`, `*.p8`, `*.p12`, `*credentials*.json` or `*service-account*.json`. Keys kept
  elsewhere, such as in code, are not blocked. What it reads goes to Anthropic, as always.
- **Your code, to add missing data.** Only if you say yes to a second question. This is a normal Claude
  Code session on a new branch. It can change files and run commands, and it asks you first unless your
  own Claude Code rules already allow it.
- **Your database.** One `SELECT` in a read-only transaction, stopped after 60 seconds. A function with
  side effects could still do harm, so read the query first. A copy or a read-only user is safest.
- **Your users' data.** It stays on your computer when you run the command yourself. From an agent, the
  plans, amounts and costs go to the company behind it, without user ids.
- **Us.** This version sends us nothing. A later one may send anonymous counts: how the run ended and
  roughly how many users it found. It will say so before it does, and `REVFLOOR_TELEMETRY=0` or
  `DO_NOT_TRACK=1` will turn it off.

## What the numbers leave out

The result is an estimate for the last 30 days. It uses list prices from
[LiteLLM](https://github.com/BerriAI/litellm) (MIT) and ignores discounts, refunds, currencies and the
higher prices some models have for long prompts. A model without a list price is named, not counted.

## Working on it

From the repository, `npm run build -w revfloor && node packages/cli/dist/cli.js --demo` runs your copy.
`npm run prices -w revfloor` refreshes the price list. The database tests run when `TEST_DATABASE_URL`
points to a PostgreSQL you can throw away.
