type Rules = ReadonlyArray<readonly [RegExp, string]>;

/** What gives somebody access. A line can be long, so no pattern looks far from every place. */
const SECRETS: Rules = [
  [/\beyJ[\w-]{8,}[\w.-]*/gu, "<token>"],
  [/\bsb(?:_secret|_publishable|p)_[\w-]+/gu, "<key>"],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/giu, "$1 <token>"],
  // All values in an address, because a link for sign-in has its token there.
  [/([?&#][\w.[\]%-]+=)[^\s&#"'<>\\]+/gu, "$1<hidden>"],
  [/(\/\/[^\s:/@]*:)\S{1,500}@/gu, "$1<hidden>@"],
  // A header without quotes goes on to the end of its line.
  [
    /((?:cookie|authorization)\s*[:=]\s*)(?![\\"'\s[]|(?:null|undefined)\s*(?:[,})\]\\"]|$))[^\r\n]+/gimu,
    "$1<hidden>",
  ],
  // A text in quotes, or a list of them, ends at the same quote with as many `\`, also in JSON that is a text in JSON.
  [
    /((?:password|passwd|pwd|secret|token|otp|phone|cookie|authorization|(?:api|role|private)_?key)\w{0,40}[\\"']*(?:\s*(?:=|%3D)\s*|\s*:\s*(?=[\\"'[]|\S{0,100}\d)|\s+(?=E?')))(?:(?:E?(\\*)(["'])[^]*?(?:(?<!\\)(?:\2\\\2\\)*\2\3|$))+|\[\s*(\\*)(["'])[^]*?(?:(?<!\\)\4\5\s*\]|$)|\[[^\]]*\]?|[^\s,;}]+)/giu,
    "$1<hidden>",
  ],
  [/(?<![\w-])(?:pkce_)?[\da-f]{32,}/gu, "<hidden>"],
  // The name of a column or a constraint can look like a key too, and is the reason of an error.
  [
    /(?<![\w-]|(?:column|constraint|relation) ")(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{30,}/gu,
    "<key>",
  ],
];
/** What says who somebody is, or where. */
const PERSONAL: Rules = [
  [/(?<![\w.+-])[\w.+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/giu, "<email>"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/gu, "<ip>"],
  [/(?<![\w:])(?:[\da-f]{0,4}:){3,7}[\da-f]{0,4}(?![\w:])/giu, "<ip>"],
  [/\+\d{8,15}\b/gu, "<phone>"],
];
/** The values in a statement, and in what Postgres says about a row. */
const VALUES: Rules = [
  [/(\$\w*\$)[^]*?(?:\1|$)/gu, "$1<value>$1"],
  [/(invalid input [^"]{0,200})"[^]*"/gu, '$1"<value>"'],
  [/(\)=|row contains )\([^]*?(?:\)(?=[\s.]|$)|$)/gu, "$1(<value>)"],
  // Not the one in a word such as `can't`.
  [/(?<![a-z]{2})(?:E'(?:[^'\\]|\\[^]|'')*'?|(?:'[^']*'?)+)/giu, "'<value>'"],
];
const apply = (rules: Rules) => (text: string) =>
  rules.reduce((all, [what, by]) => all.replaceAll(what, by), text);

export const hideSecrets = apply(SECRETS);
export const hide = apply([...SECRETS, ...PERSONAL]);
export const hideValues = apply(VALUES);
