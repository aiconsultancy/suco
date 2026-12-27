/** What gives access, or says who somebody is. A line can be long, so no pattern looks far from every place. */
const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\beyJ[\w-]{8,}[\w.-]*/gu, "<token>"],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/giu, "$1 <token>"],
  // All values in an address, because a shared access signature is there.
  [/([?&#][\w.[\]%-]+=)[^\s&#"'<>\\]+/gu, "$1<hidden>"],
  [/(\/\/[^\s:/@]*:)\S{1,500}@/gu, "$1<hidden>@"],
  // A header without quotes goes on to the end of its line.
  [/((?:cookie|authorization)\s*[:=]\s*)[^\s"'\\[][^\r\n]*/giu, "$1<hidden>"],
  // A text in quotes, or a list of them, ends at the same quote with as many `\`, also in JSON that is a text in JSON.
  [
    /((?:password|passwd|pwd|secret|token|otp|cookie|authorization|signature|(?:api|access|account|shared|role|private)[_-]?key)\w{0,40}[\\"']*(?:\s*(?:=|%3D)\s*|\s*:\s*(?=[\\"'[]|\S{0,100}\d)|\s+(?=E?')))(?:(?:E?(\\*)(["'])[^]*?(?:(?<!\\)(?:\2\\\2\\)*\2\3|$))+|\[\s*(\\*)(["'])[^]*?(?:(?<!\\)\4\5\s*\]|$)|\[[^\]]*\]?|[^\s,;}]+)/giu,
    "$1<hidden>",
  ],
  [/(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{40,}/gu, "<key>"],
  [/(?<![\w-])[\da-f]{40,}/giu, "<hidden>"],
  [/(?<![\w.+-])[\w.+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/giu, "<email>"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/gu, "<ip>"],
  [/(?<![\w:])(?:[\da-f]{0,4}:){3,7}[\da-f]{0,4}(?![\w:])/giu, "<ip>"],
];

export const hide = (text: string) =>
  RULES.reduce((all, [what, by]) => all.replaceAll(what, by), text);
