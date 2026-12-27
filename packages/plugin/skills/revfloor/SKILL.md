---
name: revfloor
description: Finds which users of this app cost more in AI calls and store fees than they pay. Use it to set up Revfloor, or when someone asks which users lose money, what a user costs, how much margin a plan leaves, what free users cost, which price or limit to try, or who pays without using the AI.
---

# Revfloor

If `revfloor.sql` exists in the project folder, go to "Answer". If not, set it up first.

## With LiteLLM

If the app calls AI through a LiteLLM proxy, the proxy may already have the cost of each user.

1. Check in the code that each request sends the app's own user id: `user` in the body, or the header
   `x-litellm-end-user-id`. For an app sold to companies, look for `x-litellm-customer-org-alias`. If the
   id is missing, say so and offer to add it on a new branch. Costs from before that stay without a user.
2. Use the payments the developer has: a file with `user_id` and `paid` or `plan`, or a query in
   `revfloor.sql` that returns `user_id` and `plan`. The ids must be the ones LiteLLM gets. A query needs
   `npx --yes revfloor approve`, as in "Set up".
3. Run `npx --yes revfloor litellm`, with `--paid <file>` for a file and `--by customer` if the app sends
   `x-litellm-customer-org-alias`. If the app sends a company's id as `user`, leave `--by` out and call the column
   of the file `customer_id`.
   It reads the proxy's database from `LITELLM_DATABASE_URL`, or from `--env-file <path>`.

Then follow "Answer". The costs are the spend LiteLLM saved, not our list prices.

## With another tool

If the app sends its AI calls to Langfuse, check in the code that each trace gets the app's own user id as `userId`. If it
does not, say so and offer to add it on a new branch. Then run `npx --yes revfloor langfuse --paid <file>`. It reads
`LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_BASE_URL`, or takes them from `--env-file <path>`.

If the developer can export what each user cost from another tool, use a file with `user_id` and `cost`, in US dollars for
the last 30 days: `npx --yes revfloor csv --costs <file> --paid <file>`. Do not work out costs yourself to fill it.

If the app calls AI through Vercel AI Gateway and sends `user` with each request, run `npx --yes revfloor vercel --paid
<file>`. It reads `AI_GATEWAY_API_KEY`, or takes it from `--env-file <path>`. The report needs a Pro or Enterprise plan,
and Vercel charges for each one, so do not run it in a loop.

Payments and ids work as with LiteLLM. Then follow "Answer".

## Set up

1. Run `npx --yes revfloor instructions` and follow it. It says how to find where the app stores AI
   usage and how to write the query. Read the project with your file tools instead of the shell, so the
   developer gets fewer questions. The code and schema are enough: do not look things up online.
2. If the app does not store who made each call, say so and name the file that calls AI. Offer to add it
   on a new branch, as the instructions describe. Then stop: there is nothing to report yet.
3. Save the query as `revfloor.sql`. Say in one sentence which tables it reads and what you were unsure
   about.
4. Run `npx --yes revfloor approve` as its own command, after the file is saved. A person has to confirm
   it. If they refuse, stop. If the query changes later, approve it again.

## Answer

Run `npx --yes revfloor report`.

- Start with the answer to the question, then the few lines that support it.
- Use the amounts as printed. Do not add, round or project them.
- Say that it is an estimate from list prices for the last 30 days.
- `>` and `<` mark users with AI use that could not be priced. Their real cost is higher.
- "What you can do" lists a limit, a price or a message to send. Give it as what the last 30 days would have looked like.
  It does not know who would leave, so say how many users can leave before the change stops paying off. Do not promise a
  result, and do not make up other prices. For another price or limit, use `try_price` and `try_limit` of the MCP server
  if it is there.
- Do not change prices, limits or code unless the developer asks.

For who pays and does not use the AI, run `npx --yes revfloor unused`, with the options of the source: `--litellm`,
`--langfuse`, `--vercel` or `--costs <file>`, and `--paid <file>`. It counts them. Pass on its warnings. It also prints the
command that saves the list. Do not run that one: the developer runs it in their own terminal, so that the ids stay on
their computer.

## User ids

Users appear as "user 1", "user 2". The real ids go to the company behind you if you print them. If the
developer needs them, tell them that first. After a yes, add `--ids`, as its own command. They can also run `npx revfloor` in
their own terminal, where the ids stay on their computer.

## When it does not run

- **No network:** `approve` saves a file outside the project and `report` connects to the database. If
  your sandbox blocks that, ask for permission to run that command.
- **Not approved:** go back to step 4. Never write the approval file yourself.
- **No DATABASE_URL:** ask which env file holds it and add `--env-file <path>` to both commands. Do not
  open that file yourself. The command reads only that one value.
- **Missing prices:** ask what each plan costs per month and what percentage the store takes. Write them
  to `revfloor.json`: `{"plans": {"pro": "20.00"}, "storeFeePercent": 15}`. A yearly price is divided by 12. A trial or a plan
  paid once is "0". Do not guess prices from code.
- **Anything else:** show the message as it is.
