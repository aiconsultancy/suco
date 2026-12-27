# Trust the abilities of a project

A project can have its own abilities in `.agents/abilities` at its top level, for all who work on it.
Everybody who can change the project can change them. So **Suco does not run an ability of a project before
you trust it.** Until then, each start gives a warning that names it.

## Trust an ability

1. Read its files, and what they import.
2. Run this in the folder of the project:

   ```sh
   suco trust say-hello
   ```

This also trusts the abilities and the helpers of the project that it imports, and names them.

Suco copies the files before it asks you, so your yes is for exactly these. It then loads each ability one time,
which runs its code. If one does not work, Suco says why, and trusts none of them.

Suco copies these files to its [state folder](settings.md#files), and runs only that copy. If a file in the
project changes, Suco stops offering the ability until you trust it again. You trust an ability once for all
worktrees of a repository.

## Make an ability for a project

Ask your agent, or run this in the top folder of the project:

```sh
suco run create-ability --input \
  '{"repository":".","name":"check-release","description":"Say if this project is ready for a release."}'
```

This writes a contract and a behaviour that work, but only as an example, and prints the next steps.
[Write an ability](write.md) explains the files.

## What trust does not do

**Trust is guidance, and not a guarantee.** It helps you and your agent to look at code before it runs, and
Suco does its best to notice when you should. It is not a sandbox:

- A trusted ability has your permissions. It can start other programs and files, also files of the project that
  can change later. Look for that when you read it.
- An agent has your permissions too, so it can go around all of this.

If you want more than guidance, set your agent to ask you before it runs `suco trust`, or
`main.ts trust` of the plugin.

## When Suco asks you

| Who wrote the code                                                           | What `suco trust` does                                                                                                     |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Somebody else committed it, or you got it with `suco add` from somebody else | It asks you in your terminal. For an agent, it fails with `TrustNotConfirmed`, and tells the agent to give you the command |
| Only you committed it, or nobody did yet                                     | It does not ask. Suco tells your agent to ask you first, unless the agent wrote all of the code in the same session        |
| You trust it already, and it did not change                                  | It does not ask again. So an agent can write an ability that uses it                                                       |

"Somebody else" also applies to files that the ability imports, and to files that you or your agent changed after
somebody else committed them.

Suco compares the email addresses in the commits with `git config user.email`. This can be wrong: everybody
can write any address in a commit, and a copy of their code in a new folder has no commit.

On a build server, where `CI` is set and no agent runs the command, Suco does not ask.

## Names

An ability of a project cannot replace an ability of Suco, or one of yours. If the project has another one with
the same name, you and your agent get yours. Only the abilities of the project that use the other one get it, and
only if you trust it. `suco show` and the history name it `say-hello (of this project)`. An agent does not see it, but
with this whole name in quotes, you can look at it, run it, and show or clear [what it keeps](state.md).

State and kept results go by the name. So if you add an ability with the name of one that ran in the project before,
yours continues with what that one kept, and that one starts again. `suco state say-hello --clear` forgets it.

If your home folder is itself the project, its abilities are yours, and Suco runs them without this step.
