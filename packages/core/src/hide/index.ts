import { flow } from "effect";

const { raw } = String;
/** Make a function that puts `by` in the place of all that `what` finds. */
const put = (by: string, what: RegExp) => (text: string) =>
  text.replaceAll(what, by);

// A text can be long, and a stranger can write it. So no pattern reads the same part of it again and again.

/** Take the colours of a terminal, and the links in one, out of a text. They can be in the middle of a secret. */
export const withoutColours = put(
  "",
  new RegExp(
    raw`\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B\r\n]*(?:\u0007|\u001B\\)|[ -/]*[0-~])`,
    "gu",
  ),
);

/** Lines of such a key. A log can have the time or the name of a container before each of them. */
const BEFORE = raw`(?:[^\n]{0,200}[ \t])?`;
const WHOLE = raw`${BEFORE}[A-Za-z\d+/]{60,76}={0,2}\r?\n`;
const PART = raw`[A-Za-z\d+/=]{1,76}\r?\n`;
const pemKeys = flow(
  put(
    "<key>",
    /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----[^]*?(?:-----END [^-]*-----|$)/gu,
  ),
  // The end of one, if its start is not in the text. It starts at a line that has no whole line of a key before
  // it, so this reads each line one time. The first line of the text can be a part of one.
  put(
    "<key>",
    new RegExp(
      raw`^(?<!${WHOLE})(?:(?<![^])${PART}|${WHOLE})(?:${WHOLE})*(?:${BEFORE}${PART}){0,2}${BEFORE}-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----`,
      "gmu",
    ),
  ),
);
const webTokens = put("<token>", /\beyJ[\w-]{8,}[\w.-]*/gu);

/** But not a word of a sentence, such as "basic authentication failed" or "Bearer undefined". */
const signIns = put(
  "$1 <token>",
  /\b([Bb]earer|BEARER|[Bb]asic|BASIC)[ \t]+(?![A-Z]?[a-z]+(?!\.?[\w~+/=-]))[\w.~+/=-]{8,}/gu,
);

/** All but a small number, such as that of a page, because a link for sign-in has its token there. */
const valuesInAddresses = put(
  "$1<hidden>",
  /([?&#][\w.[\]%-]+=)(?!\d{1,3}(?![^\s&#"'<>\\]))[^\s&#"'<>\\]+/gu,
);
/** A number and a `/` or a `?` are a port and a path, and after a quote there is no address. */
const passwordsInAddresses = put(
  "$1<hidden>@",
  /(\/\/[^\s:/@]*:)(?!\d{1,5}[/,?#])[^\s"<>\\]{1,500}@/gu,
);

/** Spaces, but no new line: after an empty `DB_PASSWORD=`, the next line is no password. */
const GAP = raw`[^\S\r\n]*`;
const END = raw`(?=[\s,})\]\\"]|$)`;
/**
 * If nobody gave a value, or if it only says that there is one, this is often the reason of an error. A
 * value in an address is hidden before, and what comes after its `&` or the last quote can stay.
 */
const NOTHING = raw`(?!(?<=[?&#][\w.[\]%-]{1,60}=)<hidden>[&"]|(?:null|undefined|none|<?nil>?|true|false|''|\\{0,63}"\\{0,63}"(?!"))${END})`;
/** Such a header without quotes goes on to the end of its line. */
const headers = put(
  "$1<hidden>",
  new RegExp(
    raw`((?:cookie|authorization)${GAP}[:=]${GAP})${NOTHING}[^\\"'\s[][^\r\n]*`,
    "gimu",
  ),
);

/** For the names of what an image needs, and for what a parser did not expect. */
const NOT_AFTER = "(?<!image[ _]?pull[ _]?|unexpected )";
/** How many there are, as in `max_tokens: 4096`, or a status, as in "invalid token: 401". */
const NO_COUNT = raw`(?!(?:s[\\"']*[\t :=]{1,9}\d+|[\\"']*${GAP}:${GAP}\d{1,3})${END})`;
const ACCESS = [
  "pass(?:word|wd|phrase)|authorization|signature",
  // `PWD=/app` is the folder of a process.
  raw`[;_]\s?pwd|pwd(?![^\w]{0,5}\/[\w./-]{0,200}${END})`,
  `${NOT_AFTER}(?:secret|token|cookie)${NO_COUNT}`,
  // A code for one time, and not a `footprint` or a `rootProject`.
  "otp(?=code|[^a-z])",
  "(?:api|access|account|shared|role|private|encryption|signing|master)[_-]?key",
].join("|");
/** Such a name is about a secret, and does not have it: its name, its file, its type or when it ends. */
const NOT_ABOUT = raw`(?!s?[_-]?(?:(?:name|file|path|type|count|ur[il]|endpoint|(?:key)?ref)s?(?!\w)|expir|i[sz]))`;
/** What is between a name and its value. */
const IS = [
  // In an address that is a value in another address, a `=` is `%3D`.
  raw`${GAP}(?::?=+>?(?![=>])|%3D)${GAP}`,
  // After a `:` there can also be a sentence, as in "invalid token: it is too old".
  raw`${GAP}:${GAP}(?=[\\"'[{]|\S{0,100}\d)`,
  // As in SQL.
  raw`\s+(?=E?')`,
  // After a flag, as in `--password hunter2`, there can be a sentence too.
  raw`(?<=(?<![\w-])--[\w-]{1,60}) {1,3}(?=[\\"']|\S{0,100}\d)`,
].join("|");
/**
 * A text in quotes. It ends at the same quote with as many `\`, also in JSON that is a text in JSON. If
 * somebody cut it before, all that comes after it is hidden.
 */
const quotedAs = (id: string) => {
  const slashes = raw`\k<slashes${id}>`;
  const end = raw`(?<!\\)(?:${slashes}\\${slashes}\\)*${slashes}\k<quote${id}>`;
  return raw`E?(?<slashes${id}>\\{0,63})(?<quote${id}>["'])[^]*?(?:${end}|(?![^]))`;
};
const VALUE = [
  // As in TOML and in Python, with other quotes in it.
  ...[`"""`, "'''"].map(
    (three) => raw`${three}(?:[^\\]|\\[^])*?(?:${three}|\\?(?![^]))`,
  ),
  // Two quotes in a text of SQL are one quote.
  `(?:${quotedAs("Alone")})+`,
  // A list, or an object.
  raw`[[{](?:${quotedAs("InList")}|[^\]}"'\\]+|\\)*[\]}]?`,
  raw`[^\s,;}]+`,
].join("|");
/** Hide the value after each of these names, also if the name is a part of a longer one, such as `DB_PASSWORD`. */
const valuesOf = (names: string) =>
  put(
    "$1<hidden>",
    new RegExp(
      raw`((?:${names})${NOT_ABOUT}\w{0,40}[\\"']*(?:${IS}))${NOTHING}(?:${VALUE})`,
      "gimu",
    ),
  );

/**
 * How the keys of some services start. `longKeys` finds those of most others, such as OpenAI, Google and npm.
 * These can be shorter, or have no digit or no capital letter.
 */
const STARTS = [
  "sb_secret_|sb_publishable_|sbp_", // Supabase
  "gh[oprsu]_|github_pat_",
  "gl(?:agent|cbt|dt|ft|oas|pat|ptt|rt|rtr|soat)-", // GitLab
  "xox[a-z]-|xapp-", // Slack
  "[rs]k_live_|sk_test_|whsec_", // Stripe
  "do[opr]_v1_", // DigitalOcean
  "hf_|shp(?:at|ca|pa|ss)_", // Hugging Face, Shopify
].join("|");
const knownKeys = put("<key>", new RegExp(raw`\b(?:${STARTS})[\w-]+`, "gu"));

/**
 * A text with digits, and with small and capital letters. The ID of a commit, a container, an image, a
 * trace or a Pod does not have all three, so it stays. After these words, Postgres gives a name. A hash, such as
 * that of a package or the fingerprint of an SSH key, gives no access.
 */
const LONG =
  /(\b(?:sha|SHA)\d{3}[:-][\w+/=]+)|(?<![\w-]|(?:column|constraint|relation) ")(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{30,}/gu;
/** Also a number or a time between two `-`, and what AWS puts at the end of the names that it makes. */
const WORDS =
  /[A-Z]?[a-z]{3,}|(?<![A-Za-z\d])\d+(?:T\d+|Z)?(?![A-Za-z\d])|-[A-Za-z\d]{12,13}$|[_-]/gu;
/** A long name, such as that of a class, is mostly words. Of 1000 keys, this is so for one at most. */
const longKeys = (text: string) =>
  text.replaceAll(LONG, (found, hash?: string) =>
    hash || found.replaceAll(WORDS, "").length * 4 < found.length
      ? found
      : "<key>",
  );

/**
 * Hide what gives access, such as a password, a token, a key or a cookie, and keep the reason of an error.
 * It finds only what looks like this, or what has a name that says so. A secret can still be in the text.
 */
export const hideSecrets: (text: string) => string = flow(
  flow(withoutColours, pemKeys),
  // First, because a password can have a part that looks like a token.
  passwordsInAddresses,
  webTokens,
  signIns,
  valuesInAddresses,
  headers,
  valuesOf(ACCESS),
  knownKeys,
  longKeys,
);

const emails = put(
  "<email>",
  // Not the version of a package, such as `effect@4.2.2`.
  /(?<![\w.+-])[\w.+-]+(?:@|%40)(?!\d+\.\d+\.\d+(?!\.?\d))[\w-]+(?:\.[\w-]+)+/giu,
);
/** Hide the same, and also email addresses, IP addresses and phone numbers. */
export const hidePrivate: (text: string) => string = flow(
  hideSecrets,
  valuesOf("phone"),
  emails,
  // Not the address of this computer, such as `127.0.0.1` or `0.0.0.0`.
  put("<ip>", /\b(?!(?:127|0)\.)\d{1,3}(?:\.\d{1,3}){3}\b/gu),
  put("<ip>", /(?<![\w:])(?:[\da-f]{0,4}:){3,7}[\da-f]{0,4}(?![\w:])/giu),
  put("<phone>", /\+\d{8,15}\b/gu),
);

/** Before what the answer has. A key can start there, and without its start, the rest does not look like a key. */
const SPARE = { lines: 100, characters: 8000 };
const linesOf = (text: string) => text.split(/(?<=\n)/u);

/** What both texts have at their end. */
const sameEnd = (one: string, other: string) => {
  const most = Math.min(one.length, other.length);
  let size = 0;
  while (size < most && one.at(-1 - size) === other.at(-1 - size)) {
    size += 1;
  }
  return one.slice(one.length - size);
};

/**
 * Show the end of a log, with not more than these lines and characters, and without secrets. `ask` says how
 * much of its end to get from a program or a file. That is more than what `read` gives, and `read` needs it
 * to hide a key that starts earlier, and to know if there is more.
 */
export const endOfLog = ({
  lines = Infinity,
  characters = Infinity,
}: {
  readonly lines?: number;
  readonly characters?: number;
}) => {
  const most = {
    lines: lines + SPARE.lines,
    characters: characters + SPARE.characters,
  };
  return {
    // In UTF-8, what JavaScript counts as one character has at most 3 bytes.
    ask: { lines: most.lines + 1, bytes: 3 * (most.characters + 1) },
    read: (text: string) => {
      const all = linesOf(text);
      const isLong = all.length > most.lines || text.length > most.characters;
      // The rest of a key that is longer goes on to the first space or the end of the line.
      const spare = isLong
        ? all
            .slice(0, SPARE.lines)
            .join("")
            .slice(0, Math.max(SPARE.characters, text.search(/\s/u)))
        : "";
      // Alone, what comes after it can start with the rest of a key. In all of the text, this rest is hidden, so
      // both are the same only after the key.
      const rest = hideSecrets(text.slice(spare.length));
      const log = linesOf(sameEnd(hideSecrets(text), rest))
        .slice(-lines)
        .join("")
        .slice(-characters)
        .toWellFormed();
      return { log, truncated: isLong || log.length < rest.length };
    },
  };
};
