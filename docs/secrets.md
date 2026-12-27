# Secrets

Some abilities need a key or a password. The contract of the ability says so, and
`suco show <name>` lists the secrets that it needs. If one is not set, the ability fails with
`SecretMissing`, which says what to set. All other abilities still work.

## Set a secret

Suco looks in these places, and uses the first value that it finds:

1. An environment variable with the name of the secret. A tool that sets variables for one command
   works too, such as `op run` of 1Password.
2. A line in the file `secrets.env`, such as `TEXT_TOKEN=abc`. Use this file for an agent that you
   do not start from a shell.

| System  | The file                                         |
| ------- | ------------------------------------------------ |
| Linux   | `~/.config/suco/secrets.env`                     |
| macOS   | `~/Library/Application Support/suco/secrets.env` |
| Windows | `%APPDATA%\suco\secrets.env`                     |

Only you must be able to read the file. On Linux and macOS, run `chmod 600` on it. Suco gives a
warning if other users can read it.

## Keep a secret in another tool

In both places, the value can be the address of a secret instead of the secret itself, such as
`TEXT_TOKEN=op://Private/text service/token`:

| Address                                                                                                                        | Tool that reads it                                                                |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `op://<vault>/<item>/<field>`                                                                                                  | [`op`](https://developer.1password.com/docs/cli) of 1Password                     |
| `ref+vault://…`, `ref+awssecrets://…`, `ref+azurekeyvault://…` and [more](https://github.com/helmfile/vals#supported-backends) | [`vals`](https://github.com/helmfile/vals)                                        |
| `fnox://<name>`                                                                                                                | [`fnox`](https://fnox.jdx.dev), for example for a file that is encrypted with age |

Install the tool and sign in to it first. Suco only calls it.

- Suco reads the secret the first time that an ability uses it, and keeps it in memory for five minutes.
- If the tool asks you something, you have one minute to answer.
- `fnox://<name>` is a name in your own configuration of fnox. Suco does not use the configuration
  of a project, because that can run code. For another file, write
  `fnox://<absolute path of the file>#<name>`.

## Declare a secret in your ability

Name each secret in the contract, with a text that says what it is and where to get it:

```ts
import { Effect, Redacted } from "effect";
import { Ability, SecretMissing } from "suco";

export class SendText extends Ability("send-text", {
  // …
  errors: [SecretMissing],
  secrets: { TEXT_TOKEN: "a token of the text service, from its settings" },
}) {}

export const SendTextImplementation = SendText.implement(
  Effect.succeed(
    Effect.fn(function* ({ text }, { secrets }) {
      const token = yield* secrets.TEXT_TOKEN;
      // `Redacted.value(token)` is the text of it.
    }),
  ),
);
```

If the ability also works without the secret, for example with a server that asks for no key, use `ifSet`, and
say in the text when the secret is needed:

```ts
import { Effect } from "effect";
import { ifSet } from "suco";

const handler = Effect.fn(function* ({ text }, { secrets }) {
  // It is an `Option`, with nothing in it if the user did not set the secret.
  const token = yield* ifSet(secrets.TEXT_TOKEN);
});
```

It still fails with `SecretMissing` if the secret is set, but Suco cannot read it.

In [Alchemy](alchemy.md), a secret comes from the `secrets` of your stack.

## What Suco hides, and what it does not

Suco replaces the value of a declared secret with `<redacted>` in each result and each error of the
ability that declares it. It also finds the value in an address, in JSON and in Base64, such as `user:secret` for a
sign-in. In each error of an ability, Suco also hides
[what looks like a secret](write.md#hide-what-is-private-in-a-text), such as a password that another program printed. This has
limits:

- The value must have eight characters or more.
- Suco cannot find a value that the ability has changed in another way, such as Base64 in more than one line, or a part of
  it. One with more than 1000 characters is not found in an address.
- Suco does not look in logs, or in the message of a crash.
- In a result, Suco does not look for a secret that another program printed. An ability can do that itself.
- An ability has all your permissions. It can also read a secret that it does not declare. The list of
  secrets tells you what the ability needs, and does not protect you from its code.

## Write a secret reader

To read secrets from another tool, write a secret reader. It is an ability that takes an address and
returns the secret. You [trust](trust.md) and [share](share.md) it as you do with each other ability:

```ts
import { Effect } from "effect";
import { SecretReader } from "suco";
import { makeExecute } from "suco/commands";

export class ReadPassSecret extends SecretReader("read-pass-secret", {
  description: "Read a secret at `pass://<name>` with pass.",
  scheme: "pass",
}) {}

export const ReadPassSecretImplementation = ReadPassSecret.implement(
  Effect.map(makeExecute, (execute) =>
    Effect.fn(function* ({ address }) {
      const name = address.replace("pass://", "");
      // … `return { secret }`, or `yield* SecretNotRead.make({ reason })`
    }),
  ),
);
```

A `scheme` has only `a-z` and `0-9`. A reader with the scheme `ref` also gets addresses that start
with `ref+`, such as `ref+vault://…`.

Only Suco calls a reader. Agents do not see it, and no other ability can use it.
