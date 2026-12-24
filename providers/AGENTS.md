# Abilities and Providers

Read this before you add or change an ability of Suco. The rules in the `AGENTS.md` of the
repository also apply.

## A provider

- **A provider** has an `index.ts` that exports each contract, each `Live`, `provider`, and
  the client if it has one. With `clients`, only its own abilities get that client. The
  client is in `client/` and reads its own settings.
- **A new provider** also needs a `package.json`, a name in `exports` of the root
  `package.json` and an import and an entry in `packages` in
  `packages/cli/src/providers.ts`. Then run `bun install`.

## An ability

For an ability in `.agents/abilities`, also read `packages/library/AGENTS.md`.
Import only packages that `modules` lists. Do not use `create-ability` or
register the ability in a provider.

- **Compose first.** If two or more abilities do the job together, add a composite.
  `providers/hosts/src/check-hosts` is the example.
- **Create last.** Scaffold with `create-ability` in the provider that it belongs to. Then
  export its contract and its `Live` from the `index.ts` of the provider, and add the `Live`
  to `provider` there. The catalogue works out the start order. A test fails if you do not
  register it.
- **One folder per ability.** `contract.ts` says what the ability does. `live.ts` holds its
  behaviour. In the same provider, import other abilities only by `contract.ts`. A test
  fails if you import another ability's `live.ts`.
- **Errors are part of the contract.** Declare each expected failure in `errors`. A
  composite also declares the sub-ability failures it passes on.
- **`uses` must match the code.** The typecheck fails if `live.ts` calls an ability that
  `uses` does not list, or if `uses` lists one it does not need. At run time an ability can
  reach only the abilities in its `uses`.
- **`effect` is a safety label.** Use `reads`, `writes` or `destroys`. A composite inherits
  the most severe label of the abilities it uses. Suco does not ask for approval: the
  calling agent's harness decides from the label.
- **State.** To remember something between calls, declare `state` in the contract and add
  `StateUnavailable` to `errors`. Only the ability's own handler gets it, as its second
  argument: `state.get` and `state.modify`. `watch-hosts` is the example. Do the slow work
  first and call `modify` last, because it locks the file. Do not store secrets, or a copy
  of what another system tracks. If you change the Schema of `state`, make sure that it
  still decodes what is stored. For state of one process, use a `Ref` in `live.ts`.
- **Secrets.** Declare each key or password in `secrets` of the contract, with what it is,
  and add `SecretMissing` to `errors`. The handler gets it in its second argument. Do not
  read it in another way: Suco hides only declared secrets in results and errors. Do not
  write one to a log.
- **Kept results.** `keepResults: <count>` keeps the last results with their inputs, and
  `read-results` reads them. Use it if a later call has to compare. They are plain text on
  the disk, so do not use it for personal data.
- **Outside APIs.** Test an ability that calls one against an emulator of it, as
  `providers/linear/tests/linear.test.ts` does. An emulator can accept what the API refuses,
  so also check requests against the API's own schema.
- **History of agents.** `find-repeated-work` reads private history. Each word that it gives
  must come from the lists in its `steps.ts`. Add only names of public tools there.
