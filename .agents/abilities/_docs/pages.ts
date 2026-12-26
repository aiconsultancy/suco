/** The contents of the documentation. The order of the pages is the order in this file. */
export const CONTENTS = "docs/README.md";

export interface Page {
  /** The Markdown file, from the top of the repository. */
  readonly file: string;
  readonly title: string;
  readonly about: string;
  /** The heading above it in the contents. */
  readonly section: string;
}

/** The path that a link in `file` leads to, from the top of the repository. */
export const targetOf = (file: string, link: string) =>
  decodeURIComponent(
    new URL(link.replace(/[?#].*$/u, ""), `file:///${file}`).pathname,
  ).slice(1);

/** Each page that the contents list, as `- [title](file): what it is about`. */
export const pagesOf = (contents: string): ReadonlyArray<Page> =>
  contents.split(/^## /mu).flatMap((part) => {
    const [section = "", ...lines] = part.split("\n");
    return [
      ...lines.join("\n").matchAll(/^- \[(.+?)\]\((.+?)\): (.+)$/gmu),
    ].map(([, title = "", link = "", about = ""]) => ({
      file: targetOf(CONTENTS, link),
      title,
      about,
      section,
    }));
  });

export interface Heading {
  readonly level: number;
  readonly id: string;
  readonly text: string;
}

/** The headings of a page, with the ID that GitHub gives them. */
export const headingsOf = (markdown: string): ReadonlyArray<Heading> => {
  const headings: Array<Heading> = [];
  Bun.markdown.render(
    markdown,
    {
      heading: (text, { level, id = "" }) => {
        headings.push({ level, id, text });
        return null;
      },
    },
    { headings: { ids: true } },
  );
  return headings;
};
