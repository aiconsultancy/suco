/** A piece of code in a Markdown file. */
export interface Code {
  /** As in the file, or `inline` for code in a line of text. */
  readonly language: string;
  readonly index: number;
  readonly text: string;
}

const CODE =
  /^(?<indent> *)```(?<language>\w*)[^\n]*\n(?<block>.*?)^ *```$|`(?<inline>[^`\n]+)`/gmsu;

export const codeIn = (markdown: string): ReadonlyArray<Code> =>
  [...markdown.matchAll(CODE)].map(({ index, 0: all, groups = {} }) => {
    const { language = "", block, inline = "" } = groups;
    const text = block ?? inline;
    return {
      language: block === undefined ? "inline" : language,
      index: index + all.indexOf(text),
      text,
    };
  });

/** The same text, with spaces in place of the code. */
export const withoutCode = (markdown: string) =>
  markdown.replaceAll(CODE, (code) => code.replaceAll(/\S/gu, " "));

/** A command of Suco, such as `suco run ping-host --trace a`. */
export interface Command {
  readonly index: number;
  /** Such as `run`. */
  readonly name: string;
  /** What comes after it, without the flags. */
  readonly args: ReadonlyArray<string>;
  /** The JSON of `--input`. */
  readonly input: string | undefined;
}

const QUOTED = String.raw`'[^']*'|"(?:[^"\\]|\\.)*"`;
const REMARK = new RegExp(`${QUOTED}|(?<=^|\\s)#.*$`, "gmu");
/**
 * It ends where another command begins. A line can go on after a backslash. A text in quotes that is
 * no part of a command is one match too, so that nothing in it is a command.
 */
const COMMAND = new RegExp(
  `${QUOTED}|(?<=^|[\\s;&|(])suco(?=\\s)(?<rest>(?:[ \\t]+|\\\\\\n|${QUOTED}|[^\\s'"\`;&|<>()\\\\]+|<[a-z][^>\\n]*>)*)`,
  "gmu",
);
const WORD = new RegExp(`(?:${QUOTED}|[^\\s'"\\\\])+`, "gu");
const WITH_VALUE = ["--input", "--trace", "--session", "--log-level"];

const withoutQuotes = (word: string) => word.replace(/^(['"])(.*)\1$/su, "$2");

export const commandsIn = (shell: string): ReadonlyArray<Command> => {
  const text = shell.replaceAll(REMARK, (part) =>
    part.startsWith("#") ? " ".repeat(part.length) : part,
  );
  return [...text.matchAll(COMMAND)].flatMap(({ index, 0: all, groups }) => {
    const [name, ...words] = (groups?.["rest"] ?? "").match(WORD) ?? [];
    if (name === undefined || name.startsWith("-")) {
      return [];
    }
    const valueAt = words.indexOf("--input") + 1;
    const value = valueAt === 0 ? undefined : words[valueAt];
    const { lines } =
      /^[ \t]*<<'(?<end>\w+)'\n(?<lines>.*?)\n[ \t]*\k<end>$/msu.exec(
        text.slice(index + all.length),
      )?.groups ?? {};
    return [
      {
        index,
        name,
        args: words.filter(
          (word, i) =>
            !word.startsWith("-") && !WITH_VALUE.includes(words[i - 1] ?? ""),
        ),
        input: value === "-" ? lines : value && withoutQuotes(value),
      },
    ];
  });
};
