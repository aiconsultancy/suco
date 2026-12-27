const BLOCK =
  /^(?:address|article|aside|blockquote|d[dlt]|details|div|fieldset|fig(?:caption|ure)|footer|form|h[1-6]|header|hr|li|main|nav|[ou]l|p|pre|section|summary|t(?:able|body|[dhr]|foot|head))$/u;
/** An open element, and what ends it if its own end is not in the HTML. */
const ENDS =
  /^(?:li li|d[dt] d[dt]|t[dh] t(?:[dhr]|body|foot)|tr t(?:r|body|foot))$/u;
const NO_TEXT =
  /^(?:annotation-xml|audio|button|canvas|object|script|select|style|svg|template|textarea|video)$/u;
const MENU = /^(?:nav|navigation|search)$/u;
const AROUND = /^(?:aside|banner|complementary|contentinfo|footer|header)$/u;
const HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/iu;
const LANGUAGE =
  /(?:^|\s)(?:lang(?:uage)?-|brush:\s*|(?:mw-)?highlight-(?:source-|text-|lang-)?)(?!none|default)([\w+#]+)/u;
const ASKS_FOR_SCRIPTS =
  /\b(?:enable|needs?|requires?|turn on)\b.{0,40}\bjavascript|\bjavascript\b.{0,40}\b(?:disabled|enabled?|required)\b/isu;
/** Real pages have at most 40 elements in each other. More would take too long. */
const DEEPEST = 200;
/** For `left`: 80 for each element, and 1 for each cell and each character that Markdown adds. */
const MOST = 20_000_000;

/** Between two texts: nothing, a space, a new line or an empty line. The larger one wins. */
const SPACES = ["", " ", "\n", "\n\n"];
type Piece = readonly [text: string, before?: number, after?: number];
type Attributes = Readonly<Record<string, string>>;
interface Page {
  readonly address: string;
  readonly base: string;
  left: number;
}

/** Markdown has the same names for characters as HTML. */
export const decode = (text: string) =>
  text.replaceAll(/&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/giu, (name) =>
    Bun.markdown.render(name),
  );

/** What would start HTML, code or a link in Markdown. The next text can go on with the end of this one. */
const SIGNS = /`|\](?=\()|<(?=[a-z/!?]|$)/giu;
const SIGNS_IN_LABEL = /[`[\]]|<(?=[a-z/!?]|$)/giu;
export const inText = (text: string, isLabel: boolean) =>
  text
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/(?<!\\)\\+(?=[`<[\]]| ?$)/gu, "$&$&")
    .replaceAll(isLabel ? SIGNS_IN_LABEL : SIGNS, String.raw`\$&`);

/** Where a link goes, or nothing if that is on this page or not for a reader. */
const targetOf = ({ src = "", href = src }: Attributes, page: Page) => {
  const url = URL.parse(href, page.base)?.href ?? "";
  const isHere =
    /^(?:#|$)/u.test(href) ||
    (url.includes("#") && url.split("#")[0] === page.address.split("#")[0]);
  return isHere || !/^(?:https?|mailto|tel):/u.test(url)
    ? ""
    : // Two parentheses that belong together do not end a link.
      url.replaceAll(/\([^()\s<>\\`]*\)|[()\s<>\\`]/gu, (found) =>
        found.length > 1 ? found : `%${found.charCodeAt(0).toString(16)}`,
      );
};

const isHidden = (tag: string, attributes: Attributes) =>
  // A reader sees these after a click.
  !/^(?:region|tabpanel)$/u.test(attributes["role"] ?? "") &&
  ((attributes["hidden"] ?? "until-found") !== "until-found" ||
    (tag === "dialog" && attributes["open"] === undefined) ||
    // The picture of a formula has it too, and the formula is its text.
    (attributes["aria-hidden"] === "true" && tag !== "img") ||
    // The "[edit]" after each title of a wiki.
    attributes["class"] === "mw-editsection" ||
    HIDDEN.test(attributes["style"] ?? ""));

const isLeftOut = (tag: string, attributes: Attributes, to: Open) =>
  to.isLeftOut ||
  isHidden(tag, attributes) ||
  (NO_TEXT.test(tag) &&
    attributes["shadowrootmode"] === undefined &&
    // It can be the title of a part that opens after a click.
    !(tag === "button" && /^(?:h[1-6]|summary)$/u.test(to.tag)) &&
    attributes["role"] !== "tab");

const isAround = (tag: string, role: string, to: Open) =>
  role !== "main" &&
  (to.isAround ||
    MENU.test(role) ||
    (to.place === "" && AROUND.test(role)) ||
    // Such as the other languages of an article.
    (to.place === "header" && /^[ou]l$/u.test(tag)));

/** An element that has not ended, with the Markdown of what came in it so far. */
class Open {
  tag = "";
  attributes: Attributes = {};
  text = "";
  before = 0;
  after = 0;
  /** Of a list. For a table, its rows, and for a row, its columns. */
  items = 0;
  language = "";
  place = "";
  /** Of the link around the text, or of the link itself. */
  target = "";
  isCode = false;
  isInMain = false;
  isAround = false;
  isLeftOut = false;
  table: Open | undefined;
  readonly rows: Array<Array<string>> = [];
}

const openIn = (to: Open, tag: string, attributes: Attributes, page: Page) => {
  const { role = tag, class: names = "" } = attributes;
  const isCode = to.isCode && role !== "main";
  return Object.assign(new Open(), {
    tag: role === "main" ? role : tag,
    attributes,
    language:
      LANGUAGE.exec(
        `${names} lang-${attributes["data-lang"] ?? attributes["data-language"] ?? ""}`,
      )?.[1] ?? to.language,
    place: /^(?:article|header|main)$/u.test(role) ? role : to.place,
    target: /^(?:a|iframe)$/u.test(tag)
      ? targetOf(attributes, page)
      : to.target,
    // The text of a title and of a formula is no Markdown.
    isCode: isCode || /^(?:annotation|code|kbd|pre|samp|title)$/u.test(tag),
    isInMain: to.isInMain || to.tag === "main",
    isAround: isAround(tag, role, to),
    isLeftOut: isLeftOut(tag, attributes, to),
    table: to.tag === "table" ? to : to.table,
  });
};

const block = (text: string): Piece => [text, 3];
const inline = (of: Open, text: string): Piece => [text, of.before, of.after];
const inMarks = (mark: string) => (done: Open) =>
  inline(done, done.text.replace(/^.+$/u, `${mark}$&${mark}`));

const heading = ({ tag, text }: Open): Piece =>
  block(
    text && `${"#".repeat(Number(tag[1]))} ${text.replaceAll(/\s+/gu, " ")}`,
  );

/** More ticks than the code has in a row. */
const ticksFor = (text: string, least: number) => {
  const longest = text.match(/`+/gu)?.toSorted().at(-1) ?? "";
  return "`".repeat(Math.max(longest.length + 1, least));
};

const fence = ({ text, language }: Open): Piece => {
  const mark = ticksFor(text, 3);
  const lines = text.replace(/^\s*\n/u, "").trimEnd();
  return block(lines && `${mark}${language}\n${lines}\n${mark}`);
};

const code = ({ text }: Open): Piece => {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  const mark = ticksFor(line, 1);
  const space = /^`|`$/u.test(line) ? " " : "";
  return [line && `${mark}${space}${line}${space}${mark}`];
};

const item = ({ text }: Open, to: Open): Piece => {
  to.items += 1;
  const place = to.items + Number(to.attributes["start"] ?? 1) - 1;
  const start = to.tag === "ol" ? `${String(place)}. ` : "- ";
  const next = `\n${" ".repeat(start.length)}`;
  return [text && `${start}${text.replaceAll(/\n(?!\n)/gu, next)}`, 2];
};

const link = (done: Open, to: Open): Piece => {
  const { href, title = "", "aria-label": name = title } = done.attributes;
  if (done.target === "") {
    // The sign after a title that links to the title itself says nothing.
    const sign = /^(?:[#¶§^↑↩🔗\s\\]|\p{Cf}|\uFE0F)*$/u;
    const isSign = href !== undefined && sign.test(done.text);
    return inline(done, isSign ? "" : done.text);
  }
  const text = done.text || inText(name.trim(), true);
  // Links in a row can have their space only from the style of the page.
  const before = Math.max(done.before, to.text.endsWith(")") ? 1 : 0);
  // A link cannot have blocks in it. Only its first line gets the address, if it is no code or table.
  const linked = /^(?:.*```|\|)/u.test(text)
    ? `<${done.target}>\n\n${text}`
    : text.replace(
        /^(#+ |- |\d+\. |> )?(.+)/u,
        (_, start: string | undefined, line: string) =>
          `${start ?? ""}[${line}](${done.target})`,
      );
  return [linked, before, done.after];
};

const image = ({ attributes }: Open, _: Open, page: Page): Piece => {
  const { src = "", alt = "" } = attributes;
  const text = inText(alt.trim(), true);
  return [text && `![${text}](${targetOf({ src }, page)})`];
};

/** In a list of tasks. */
const checkbox = ({ attributes: { type, disabled, checked } }: Open): Piece =>
  type === "checkbox" && disabled !== undefined
    ? [checked === undefined ? "[ ]" : "[x]", 0, 1]
    : [""];

/** A cell can take more than one column or row. The places after its first one stay empty. */
const cell = (done: Open, row: Open, page: Page): Piece => {
  const { text, attributes, table } = done;
  if (table === undefined) {
    return block(text);
  }
  const { rows } = table;
  const place = table.items - 1;
  while (rows[place]?.[row.items] !== undefined) {
    row.items += 1;
  }
  const span = (name: string) =>
    /^\d{1,2}$/u.test(attributes[name] ?? "") ? Number(attributes[name]) : 1;
  const [high, wide] = [span("rowspan"), span("colspan")];
  page.left -= high * wide;
  for (let down = high - 1; down >= 0; down -= 1) {
    for (let right = wide - 1; right >= 0; right -= 1) {
      (rows[place + down] ??= [])[row.items + right] =
        down + right === 0 ? text : "";
    }
  }
  return [""];
};

const table = ({ text, rows, attributes: { role = "" } }: Open): Piece => {
  const [head = [], ...others] = rows.filter((row) => row.some(Boolean));
  const texts = rows.flat().filter(Boolean);
  const isLayout =
    /^(?:none|presentation)$/u.test(role) ||
    [head, ...others].every((row) => row.length < 2) ||
    texts.some((one) => /^ *(?:\||```)/mu.test(one));
  const full = others.map((row) =>
    row.slice(0, row.findLastIndex(Boolean) + 1),
  );
  const lines = [head, head.map(() => "---"), ...full].map((row) => {
    const cells = row.map((one) => one.replaceAll("|", "\\|"));
    return `| ${cells.join(" | ").replaceAll(/\n+/gu, "<br>")} |`;
  });
  const all = [text, ...(isLayout ? texts : [lines.join("\n")])];
  return block(all.filter(Boolean).join("\n\n"));
};

type Render = (done: Open, to: Open, page: Page) => Piece;
const RENDER: ReadonlyArray<readonly [RegExp, Render]> = [
  [/^(?:a|iframe)$/u, link],
  [/^br$/u, (_, { after }) => ["", after < 2 ? 2 : 3]],
  [/^(?:b|strong)$/u, inMarks("**")],
  [/^(?:em|i)$/u, inMarks("*")],
  [/^(?:del|s)$/u, inMarks("~~")],
  [/^(?:code|kbd|samp)$/u, code],
  [/^pre$/u, fence],
  [/^h[1-6]$/u, heading],
  [/^li$/u, item],
  [/^[ou]l$/u, ({ text }, to) => [text, to.tag === "li" ? 2 : 3]],
  [/^t[dh]$/u, cell],
  [/^table$/u, table],
  [
    /^blockquote$/u,
    ({ text }) =>
      block(text.replaceAll(/^(?=[^])/gmu, ">").replaceAll(/^>(?=.)/gmu, "> ")),
  ],
  [/^img$/u, image],
  [/^input$/u, checkbox],
  // Without it, ten to the power of six is 106.
  [
    /^sup$/u,
    (done) => inline(done, done.text.replace(/^(?=[\d+−-]\S*$)/u, "^")),
  ],
  [
    /^annotation$/u,
    (done, to) => {
      // Before it, there is the same formula for the eye.
      to.text = to.tag === "semantics" ? "" : to.text;
      return [`$${code(done)[0]}$`];
    },
  ],
  [BLOCK, ({ text }) => block(text)],
  [/./u, (done) => inline(done, done.text)],
];

const render = (done: Open, to: Open, page: Page, depth: number): Piece => {
  const kind = depth < DEEPEST || done.isCode ? done.tag : "-";
  const [, made] = RENDER.find(([tags]) => tags.test(kind)) ?? [];
  const piece = made?.(done, to, page) ?? [done.text];
  page.left -= Math.max(piece[0].length - done.text.length, 0);
  return piece;
};

/** Adds a text, and at most one empty line before it. */
const add = (to: Open, [text, before = 0, after = before]: Piece) => {
  // Two codes in a row would be one.
  const isSplit = text.startsWith("`") && to.text.endsWith("`");
  const space = Math.max(to.after, before, isSplit ? 1 : 0);
  if (text === "") {
    to.after = Math.max(space, after);
    return;
  }
  if (to.text === "") {
    to.before = space;
  } else {
    to.text += SPACES[space] ?? "";
  }
  to.text += text;
  to.after = after;
};

/** The addresses in these elements. What is in a comment or a script is no element. */
export const hrefsOf = (html: string, selector: string) => {
  const found: Array<string> = [];
  new HTMLRewriter()
    .on(selector, {
      element(one) {
        found.push(decode(one.getAttribute("href") ?? ""));
      },
    })
    .transform(html);
  return found;
};
/** What the addresses in a page start from. */
export const baseOf = (html: string, address: string) =>
  URL.parse(hrefsOf(html, "base[href]")[0] ?? "", address)?.href ?? address;

/** The main content of a page as Markdown, or all of it. Suco runs no scripts, so `noscript` is in it. */
export const toMarkdown = (html: string, address: string, all = false) => {
  const page = { address, base: baseOf(html, address), left: MOST };
  const mains: Array<string> = [];
  const root = new Open();
  const opened = [root];
  const last = () => opened.at(-1) ?? root;
  let title = "";

  const close = () => {
    const done = opened.pop() ?? root;
    const to = last();
    const { tag, text } = done;
    if (done.isLeftOut || (done.isAround && !all) || page.left < 0) {
      return;
    }
    if (tag === "main" && !done.isInMain) {
      mains.push(text);
    }
    if (tag === "title") {
      title ||= text.replaceAll(/\s+/gu, " ").trim();
    } else if (to.isCode) {
      const isLine = tag === "br" || (BLOCK.test(tag) && !text.endsWith("\n"));
      to.text += isLine ? `${text}\n` : text;
      to.language = done.language;
    } else {
      add(to, render(done, to, page, opened.length));
    }
  };

  new HTMLRewriter()
    .on("*", {
      element(element) {
        page.left -= 80;
        if (page.left < 0) {
          return;
        }
        const { tagName: tag, canHaveContent } = element;
        const attributes = Object.fromEntries(
          [...element.attributes].map(([name, value]) => [name, decode(value)]),
        );
        while (
          ENDS.test(`${last().tag} ${tag}`) ||
          (last().tag === "p" && BLOCK.test(tag))
        ) {
          close();
        }
        const open = openIn(last(), tag, attributes, page);
        const place = opened.length;
        opened.push(open);
        if (tag === "tr" && open.table) {
          open.table.items += 1;
        }
        if (!canHaveContent) {
          close();
          return;
        }
        element.onEndTag(() => {
          while (opened[place] === open) {
            close();
          }
        });
      },
    })
    .onDocument({
      text({ text: raw }) {
        const to = last();
        if (to.isCode) {
          to.text += decode(raw);
        } else if (!to.isLeftOut) {
          const line = inText(decode(raw), to.target !== "");
          const after = line.endsWith(" ") ? 1 : 0;
          add(to, [line.trim(), line.startsWith(" ") ? 1 : 0, after]);
        }
      },
    })
    .transform(html.replaceAll(/<\/?noscript\b[^<>]*>/giu, ""));
  while (opened.length > 1) {
    close();
  }

  const text = all ? root.text : mains.join("\n\n") || root.text;
  const letters = text.replaceAll(/\P{L}/gu, "").length;
  const isEmpty =
    letters < 100 || (letters < 1500 && ASKS_FOR_SCRIPTS.test(text));
  const hasScripts = /<script\b(?![^<>]*json)/iu.test(html);
  const isTooMuch = page.left < 0;
  return { title, text, tryBrowser: isEmpty && hasScripts, isTooMuch };
};
