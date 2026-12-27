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

5. It prints which users cost more than they pay, and what you can do about it.

If your app does not store who made each AI call, it says so and offers to have Claude Code add it on a
new branch.

## What it suggests

Under the numbers, the report says what you can do:

- **A limit** for each plan that loses money: the most AI a user can use before you lose, how many users it would have
  stopped and how much it would have saved.
- **A higher plan** for the users who cost too much, and what they would have to pay to cover their own AI.
- **A new price**, if a rise for everybody makes up for the loss without doubling the price. It says how many users can
  leave before you keep less than today.
- **Your free users**, when they cost more than you lose on the paying ones.
- **Who pays and does not use the AI.** To list them, for a message that shows them what it does:

```
npx revfloor unused --ids > people.csv
```

The file has `user_id`, `plan` and `paid`. Add `--litellm`, `--langfuse`, `--vercel` or `--costs costs.csv`, and `--paid
paid.csv`, if the costs come from there. The command warns you when the list can be wrong: when some calls have no user
id, and when the AI use of some ids matches nobody in your payments.

All of it comes from your last 30 days. Revfloor does not know how your users would react to a new price or a limit, so
it does not predict it. It changes nothing by itself. A payments file with `paid` has no plans, so there it suggests no
new price for a plan.

## With LiteLLM

If your app calls AI through a [LiteLLM](https://docs.litellm.ai) proxy with a database, the proxy already saves
the `spend` of each user. It needs your own user id in the `user` field of every request. Then:

```
export LITELLM_DATABASE_URL=postgresql://…   # the database of the proxy
npx revfloor litellm --paid paid.csv
```

LiteLLM does not know what people pay. That comes from one of two places:

- **A CSV file** with the columns `user_id` and `paid`, or `user_id` and `plan`. `paid` is in US dollars for the
  last 30 days. A user can have several lines, and a refund is a negative amount. Exports from Stripe or a store
  need these column names first.
- **Your database.** Without `--paid`, it runs the query in `revfloor.sql` that you approved with
  `npx revfloor approve`. Only `user_id` and `plan` are read.

The ids must be the same on both sides. The report names what it could not place: spend without a user, users
who are not in your payments, and models that LiteLLM saved at $0 because it has no price for them. With plans,
it also prints the highest monthly `max_budget` that keeps a user from costing more than they pay. It does not
set it.

**If your customers are companies**, send the id of the company as `user` and put their monthly fees in a CSV
file with the columns `customer_id` and `paid`, in US dollars. Set the store fee to 0 if you send invoices. If `user` already holds a person, use the customer
organizations of LiteLLM 1.111 or later and add `--by customer`. Without a LiteLLM Enterprise license you can create
[up to 5](https://docs.litellm.ai/docs/proxy/customer_management/track-customer-spend).
A `cost_margin_config` in LiteLLM is part of `spend`, so it counts as a cost here.

Tested with LiteLLM 1.115.0.

## With another tool

**Langfuse.** If your app sends its AI calls to [Langfuse](https://langfuse.com/docs) with your own user id as `userId`, it
already has the cost of each user:

```
export LANGFUSE_PUBLIC_KEY=… LANGFUSE_SECRET_KEY=…
export LANGFUSE_BASE_URL=https://cloud.langfuse.com   # your region, or your own server
npx revfloor langfuse --paid paid.csv
```

It reads the costs Langfuse has, sent by your app or worked out from its model prices, and names the models it has no
price for. A server of your own needs Langfuse 4. Most apps need one request for each report. Above 1,000 pairs of user
and model it asks again for every 100 users in your payments, and the users who are not there are counted as "at least".
The free plan of Langfuse Cloud allows
[100 requests a day](https://langfuse.com/faq/all/api-limits), so with `metrics` read it once an hour.

Tested with Langfuse 4.106.0 on our own server, also with calls from the Vercel AI SDK 7.1.21. On Langfuse Cloud we only
checked that it refuses a wrong key.

**A CSV file.** If something else knows what each user costs, export it to a CSV file with the columns `user_id` and `cost`:

```
npx revfloor csv --costs costs.csv --paid paid.csv
```

`cost` is in US dollars for the last 30 days, which the command cannot check. A user can have several lines. Write
decimals with a dot, or with a comma if the columns are separated by semicolons. An amount with a separator for
thousands is refused. A `model` column is optional: with it, a model that always costs $0 is named instead of counted
as free. A line at $0 without a model counts as somebody who did not use the AI. A line without an
id counts as spend of nobody.

**Vercel AI Gateway** has a
[report](https://vercel.com/docs/ai-gateway/observability-and-spend/custom-reporting) of the cost of each user, if you send your own id as `user` with each request:

```
export AI_GATEWAY_API_KEY=…
npx revfloor vercel --paid paid.csv
```

It takes what Vercel charged. Calls with your own provider keys are charged $0 there, so for those it takes Vercel's
market price. The report needs a Pro or Enterprise plan. Each run asks for it three times, and Vercel charges for that.
Built from Vercel's documentation. **Not tried yet with a real account.**

Payments work as with LiteLLM. For companies, call the column of the payments file `customer_id`.

## Supabase

Copy the address from "Connect" into `DATABASE_URL`. The direct connection works, and so does the pooler.

- **A read-only user** needs `BYPASSRLS`, because tables on Supabase usually have row level security. Without it the
  command stops, instead of reporting on the few rows it can see.
- **An encrypted connection** needs Supabase's [certificate](https://supabase.com/docs/guides/platform/ssl-enforcement).
  Download it and add `?sslmode=verify-full&sslrootcert=<file>` to the address. Without `sslmode`, the driver does not
  encrypt.

Tested with Supabase's own PostgreSQL 17.12 and Supavisor 2.10.6 images on one computer, not with a hosted project.

## Ask over MCP

Approve your query once with `npx revfloor approve`, or add `--litellm`, `--langfuse`, `--vercel` or `--costs costs.csv` to take the
costs from there. Then add the server
to a program that speaks MCP. In Claude Code:

```
claude mcp add revfloor -- npx revfloor mcp --env-file .env
```

Ask what to change to earn more, who you lose money on, who pays without using the AI, what would be left at another
price, or whom a limit would stop. It only reads: it cannot
approve a query, change a price or set a limit. Users have numbers instead of ids unless you add `--ids`. Try it with
`npx revfloor mcp --demo`.

## Follow it in Grafana

```
npx revfloor metrics                              # keeps running, on 127.0.0.1:9464
npx revfloor grafana > revfloor-dashboard.json    # import this file in Grafana
```

Let your Prometheus read it:

```yaml
scrape_configs:
  - job_name: revfloor
    scrape_interval: 5m
    static_configs:
      - targets: ["localhost:9464"]
```

If Prometheus runs in a container or on another computer, add `--host 0.0.0.0`. Then anyone who can reach that address
can read the amounts. At most 50 users have their own line, the ones you lose the most on. Without `--ids` the numbers
follow that order, so "user 1" can be someone else tomorrow.

To get an alert when somebody costs more than they pay, add a rule in Grafana on this query, with "is above 0" as the
condition, and choose where Grafana writes to you:

```
revfloor_users{state="losing"}
```

`revfloor_paying_users_without_ai` counts the users who pay and used no AI. An alert on it works the same way.

In Prometheus, the same rule for your Alertmanager is:

```yaml
groups:
  - name: revfloor
    rules:
      - alert: UsersCostMoreThanTheyPay
        expr: revfloor_users{state="losing"} > 0
        annotations:
          summary: "{{ $value }} users cost more than they pay"
```

Tested with Prometheus 3.17.0 and Grafana 13.4.1.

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
  own Claude Code rules already allow it. It does not get the keys and database addresses that Revfloor reads from
  your environment.
- **Your database.** One `SELECT` in a read-only transaction, stopped after 60 seconds. A function with
  side effects could still do harm, so read the query first. A copy or a read-only user is safest.
- **Your users' data.** It stays on your computer when you run the command yourself. From an agent, the
  plans, amounts and costs go to the company behind it, without user ids.
- **Us.** This version sends us nothing. A later one may send anonymous counts: how the run ended and
  roughly how many users it found. It will say so before it does, and `REVFLOOR_TELEMETRY=0` or
  `DO_NOT_TRACK=1` will turn it off.

## What the numbers leave out

The result is an estimate for the last 30 days. With LiteLLM, Langfuse, Vercel or a costs file, the costs are the ones you already have. Otherwise it uses list prices from
[LiteLLM](https://github.com/BerriAI/litellm) (MIT) and ignores discounts, refunds, currencies and the
higher prices some models have for long prompts. A model without a list price is named, not counted.

## Working on it

From the repository, `npm run build -w revfloor && node packages/cli/dist/cli.js --demo` runs your copy.
`npm run prices -w revfloor` refreshes the price list. The database tests run when `TEST_DATABASE_URL`
points to a PostgreSQL you can throw away.
