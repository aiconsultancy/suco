# Release Suco

This page is for maintainers. [release-please](https://github.com/googleapis/release-please) keeps a pull
request open with the next version and the changelog. It makes both from the titles of the commits on `main`, so
do not change them by hand.

## Release the next version

1. On the pull request, select **Approve workflows to run**. GitHub asks for this because a program made the pull
   request, and asks again after each merge to `main`.
2. When the checks pass, merge the pull request. The workflow `Release` then does this:
   - It makes the tag and the release on GitHub.
   - It tests the npm package, and sends it to npm.
   - It adds a binary for each system to the release.
3. On npmjs.com, open **Staged Packages**. Look at the package, and approve it with your second factor. Nobody can
   install it from npm before that.

**npm shows the email address of the publisher to everybody.** Check yours with `npm profile get email` first.

## Set up npm, one time

The package `@aiconsultancy/suco` needs a trusted publisher. This needs npm 11.15 or later, and your second factor:

```sh
npm trust list @aiconsultancy/suco
npm trust github @aiconsultancy/suco --file release.yml --repo aiconsultancy/suco --env npm --allow-stage-publish
```

Only `main` can use the GitHub environment `npm`.

## Make the same files on your computer

Suco builds itself with its own abilities. Read them, and then run them. This publishes nothing:

```sh
suco trust build-package build-binary
suco run build-package     # the npm package, in dist/npm
suco run build-binary      # the binary for this computer
```
