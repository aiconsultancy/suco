#!/bin/sh
# Check a Conventional Commit title. Reads a commit message file, or stdin.
# The commit-msg hook and the "PR title" workflow both use it.
set -eu

title=$(head -n 1 "${1:-/dev/stdin}")

# A branch takes in main with a merge commit, and Git writes that title. A PR
# title comes on stdin and becomes the commit on main, so it gets no exception.
case "$#$title" in
  "1Merge "*) exit 0 ;;
esac

types='build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test'
if printf '%s\n' "$title" | grep -Eq "^($types)(\([A-Za-z0-9._/-]+\))?!?: ([^ ].*)?[^. ]$"; then
  exit 0
fi

echo "Not a Conventional Commit title: $title" >&2
echo "  Use: type(scope)!: summary   (scope and ! are optional, no final period)" >&2
echo "  Types: $types" >&2
exit 1
