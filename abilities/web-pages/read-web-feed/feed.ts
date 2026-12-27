import { DateTime, Effect, Option, Predicate, Schema } from "effect";
import { failed } from "../_web-pages/fetch.ts";
import {
  baseOf,
  decode,
  hrefsOf,
  inText,
  toMarkdown,
} from "../_web-pages/html.ts";
import { LONGEST } from "./contract.ts";

const { fromJsonString, optionalKey, String, Struct } = Schema;
const text = optionalKey(String);
const JsonFeed = Struct({
  title: String,
  items: Schema.Array(
    Struct({
      title: text,
      url: text,
      external_url: text,
      date_published: text,
      date_modified: text,
      summary: text,
      content_text: text,
      content_html: text,
    }),
  ),
}).pipe(fromJsonString);

/** An address that Suco or a browser can open as a page. */
const pageAt = (href: string, base: string) => {
  const url = URL.parse(href, base)?.href ?? "";
  return href.trim() && /^https?:/u.test(url) ? url : null;
};

const FEEDS = ["rss+xml", "atom+xml", "feed+json"]
  .map(
    (type) => `link[rel~="alternate" i][type^="application/${type}" i][href]`,
  )
  .join(", ");
/** The feeds that a page names, in its order. */
export const feedsOf = (html: string, address: string) => {
  const base = baseOf(html, address);
  return hrefsOf(html, FEEDS).flatMap((href) => pageAt(href, base) ?? []);
};

/** The parts of an entry, as the feed has them. Nothing is an empty text. */
interface Parts {
  readonly title: string;
  readonly link: string;
  readonly date: string;
  readonly body: string;
  readonly isHtml: boolean;
  /** What the addresses in `body` start from, if it is not the address of the feed. */
  readonly base?: string;
}
/** It takes some time, so do it only for those that somebody gets. */
export const entryOf = (
  parts: Required<Parts> & { published: string | null },
) => {
  const { text, isTooMuch } = parts.isHtml
    ? toMarkdown(parts.body, parts.base)
    : { text: inText(parts.body.trim(), false), isTooMuch: false };
  return {
    title: decode(parts.title).replaceAll(/\s+/gu, " ").trim(),
    url: pageAt(parts.link, parts.base),
    published: parts.published,
    summary: text.slice(0, LONGEST),
    truncated: isTooMuch || text.length > LONGEST,
  };
};

/** How Suco names the parts of a namespace. Each feed can choose another prefix for it. */
const PREFIXES: Readonly<Record<string, string>> = {
  "http://www.w3.org/2005/Atom": "",
  "http://purl.org/rss/1.0/": "",
  "http://purl.org/rss/1.0/modules/content/": "content:",
  "http://purl.org/dc/elements/1.1/": "dc:",
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#": "rdf:",
};
const isNode = (child: object | string): child is Bun.XML.Node =>
  typeof child === "object" && "name" in child;

/** The same with these names. A feed names its namespaces in the root, or in the element itself. */
const inUsualNames = (node: Bun.XML.Node, root = node): Bun.XML.Node => {
  const [name = "", prefix = ""] = node.name.split(":").toReversed();
  const key = prefix ? `xmlns:${prefix}` : "xmlns";
  const space = node.attributes[key] ?? root.attributes[key] ?? "";
  return {
    ...node,
    name: `${PREFIXES[space] ?? (prefix && `${prefix}:`)}${name}`,
    children: node.children.map((child) =>
      isNode(child) ? inUsualNames(child, root) : child,
    ),
  };
};

const nodesIn = (node: Bun.XML.Node, ...names: ReadonlyArray<string>) =>
  names.flatMap((name) =>
    node.children.filter(isNode).filter((child) => child.name === name),
  );
const textOf = (node: Bun.XML.Node): string =>
  node.children
    .filter((child) => typeof child === "string" || isNode(child))
    .map((child) => (typeof child === "string" ? child : textOf(child)))
    .join("")
    .trim();
const textIn = (node: Bun.XML.Node, ...names: ReadonlyArray<string>) =>
  nodesIn(node, ...names)
    .map(textOf)
    .find(Boolean) ?? "";

/** As HTML, which has no prefixes, and no end in a start such as `<i/>`. */
const htmlOf = (node: Bun.XML.Node) =>
  Bun.XML.stringify(node)
    .replaceAll(/(<\/?)[^<>\s/:!?]+:/gu, "$1")
    .replaceAll(/<([^<>\s/!?]+)([^<>]*)\/>/gu, "<$1$2></$1>");
const baseIn = (node: Bun.XML.Node | undefined, base: string) =>
  URL.parse(node?.attributes["xml:base"] ?? "", base)?.href ?? base;

/** RSS and Atom have other names for the same parts. */
const partsOf = (entry: Bun.XML.Node, outer: string): Parts => {
  const link = nodesIn(entry, "link").find(
    ({ attributes: { rel = "alternate" } }) => rel === "alternate",
  );
  const bodies = ["description", "summary", "content:encoded", "content"];
  const body = nodesIn(entry, ...bodies).find(textOf);
  const type = entry.name === "item" ? "html" : body?.attributes["type"];
  const base = baseIn(entry, outer);
  const href = link ? textOf(link) || (link.attributes["href"] ?? "") : "";
  return {
    title: textIn(entry, "title"),
    link: href && (URL.parse(href, baseIn(link, base))?.href ?? ""),
    date: textIn(entry, "pubDate", "published", "dc:date", "updated"),
    body: body ? (type === "xhtml" ? htmlOf : textOf)(body) : "",
    isHtml: type?.endsWith("html") === true,
    base: baseIn(body, base),
  };
};

const readXml = (xml: string, address: string) => {
  const root = inUsualNames(Bun.XML.parse(xml.trim(), { compact: false }));
  if (!/^(?:feed|rdf:RDF|rss)$/u.test(root.name)) {
    return undefined;
  }
  const base = baseIn(root, address);
  const entriesIn = (place: Bun.XML.Node, outer: string) =>
    nodesIn(place, "item", "entry").map((entry) => partsOf(entry, outer));
  const [channel] = nodesIn(root, "channel");
  return {
    title: textIn(channel ?? root, "title"),
    // In Atom, there is no channel, and in RSS 1.0, the entries are beside it.
    entries: [
      ...entriesIn(root, base),
      ...(channel ? entriesIn(channel, baseIn(channel, base)) : []),
    ],
  };
};

const readJson = ({ title, items }: typeof JsonFeed.Type) => ({
  title,
  entries: items.map((item): Parts => ({
    title: item.title ?? "",
    link: item.url ?? item.external_url ?? "",
    date: item.date_published ?? item.date_modified ?? "",
    body: item.summary ?? item.content_text ?? item.content_html ?? "",
    isHtml: (item.summary ?? item.content_text) === undefined,
  })),
});

/** JSON, or XML with the first element of a feed. */
export const isFeed = (all: string) =>
  /^\s*\{|^[^<]*<(?:[\w.-]+:)?(?:feed|RDF|rss)[\s>]/u.test(
    all.slice(0, 10_000).replaceAll(/<!--[^]*?-->|<[!?][^>]*>/gu, ""),
  );

/** Read RSS, Atom or JSON Feed. */
export const readFeed = (all: string, address: string) => {
  const unread = (why: string) =>
    failed(address, `Suco cannot read the feed: ${why}`);
  const feed = all.trimStart().startsWith("{")
    ? Schema.decodeEffect(JsonFeed)(all).pipe(
        Effect.mapBoth({
          onFailure: ({ message }) => unread(message),
          onSuccess: readJson,
        }),
      )
    : Effect.try({
        try: () => readXml(all, address),
        catch: (error) => unread(globalThis.String(error)),
      }).pipe(
        Effect.filterOrFail(Predicate.isNotUndefined, () =>
          unread("this XML is no RSS and no Atom that it knows"),
        ),
      );
  return Effect.map(feed, ({ title, entries }) => ({
    title: decode(title),
    entries: entries.map((parts) => ({
      base: address,
      ...parts,
      published: DateTime.make(parts.date).pipe(
        Option.map(DateTime.formatIso),
        Option.getOrNull,
      ),
    })),
  }));
};
