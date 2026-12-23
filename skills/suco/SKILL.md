---
name: suco
description: Use before writing a script or a multi-step shell command for a task that could come up again, such as checking hosts, validating configuration or provisioning. Also use when asked to find, run, compose or create a suco ability.
---

# Suco

Suco runs abilities: capabilities with a checked input, output and errors. Its
MCP server offers each ability as a tool.

1. **Look first.** Search the suco tools for one that does the job, or part of it.
2. **Reuse it.** Call the tool. If it fails, its error has a `_tag` that names the
   cause. `inspect-runs` shows what recent runs of an ability did, step by step.
3. **Combine.** If several abilities together do the job, call them in turn.
4. **Add.** If the user names a Git repository that has abilities, run
   `../../src/main.ts add <owner/repo> [ability]`, a path from the folder of this
   file. From the next start of Suco, their code runs with the rights of the user, so
   ask the user first.
5. **Create.** If none fits and the task will come up again, offer to add an
   ability. Call `create-ability` with the path of a checkout of the suco
   repository as `repository`, then follow the steps that it returns and the
   rules in the `AGENTS.md` of that repository. Without a checkout, ask the user
   where it is. Do not write to the installed copy of this plugin: an update
   replaces it.

Write a plain command or script when the task is small and will not come up again.

The description of each tool gives its effect: `reads`, `writes` or `destroys`.
Suco does not ask for approval, so ask the user before you run one that destroys.
