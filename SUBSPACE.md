# Move to the optional Subspace collection

The [collection](https://github.com/aiconsultancy/subspace/tree/d986570fb2f1ca1e1a5df93e11bdec15b5b449ff/abilities)
provides the original eleven issue, project and decision abilities and five
delivery workflows. The built-in names have been retired on main.
Use [v0.1.0](https://github.com/aiconsultancy/suco/releases/tag/v0.1.0) if you
still need both sets of names. Suco does not install code on your behalf.

## Install and check

Review the code before installing. It runs with your permissions on the next
start. These commands pin a reviewed revision with all sixteen abilities.

```sh
suco add aiconsultancy/subspace#d986570fb2f1ca1e1a5df93e11bdec15b5b449ff
suco show aiconsultancy/read-subspace-issue
suco run aiconsultancy/find-subspace-projects --input '{}'
```

Append an ability name to the first command for a selective install. For
example, `ensure-subspace-issue` brings its find and create dependencies.
Update the whole collection together when its private helper changes.

## Sign in

- Local CLI and plugins use the installed Subspace sign-in helper in
  `~/.subspace/bin` with Node.js 22 or later. Pair or sign in with the
  Subspace plugin first. Set `SUBSPACE_HOME` in the process for a custom path.
- For automation, supply `SUBSPACE_TOKEN` through the secret store **and**
  set `SUBSPACE_API_URL` to an explicit HTTPS origin or a loopback origin.
  The external collection has no default destination for tokens.
- For MCP, configure variables in the server's environment. If the host
  filters them, use a separately configured `suco mcp` server with explicit
  forwarding or the standard local helper. Keep credentials out of project files.

## Switch callers

| Caller                                               | Built-in              | Installed                                          |
| ---------------------------------------------------- | --------------------- | -------------------------------------------------- |
| CLI and prompts                                      | `read-subspace-issue` | `aiconsultancy/read-subspace-issue`                |
| MCP tool before host prefix                          | `read-subspace-issue` | `aiconsultancy_read-subspace-issue`                |
| Top-level user ability importing `ReadSubspaceIssue` | `suco/subspace`       | `../aiconsultancy/read-subspace-issue/contract.ts` |

Apply the same prefixes to the other ten names. Update tool permissions
individually and restart the MCP server. Check a read before enabling writes.
Supply the acting model and version in `agent` for text written on a person's
account. Search closed and archived work before creating issues. Concurrent
`ensure` calls can still create duplicates.

Run history stays under the original name. To compare runs, call
`suco run inspect-runs --input '{"ability":"read-subspace-issue"}'` and
then repeat with `aiconsultancy/read-subspace-issue`. Keep the same
`SUCO_DATA` directory. Do not replay a write to migrate its history.

## Use the delivery workflows

Start with a read and check the returned information before acting.

```sh
suco run aiconsultancy/prepare-issue-work --input '{"issue":"NAV-12"}'
suco run aiconsultancy/prepare-fleet-briefing --input '{"fleet":"example"}'
```

Use `check-review-clearance` for independent review receipts and
`check-delivery-readiness` for the PR, issue, checks and evidence together.
Supply verified receipts and the full commit that passed local checks.
Missing evidence blocks readiness. Neither command approves or merges a PR.

Treat `collect-delivery-evidence` as a write. Use the current Subspace
evidence helper and an API with guarded saves. Inspect the preview and obtain
explicit approval before publishing. See the [collection guide](https://github.com/aiconsultancy/subspace/blob/d986570fb2f1ca1e1a5df93e11bdec15b5b449ff/abilities/README.md)
for inputs, limitations and recovery. Keep native Subspace tools for
attachments, interactive cards and operations the collection does not cover.

## Enrolled fleets

Use the [signed fleet pilot](https://github.com/aiconsultancy/subspace/blob/d986570fb2f1ca1e1a5df93e11bdec15b5b449ff/subspace-installer/suco/README.md)
for enrolled OpenCode officers. It has a separate pinned bundle with five
reads and uses the officer signing proxy. Never install a personal account or
token on the fleet. Native tools remain available for other work.

## Package, Alchemy and Worker consumers

A CLI install does not provide the `suco/subspace` package export or the
Worker layer. If you import the provider, its live implementations or
`Subspace.layerWithToken`, pin the last version you tested before upgrading.
This revision supports the package export and the token-only Worker layer.

```sh
bun add github:aiconsultancy/suco#v0.1.0
```

Keep that pin until you have migrated the application. The local collection
uses Node.js for sign-in and is unsuitable for a Worker bundle.

## Roll back

Return to the transition revision before switching callers back to the original
names. Restart their hosts. To uninstall, remove only the installed ability folders under
`~/.agents/abilities/aiconsultancy/` after checking for local edits. Keep
`_subspace` while any installed ability imports it. Leave run history intact.
