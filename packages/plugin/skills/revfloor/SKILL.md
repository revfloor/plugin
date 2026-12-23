---
name: revfloor
description: Finds which users of this app cost more in AI calls and store fees than they pay. Use it to set up Revfloor, or when someone asks which users lose money, what a user costs, how much margin a plan leaves, or what free users cost.
---

# Revfloor

If `revfloor.sql` exists in the project folder, go to "Answer". If not, set it up first.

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
- Do not suggest limits, prices or code changes unless the developer asks.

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
