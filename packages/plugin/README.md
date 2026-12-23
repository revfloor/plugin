# Revfloor plugin

One plugin for Claude Code and Codex. It sets up Revfloor from the chat and answers questions such as
"which users cost me money?". It runs the [command](../cli/README.md), which does the work.

In Claude Code:

```
/plugin marketplace add revfloor/plugin
/plugin install revfloor@revfloor
```

In Codex:

```
codex plugin marketplace add revfloor/plugin
codex plugin add revfloor@revfloor
```

To try a change, use the path of your copy of the repository instead of `revfloor/plugin`.

## Who approves the query

`report` runs only a query that was approved for that database.

- **Claude Code:** the plugin asks for confirmation before `approve`, and shows the query from the file.
  It refuses `approve` when it is joined to another command. It recognizes the usual ways to write the
  command, not every disguise.
- **Codex:** `approve` writes outside the project, which its default sandbox blocks, so Codex has to ask.
- If you let an agent skip every question, this protection is gone too.

## Files

- `skills/revfloor/SKILL.md`: what the agent does. Both products read it.
- `hooks/`: the confirmation in Claude Code.
- `.claude-plugin/` and `.codex-plugin/`: a manifest for each product. Keep the versions equal.
- The marketplace files are at the root of the repository.
