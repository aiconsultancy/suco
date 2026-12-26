# GitHub Pages

Suco does not have this ability built in. Add it first:

```sh
suco add github-pages
```

`publish-github-pages` puts a folder of static files on [GitHub Pages](https://docs.github.com/pages),
such as a website or built documentation. It waits until GitHub has built the site, and returns its
address:

```sh
suco run publish-github-pages --input '{"folder":"dist"}'
```

```json
{
  "url": "https://laranja.github.io/shop/",
  "commit": "3f1c0e7d5b2a4968c1d0e9f8a7b6c5d4e3f2a1b0",
  "changed": true
}
```

**Everybody can then read these files**, also if the repository is private. So the effect of this
ability is `destroys`, and your agent can ask you first.

## What it needs

- `git`, and [`gh`](https://cli.github.com) with a sign-in. For the first publication, you must be an
  administrator of the repository.
- A clone of the repository as the current folder, with GitHub as the remote `origin`.
- An `index.html` in the folder.

## What it does

1. It refuses a folder that has a `.git`, a `.env` file or a symbolic link, and a repository whose site comes from
   another place than the branch `gh-pages`.
2. It commits the files to the branch `gh-pages`, and pushes that branch. It works in a temporary
   repository, so your files and your branches stay as they are.
3. It turns on GitHub Pages, if the repository has no site yet.
4. It waits up to ten minutes until the new version is live.

Files that are no longer in the folder go away. The domain of the site, which GitHub keeps in the file
`CNAME`, stays. If nothing changed, it makes no commit, and `changed` is `false`.

Each version of the site is one commit on `gh-pages`. To go back to an earlier version, revert the
commit on that branch.

## In a workflow of GitHub Actions

The token of the workflow needs the permissions `contents: write` and `pages: write`. That token cannot
turn on GitHub Pages, so publish once from your computer first.

`git` has no name and no email address there, and no sign-in. This step needs both:

```yaml
- env:
    GH_TOKEN: ${{ github.token }}
  run: |
    git config --global user.name "github-actions[bot]"
    git config --global user.email "41898282+github-actions[bot]@users.noreply.github.com"
    gh auth setup-git
    suco add github-pages
    suco run publish-github-pages --input '{"folder":"dist"}'
```
