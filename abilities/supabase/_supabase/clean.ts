import { flow } from "effect";
import * as Hide from "suco/hide";

type Rules = ReadonlyArray<readonly [RegExp, string]>;
/** The values in a statement, and in what Postgres says about a row. */
const VALUES: Rules = [
  [/(\$\w*\$)[^]*?(?:\1|$)/gu, "$1<value>$1"],
  [/(invalid input [^"]{0,200})"[^]*"/gu, '$1"<value>"'],
  [/(\)=|row contains )\([^]*?(?:\)(?=[\s.]|$)|$)/gu, "$1(<value>)"],
  // Not the one in a word such as `can't`.
  [/(?<![a-z]{2})(?:E'(?:[^'\\]|\\[^]|'')*'?|(?:'[^']*'?)+)/giu, "'<value>'"],
];
export const hideValues = (text: string) =>
  VALUES.reduce((all, [what, by]) => all.replaceAll(what, by), text);

/** The token in a link for sign-in looks like the ID of a commit, but such an ID is seldom in these logs. */
const hideHex = (text: string) =>
  text.replaceAll(/(?<![\w-])(?:pkce_)?[\da-f]{32,}/gu, "<hidden>");
export const hideSecrets = flow(Hide.hideSecrets, hideHex);
export const hide = flow(Hide.hidePrivate, hideHex);
