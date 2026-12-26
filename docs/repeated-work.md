# Find work that agents repeat

`find-repeated-work` reads the history of Claude Code, Codex and OpenCode on this computer. It returns the
series of commands that agents repeated, such as `git add`, `git commit` and `git push`. Each series is an
idea for an ability.

```sh
suco run find-repeated-work --input '{"days":30}'
```

A series is in the result if agents did it at least five times in that period. To change that, set
`minTimes`. The series that would save the most calls comes first.

You can also ask your agent: "Use Suco to find work that you repeat, and offer me an ability for it."

## What it reads, and what it shows

A command can have a secret or the name of a customer in it. For that reason, the result has only names
from a fixed list in Suco, such as `git push` or `docker build`:

- For your own scripts, it shows `make …` or `npm run …`, without the name of the script.
- It leaves out programs that are not in the list.

Suco sends nothing from the history to others. Your agent sees the result.

`find-repeated-work` reads only the usual folders in your home folder. If it cannot read all the history of
an agent, `unreadable` in the output has the name of that agent.
