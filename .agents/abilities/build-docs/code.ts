import { escape } from "../_docs/html.ts";

const DOUBLE = String.raw`"(?:[^"\\\n]|\\.)*"`;
const SHELL = new RegExp(
  String.raw`(?<remark>(?<=^|\s)#[^\n]*)|(?<text>'[^']*'|${DOUBLE})|(?<word>(?<=^\s*)(?:suco|bun|npm|mise|make|git|gh|claude|codex|opencode|docker|export|systemctl)(?=\s|$))`,
  "gmu",
);
const SCRIPT = new RegExp(
  String.raw`(?<remark>//[^\n]*|/\*[\s\S]*?\*/)|(?<text>${DOUBLE}|'(?:[^'\\\n]|\\.)*'|${"`"}[^${"`"}]*${"`"})|(?<word>\b(?:import|export|from|const|let|class|extends|return|yield|await|async|function|new|type|for|of|if|else|try|catch|throw|continue)\b)`,
  "gmu",
);
const DATA = new RegExp(
  String.raw`(?<remark>(?<=^|\s)#[^\n]*)|(?<word>${DOUBLE}(?=\s*:)|(?<=^\s*(?:- )?)[$\w-]+(?=\s*[:=]))|(?<text>${DOUBLE})`,
  "gmu",
);

const LANGUAGES: Readonly<Record<string, RegExp>> = {
  sh: SHELL,
  ts: SCRIPT,
  js: SCRIPT,
  json: DATA,
  yaml: DATA,
  ini: DATA,
};

/** The code as HTML, with a class for each remark, text and word of the language. */
export const highlight = (code: string, language = "") => {
  const pattern = LANGUAGES[language];
  if (pattern === undefined) {
    return escape(code);
  }
  let end = 0;
  const parts = [...code.matchAll(pattern)].map(
    ({ 0: found, index, groups = {} }) => {
      const kind = Object.keys(groups).find(
        (name) => groups[name] !== undefined,
      );
      const before = escape(code.slice(end, index));
      end = index + found.length;
      return `${before}<span class="${kind ?? ""}">${escape(found)}</span>`;
    },
  );
  return parts.join("") + escape(code.slice(end));
};
