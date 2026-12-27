# Combine abilities in code

An agent can combine abilities in a short JavaScript program, with loops, filters and calls at the
same time. It sends the program with the MCP tool `code`. In a terminal, use `suco code`:

```sh
suco code '
  const hosts = ["github.com", "example.org", "example.invalid"];
  const answers = await Promise.all(hosts.map((host) => tools["ping-host"]({ host })));
  return hosts.filter((_, i) => !answers[i].reachable);
'
```

This prints `{ "value": ["example.invalid"] }`. To read the program from stdin, use `suco code -`.

## What a program can do

- **Call an ability** with `await tools["ping-host"]({ host: "127.0.0.1" })`.
- **Find abilities.** `search("")` lists all abilities. `search("words")` gives the contracts of
  those that match.
- **Handle an error.** In `catch (e)`, `e._tag` is the name of the error, and `e` has its fields.
- **Wait** with `await sleep(5)`. Give it a number from 1 to 3600 seconds. Use it to pause
  before you check again in a program you only need once. An agent can have a shorter limit for one
  call, and then it stops the program.

A program is plain JavaScript, on purpose. Agents write it reliably, and nobody keeps it. The
sandbox has `Promise`, but not the Effect library. Each call is still a normal run: Suco checks the
input and the output, and puts the call in the [history](history.md).

`Promise.all` stops at the first call that fails. To go on with the other results, use
`Promise.allSettled`, or put a `try` around each call. In the example above, `Promise.all` is
correct, because `ping-host` gives `"reachable": false` for a host that does not answer.

## What a program cannot do

- It has no files, network, packages or timers. It can only call abilities and sleep.
- It cannot call an ability with the effect `destroys`, such as `replace-file`. The agent must call
  that ability as its own tool, so that the agent can ask you first.
- It cannot run for more than five seconds in which it neither calls an ability nor sleeps, or for
  more than one hour in total.
- It cannot return more than 1 MB.

## See what a program called

```sh
suco run inspect-runs --input '{"ability":"code"}'
```

This shows the abilities that the latest programs called. Suco does not keep the text of a
program.

## When to use something else

If you need the same program a second time, save it, so that the next agent finds it. Write a
[workflow](workflows.md) if it only joins abilities, and an [ability](write.md) if it needs code.

The [examples](../examples/README.md#ad-hoc-in-code) have more programs. A test runs each of them.
