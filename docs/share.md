# Share your abilities

Put the folders of your abilities in `abilities/` or `.agents/abilities/` of a Git repository, or at its top
level. Everybody who can read the repository can then [add](add.md) them.

## Let others find them

1. In the repository, run:

   ```sh
   suco share
   ```

2. Commit the file `abilities.json` that this writes, and push it to GitHub.
3. On GitHub, give the repository the topic `suco-abilities`.

Suco does only the first step for you. `find-shared-abilities` finds your abilities after the last one.

## What `suco share` checks

`suco share` **runs the code of the abilities**, and checks each of them:

- It loads, and `suco add` would accept it.
- Its description is one line of 20 to 600 characters, because others choose the ability by this text.
- The repository has a licence file.

If all is correct, it writes `abilities.json`, with the name, description, effect and secrets of each ability.

## Share code between abilities

Put code that several abilities use in a folder beside them whose name starts with an underscore, such as
`abilities/_messages/en.ts`. Import it from an ability:

```ts
import { greeting } from "../_messages/en.ts";
```

- The name after the underscore has the same rules as the name of an ability. Choose one that no other of your
  repositories uses, because they share your namespace.
- A helper can use other helpers. It can import what an ability can import, and has the same permissions.
- Helpers are not tools, and are not in the index.
- `suco add` finds the helpers that an ability imports, and copies each of these folders in full.
- `suco trust` also copies the helpers of an ability. If one of them changes, Suco asks you to trust the ability
  again.

If you change a helper, update all abilities that use it together. `suco add owner/repo` does that.
