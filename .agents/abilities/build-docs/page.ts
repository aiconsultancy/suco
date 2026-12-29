import { escape } from "../_docs/html.ts";
import { CONTENTS, headingsOf, type Page, targetOf } from "../_docs/pages.ts";
import { highlight } from "./code.ts";

const REPOSITORY = "https://github.com/aiconsultancy/suco/blob/main/";
const THEME = "docs/theme/";

/** The address of a page of the website. All pages are in one folder. */
export const addressOf = (file: string) => {
  if (file === "README.md") {
    return "install.html";
  }
  if (file === CONTENTS) {
    return "index.html";
  }
  const [name = ""] = file
    .replace(/(?:\/README)?\.md$/u, "")
    .split("/")
    .slice(-1);
  return `${name.toLowerCase()}.html`;
};

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};
export const unescape = (html: string) =>
  html.replaceAll(
    /&(?:amp|lt|gt|quot|#39);/gu,
    (entity) => ENTITIES[entity] ?? "",
  );

/** The text of a page. A tag in a line is no space, but the end of a paragraph is one. */
const textOf = (html: string) =>
  unescape(
    html
      .replaceAll(/<\/?(?:a|code|em|span|strong)\b[^>]*>/gu, "")
      .replaceAll(/<[^>]+>/gu, " "),
  )
    .replaceAll(/\s+/gu, " ")
    .trim();

/** The HTML of a Markdown file. A link to another page leads to its address on the website. */
export const contentOf = (
  file: string,
  markdown: string,
  pages: ReadonlySet<string>,
) => {
  const linkOf = (link: string) => {
    if (/^(?:#|[a-z]+:)/u.test(link)) {
      return link;
    }
    const target = targetOf(file, link);
    const [, id] = link.split("#");
    const address = pages.has(target) ? addressOf(target) : REPOSITORY + target;
    return id === undefined ? address : `${address}#${id}`;
  };
  const imageOf = (src: string) => {
    if (/^(?:#|[a-z]+:)/u.test(src)) {
      return src;
    }
    const target = targetOf(file, src);
    return target.startsWith(THEME) ? target.slice(THEME.length) : src;
  };
  const html = Bun.markdown
    .html(markdown, { autolinks: { url: true }, tagFilter: true })
    .replaceAll(
      /<pre><code(?: class="language-(\w+)")?>(.*?)<\/code><\/pre>/gsu,
      (_, language: string | undefined, code: string) =>
        `<div class="code"><pre><code>${highlight(unescape(code), language)}</code></pre></div>`,
    );
  const ids = headingsOf(markdown).map(({ id }) => id);
  return new HTMLRewriter()
    .on("h1, h2, h3, h4, h5, h6", {
      element: (heading) => {
        heading.setAttribute("id", ids.shift() ?? "");
      },
    })
    .on("a[href]", {
      element: (link) => {
        link.setAttribute("href", linkOf(link.getAttribute("href") ?? ""));
      },
    })
    .on("img[src]", {
      element: (image) => {
        image.setAttribute("src", imageOf(image.getAttribute("src") ?? ""));
      },
    })
    .transform(html);
};

/** A table that is too wide scrolls by itself, each image opens full size, and each part has a link to it. */
export const withHelp = (html: string) => {
  let inLink = 0;
  return new HTMLRewriter()
    .on("a", {
      element: (link) => {
        inLink += 1;
        link.onEndTag(() => {
          inLink -= 1;
        });
      },
    })
    .on("img[src]", {
      element: (image) => {
        if (inLink > 0) {
          return;
        }
        const src = image.getAttribute("src") ?? "";
        if (!/^diagrams\/[\w-]+\.svg$/u.test(src)) {
          return;
        }
        image.before(`<a class="diagram" href="${escape(src)}">`, {
          html: true,
        });
        image.after("</a>", { html: true });
      },
    })
    .on("table", {
      element: (table) => {
        table.before('<div class="table">', { html: true });
        table.after("</div>", { html: true });
      },
    })
    .on("h2[id], h3[id]", {
      element: (heading) => {
        // The name of an ability opens its part.
        if (heading.hasAttribute("data-ability")) {
          return;
        }
        const id = heading.getAttribute("id") ?? "";
        heading.append(
          `<a class="anchor" href="#${escape(id)}" aria-label="Link to this part">#</a>`,
          { html: true },
        );
      },
    })
    .transform(html);
};

export interface Part {
  readonly page: string;
  readonly title: string;
  /** Without these two, it is the start of the page. */
  readonly id: string;
  readonly heading: string;
  readonly level: number;
  readonly text: string;
}

/** The parts of a page, for its list and for the search. */
export const partsOf = (page: Page, html: string): ReadonlyArray<Part> =>
  html.split(/(?=<h[123] id=)/u).flatMap((part) => {
    const [all = "", level = "1", id = "", heading = ""] =
      /^<h([123]) id="([^"]*)"[^>]*>(.*?)<\/h\1>/su.exec(part) ?? [];
    const isStart = level === "1";
    const text = textOf(part.slice(all.length));
    return isStart && all === ""
      ? []
      : [
          {
            page: addressOf(page.file),
            title: page.title,
            id: isStart ? "" : id,
            // The effect of an ability is not a part of its name.
            heading: isStart ? "" : textOf(heading.replace(/<span .*$/su, "")),
            level: Number(level),
            text,
          },
        ];
  });

/** The list of the parts of a page. */
export const listOfParts = (parts: ReadonlyArray<Part>) => {
  const rows = parts
    .filter(({ id }) => id !== "")
    .map(
      ({ id, heading, level }) =>
        `<li><a${level === 3 ? ' class="deep"' : ""} href="#${escape(id)}">${escape(heading)}</a></li>`,
    );
  return rows.length === 0
    ? ""
    : `<h2>On this page</h2><ul>${rows.join("")}</ul>`;
};

/** The list of all pages, in the sections of the contents. */
export const listOfPages = (pages: ReadonlyArray<Page>, current: Page) =>
  [...new Set(pages.map(({ section }) => section))]
    .map((section) => {
      const rows = pages
        .filter((page) => page.section === section)
        .map(
          (page) =>
            `<li><a href="${addressOf(page.file)}"${page === current ? ' aria-current="page"' : ""}>${escape(page.title)}</a></li>`,
        );
      return `<h2>${escape(section)}</h2><ul>${rows.join("")}</ul>`;
    })
    .join("\n");

/** Links to the page before this one, and to the one after it. */
export const beside = (pages: ReadonlyArray<Page>, current: Page) => {
  const at = pages.indexOf(current);
  const link = (page: Page | undefined, rel: string, word: string) =>
    page === undefined
      ? ""
      : `<a rel="${rel}" href="${addressOf(page.file)}"><span>${word}</span>${escape(page.title)}</a>`;
  return (
    link(pages[at - 1], "prev", "Previous") +
    link(pages[at + 1], "next", "Next")
  );
};
