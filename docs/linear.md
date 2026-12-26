# Linear

Suco does not have these abilities built in. Add them first:

```sh
suco add linear
```

Three abilities work with the issues of a [Linear](https://linear.app) team:

| Ability               | What it does                                                                      |
| --------------------- | --------------------------------------------------------------------------------- |
| `find-linear-issues`  | Finds issues                                                                      |
| `create-linear-issue` | Creates an issue, also if there is one with the same title                        |
| `ensure-linear-issue` | Creates an issue only if no open issue has the same title, in upper or lower case |

They need the [secret](secrets.md) `LINEAR_API_KEY`. It is a personal API key, which you make in Linear
under **Settings > Security & access**.

```sh
suco run ensure-linear-issue --input '{"team":"ENG","title":"Disk is full"}'
```

`team` is the key in the issue numbers, such as `ENG` in `ENG-12`.

To use another address than `https://api.linear.app/graphql`, for example an emulator, set
`LINEAR_API_URL`. Suco sends your key to that address.
