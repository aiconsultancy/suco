import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Fiber, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { ReadWebFeed } from "../abilities/web-pages/read-web-feed/contract.ts";
import { ReadWebFeedImplementation } from "../abilities/web-pages/read-web-feed/run.ts";
import { ReadWebPage } from "../abilities/web-pages/read-web-page/contract.ts";
import { ReadWebPageImplementation } from "../abilities/web-pages/read-web-page/run.ts";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const HTML = { "content-type": "text/html; charset=utf-8" };

const world: {
  answers: Record<string, () => Response>;
  asked: Array<{ path: string; headers: Headers }>;
} = { answers: {}, asked: [] };
beforeEach(() => {
  world.answers = {};
  world.asked = [];
});
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    world.asked.push({ path, headers: request.headers });
    return world.answers[path]?.() ?? new Response("", { status: 404 });
  },
});
const SITE = `http://127.0.0.1:${String(server.port)}`;

let home = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-web-pages-"));
  addFor(home, "web-pages");
});
afterAll(async () => {
  rmSync(home, { recursive: true, force: true });
  await server.stop(true);
});

const run = async (ability: string, input: object) => {
  const child = Bun.spawn(
    [process.execPath, MAIN, "run", ability, "--input", JSON.stringify(input)],
    {
      cwd: home,
      env: { PATH: process.env["PATH"], HOME: home, SUCO_DATA: "memory" },
      stderr: "pipe",
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return Schema.decodeSync(Schema.fromJsonString(Schema.Json))(
    (await child.exited) === 0 ? stdout : stderr,
  );
};
const READ = "read-web-page";
const PAGE = `${SITE}/docs/page`;
const FEED = "read-web-feed";
/** What Suco gives for a page with this HTML. */
const read = (html: string, input: object = {}) => {
  world.answers["/docs/page"] = () => new Response(html, { headers: HTML });
  return run(READ, { url: PAGE, ...input });
};
const textOf = async (html: string, input: object = {}) => {
  const page = await read(html, input);
  return Schema.decodeUnknownSync(Schema.Struct({ text: Schema.String }))(page)
    .text;
};
const failure = (...parts: ReadonlyArray<string>) => ({
  error: {
    _tag: "RequestFailed",
    reason: expect.stringMatching(new RegExp(parts.join(".*"), "su")),
  },
});

test("a page of documentation has its title, its language of code and no signs", async () => {
  // In this form, the documentation of Bun comes.
  const page =
    await read(`<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/>
<title>HTMLRewriter | Bun Docs</title><style>p{}</style><script src="/a.js"></script></head><body>
<header><a href="/">Bun</a></header>
<main id="main"><nav aria-label="Documentation sections"><a href="/docs">Runtime</a></nav>
<article><header><h1>HTMLRewriter</h1><p>Use Bun&#x27;s HTMLRewriter</p></header>
<p>It works with <code>Response</code>, and is <a href="../lol-html?a=1&amp;b=2" target="_blank">lol-html</a>.</p><hr/>
<h2 id="usage" class="anchored">Usage<a href="#usage" aria-label="Permalink" class="anchor">#</a></h2>
<div class="DocFence" data-lang="ts"><div><button type="button">Copy</button><pre class="shiki"><code><span class="line"><span>// It&#39;s here</span></span>
<span class="line"></span>
<span class="line">  <span>const</span> a = &lt;b&gt;;</span>
</code></pre></div></div>
<h2>See also<a class="headerlink" href="/docs/page#see" title="Link to this heading">¶</a></h2>
<p><a href="/edit">Edit this page</a><a href="/page.md">View as Markdown</a> or see <a href="#usage">Usage</a> for <a href="">€</a>5</p>
</article></main><footer>© Bun</footer></body></html>`);
  expect(page).toEqual({
    url: PAGE,
    title: "HTMLRewriter | Bun Docs",
    text: `# HTMLRewriter

Use Bun's HTMLRewriter

It works with \`Response\`, and is [lol-html](${SITE}/lol-html?a=1&b=2).

## Usage

\`\`\`ts
// It's here

  const a = <b>;
\`\`\`

## See also

[Edit this page](${SITE}/edit) [View as Markdown](${SITE}/page.md) or see Usage for €5`,
    length: expect.any(Number),
    next: null,
    tryBrowser: false,
  });
});

test("a list keeps the lists, the paragraphs and the code in it", async () => {
  // Some of these do not end, as on many real pages.
  expect(
    await textOf(`<ul><li>First<ol start="9"><li>Nine<li><p>Ten</p>
<div class="highlight-python3 notranslate"><div class="highlight"><pre><span></span><span class="k">def</span> a():

    pass
</pre></div></div></ol><li hidden>Not here<li><input type="checkbox" disabled checked> Done
<li><input type="checkbox" disabled=""> Open</ul>
<p hidden>Not here<p>One<p>Two<br>lines<br><br>Three<blockquote><p>Said<p>Again</blockquote>
<dl><dt>compact<dd>A list<dt>start</dl><pre><code class="hljs language-sh"><div>a</div><div>b</div></code></pre><pre class="brush: html none">\`\`\`</pre>`),
  ).toBe(`- First
  9. Nine
  10. Ten

      \`\`\`python3
      def a():

          pass
      \`\`\`
- [x] Done
- [ ] Open

One

Two
lines

Three

> Said
>
> Again

compact

A list

start

\`\`\`sh
a
b
\`\`\`

\`\`\`\`html
\`\`\`
\`\`\`\``);
});

test("a table keeps each value in its column", async () => {
  expect(
    await textOf(`<table><caption>Prices</caption><thead><tr><th rowspan="2">Plan<th colspan="2">Price
<tr><th>Month<th>Year<tbody><tr><td>A | B<td>1<br>2<td><code>x|y</code><tr><td colspan="3">All</tbody></table>`),
  ).toBe(`Prices

| Plan | Price |  |
| --- | --- | --- |
|  | Month | Year |
| A \\| B | 1<br>2 | \`x\\|y\` |
| All |`);
  // A table that only puts parts beside each other, and one with code in it.
  expect(
    await textOf(`<table role="presentation"><tr><td>Left<td>Right</table>
<table><tr><th>Bad<th>Good<tr><td><pre>a
b</pre><td><pre>c</pre></table><table><tr><td><table><tr><td>In<td>it</table></table>`),
  ).toBe(
    "Left\n\nRight\n\nBad\n\nGood\n\n```\na\nb\n```\n\n```\nc\n```\n\n| In | it |\n| --- | --- |",
  );
});

test("links, pictures and signs in a text keep what they say", async () => {
  expect(
    await textOf(`<!-- <base href="/v1/"> --><base href="/v2/"><p>caf&eacute; &frac12;&nbsp;m, 10<sup>6</sup><b> bold </b>and <em></em>none
<a href="mailto:a@example.com">Write</a> <a href="javascript:go()">Go</a> <a href="z?$&amp;=1"><svg><title>No</title></svg></a>
<a href="z" aria-label="Icon"><svg></svg></a> <code>a \`b\`
c</code></p><a href="card"><h3>Card</h3><p>Its text</p></a>
<p><img src="a.png" alt="A cat"><img src="b.png"><img src="data:image/png;base64,AAAA" alt="Late">
<iframe src="https://example.com/v" title="A video"></iframe>
<span><math><semantics><mi>x</mi><annotation encoding="application/x-tex">x^2</annotation></semantics></math><span aria-hidden="true">x2</span></span> <math><mi>y</mi></math></p>`),
  )
    .toBe(`café ½ m, 10^6 **bold** and none [Write](mailto:a@example.com) Go [Icon](${SITE}/v2/z) \`\`a \`b\` c\`\`

### [Card](${SITE}/v2/card)

Its text

![A cat](${SITE}/v2/a.png)![Late]() [A video](https://example.com/v) $\`x^2\`$ y`);
});

test("what is around the main content is there only if somebody asks for it", async () => {
  const html = `<body><header>Top</header><nav>Menu</nav><div>Beside</div>
<main><header><nav>Path</nav><h1>Title</h1><ul><li>Deutsch</ul></header>One<aside>Careful</aside>
<h3><button aria-expanded="false">How much?</button></h3><div role="region" hidden>5 euro</div>
<ul role="tablist"><li role="tab">Linux</ul><div role="tabpanel" hidden>apt</div>
<button>Copy</button><div style="color:red; display: none">Gone</div><dialog>Cookies</dialog><span aria-hidden="true">Icon</span>
<h2>History</h2><span class="mw-editsection">[<a href="/e">edit</a>]</span></main>
<main hidden>Old</main><main>Two</main><footer>End</footer></body>`;
  const main =
    "# Title\n\nOne\n\nCareful\n\n### How much?\n\n5 euro\n\n- Linux\n\napt\n\n## History\n\nTwo";
  expect(await textOf(html)).toBe(main);
  expect(await textOf(html, { whole: true })).toBe(
    `Top\n\nMenu\n\nBeside\n\nPath\n\n# Title\n\n- Deutsch\n\n${main.slice(9)}\n\nEnd`,
  );
  // It does not matter what is around the main content, or that its end is not there.
  expect(
    await textOf(
      "<article><main>First</main></article><aside><nav><main>Second<article><main>In it</main></article></main></aside><main>Third",
    ),
  ).toBe("First\n\nSecond\n\nIn it\n\nThird");
  // With no main content, it is all but what is around it. One article is not all of a page.
  expect(
    await textOf(
      "<nav>Menu</nav><article><h2>News</h2></article><div>More news</div><aside>Ad</aside>",
    ),
  ).toBe("## News\n\nMore news");
});

test("a page that needs a browser says so", async () => {
  const app = `<div id="root"></div><script src="/app.js"></script>`;
  expect(await read(app)).toMatchObject({ text: "", tryBrowser: true });
  const asks = "You need to enable JavaScript to run this app. ";
  expect(
    await read(`<noscript><p>${asks.repeat(5)}</p></noscript>${app}`),
  ).toMatchObject({
    text: asks.repeat(5).trim(),
    tryBrowser: true,
  });
  for (const html of [
    // A small page without scripts, and a long one that only speaks of them.
    `<p>All is well</p><script type="application/ld+json">{}</script>`,
    `<p>${asks}${"Words of a long page. ".repeat(100)}</p>${app}`,
    `<p>${"Words of a short page. ".repeat(9)}</p>${app}`,
  ]) {
    expect(await read(html)).toMatchObject({ tryBrowser: false });
  }
});

test("a long text comes in parts, and a text that is no HTML as it is", async () => {
  // The limit is inside of the emoji.
  const text = `${"# Notes\n\n<b>".padEnd(29_999, "a")}😀${"b".repeat(9000)}`;
  world.answers["/notes"] = () =>
    new Response(text, { headers: { "content-type": "text/markdown" } });
  const url = `${SITE}/notes`;
  const rest = { url, title: "", length: text.length, tryBrowser: false };
  expect(await run(READ, { url })).toEqual({
    ...rest,
    text: text.slice(0, 29_999),
    next: 29_999,
  });
  expect(await run(READ, { url, from: 29_999 })).toEqual({
    ...rest,
    text: text.slice(29_999),
    next: null,
  });
  expect(world.asked[0]?.headers.get("accept")).toStartWith("text/markdown");
});

test("the text has the encoding that the page names", async () => {
  const cafe = [0x43, 0x61, 0x66, 0xe9, 0x20, 0x80];
  const answer = (type: string, start: string, bytes: ReadonlyArray<number>) =>
    new Response(new Uint8Array([...Buffer.from(start), ...bytes]), {
      headers: { "content-type": type },
    });
  for (const [type, start, bytes, text] of [
    ["text/html", "<meta charset='windows-1252'><p>", cafe, "Café €"],
    [
      "text/html",
      '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><p>',
      cafe,
      "Café €",
    ],
    ["text/html; charset=Shift_JIS", "<p>", [0x93, 0xfa], "日"],
    ["text/html; charset=wrong", "<p>é", [], "é"],
    [
      "application/xml",
      "<?xml version='1.0' encoding='windows-1252'?>",
      cafe,
      "<?xml version='1.0' encoding='windows-1252'?>Café €",
    ],
  ] as const) {
    world.answers["/text"] = () => answer(type, start, bytes);
    expect(await run(READ, { url: `${SITE}/text` })).toMatchObject({ text });
  }
});

test("it follows a redirect without cookies, and only to a public address", async () => {
  const to = (location: string) => () =>
    new Response("", {
      status: 302,
      headers: { location, "set-cookie": "a=secret" },
    });
  world.answers["/new/"] = () =>
    new Response("<a href=x>New</a>", { headers: HTML });
  world.answers["/old"] = to("./new/");
  const old = { url: `${SITE}/old` };
  expect(await run(READ, old)).toMatchObject({
    url: `${SITE}/new/`,
    text: `[New](${SITE}/new/x)`,
  });
  expect(world.asked.map(({ path }) => path)).toEqual(["/old", "/new/"]);
  expect(world.asked[1]?.headers.get("cookie")).toBeNull();
  for (const location of [
    "file:///etc/passwd",
    SITE.replace("//", "//user:pass-made-up@"),
  ]) {
    world.answers["/old"] = to(location);
    world.asked = [];
    const answer = await run(READ, old);
    expect(answer).toMatchObject(failure("A website sent it to "));
    expect(JSON.stringify(answer)).not.toContain("pass-made-up");
    expect(world.asked).toHaveLength(1);
  }
  world.answers["/old"] = to("/old");
  world.asked = [];
  expect(await run(READ, old)).toMatchObject(failure("302", "more than 10"));
  expect(world.asked).toHaveLength(11);

  const url = SITE.replace("//", "//user:pass-made-up@");
  world.asked = [];
  const refused = await run(READ, { url });
  expect(refused).toMatchObject({ _tag: "InvalidAbilityInput" });
  expect(JSON.stringify(refused)).not.toContain("pass-made-up");
  expect(world.asked).toEqual([]);
});

test("an answer that is no page is an error that says what came", async () => {
  const url = `${SITE}/page`;
  world.answers["/page"] = () =>
    new Response(
      "<title>Just a moment</title><p>Enable JavaScript and cookies",
      { status: 403, headers: HTML },
    );
  expect(await run(READ, { url })).toMatchObject({
    error: {
      _tag: "RequestFailed",
      host: SITE.slice(7),
      status: 403,
      reason: "HTTP 403: Just a moment\nEnable JavaScript and cookies",
    },
  });
  world.answers["/page"] = () =>
    new Response("%PDF", { headers: { "content-type": "application/pdf" } });
  expect(await run(READ, { url })).toMatchObject(failure("application/pdf"));
  // Small on its way, and large after it is unpacked.
  const packed = Bun.gzipSync(Buffer.alloc(6_000_000, "a"));
  world.answers["/page"] = () =>
    new Response(packed, {
      headers: { "content-type": "text/plain", "content-encoding": "gzip" },
    });
  expect(await run(READ, { url })).toMatchObject(failure("larger than 5 MB"));
});

test("a page that wants to keep Suco busy does not", async () => {
  const deep = `${"<ul><li><blockquote>".repeat(50_000)}End`;
  expect(await textOf(deep)).toEndWith("End");
  for (const html of [
    "<table><tr><td colspan=99 rowspan=99>a</table>".repeat(5000),
    `<table>${"<tr><td colspan=99 rowspan=99>a".repeat(5000)}</table>`,
    `${"<blockquote>".repeat(190)}<pre>${"a\n".repeat(200_000)}</pre>`,
    `<base href="/${"a".repeat(100_000)}/">${"<a href=x>y</a>".repeat(5000)}`,
    "<i>".repeat(300_000),
  ]) {
    expect(await read(html)).toMatchObject(failure("250000 elements, or"));
  }
  // To look for the end of each of these would take minutes.
  for (const html of [
    "<base ".repeat(300_000),
    "<noscript ".repeat(300_000),
    `${"<script ".repeat(300_000)}json`,
    `<h1><pre>a${" ".repeat(2_000_000)}b</pre></h1>`,
  ]) {
    expect(await read(html)).toHaveProperty("text");
  }
}, 20_000);

test("a text cannot become HTML, code or another link in the Markdown", async () => {
  const page =
    await read(`<title>&lt;ol&gt;</title><p>&lt;script&gt;go()&lt;/script&gt; a &lt; b, 1 &lt;2 [1] C:\\Users \\&lt;b> &lt;<i>!--</i>
&#96;<code>&lt;b&gt;</code><code>a\`\`b</code> [x](http://e.example)</p>
<p><a href="/a(b)?c=)\\">[1] &lt;b&gt; \\</a> <a href="mailto:a b" title="]("></a> <a name="here">Here</a> <img src="i(.png" alt="a]("></p>
<a href="/c"><pre data-lang="sh&#10;x">&lt;b&gt;</pre></a><sup><li><pre>&lt;b&gt;</pre></sup><p>
<math><semantics><mi>x</mi><annotation>x&lt;b></annotation></semantics></math>`);
  const text = `\\<script>go()\\</script> a < b, 1 <2 [1] C:\\Users \\\\\\<b> \\<*!--* \\\` \`<b>\` \`\`\`a\`\`b\`\`\` [x\\](http://e.example)

[\\[1\\] \\<b> \\\\](${SITE}/a(b)?c=%29%5c) [\\](](mailto:a%20b) Here ![a\\](](${SITE}/docs/i%28.png)

<${SITE}/c>

\`\`\`sh
<b>
\`\`\`

- \`\`\`
  <b>
  \`\`\`

$\`x<b>\`$`;
  expect(page).toMatchObject({ title: "<ol>", text });
  // Also in more elements than Suco looks at.
  expect(await textOf(`${"<span>".repeat(210)}<code>&lt;b&gt;</code>`)).toBe(
    "`<b>`",
  );
  // Bun makes HTML of it, as a website or an editor does.
  const html = Bun.markdown.html(text);
  expect(html).not.toMatch(/<(?:b|script)>|<!--/u);
  expect(html.match(/<(?:a|img) [^>]*/gu)).toHaveLength(4);
});

test("RSS, Atom and JSON give the newest entries first, with their texts", async () => {
  const url = `${SITE}/blog/feed`;
  const serve = (body: string) => {
    // Many servers name a wrong type.
    world.answers["/blog/feed"] = () => new Response(body, { headers: HTML });
  };
  serve(`<?xml version="1.0"?>
<!-- A comment --><rss version="2.0" xmlns:content="c" xmlns:media="m"><channel><title>News &amp;amp; more</title>
<atom:link rel="self" href="/blog/feed"/><image><title>Logo</title></image>
<item><media:title>No</media:title><title>Old: List&lt;String&gt;</title><link>https://example.com/old</link>
<pubDate>Mon, 01 Dec 2025 00:00:00 GMT</pubDate><description/><content:encoded><![CDATA[<p>${"a".repeat(1001)}</p>]]></content:encoded></item>
<item><title>Undated</title><pubDate>soon</pubDate></item>
<item><title><![CDATA[New &amp; good]]></title><link>/new</link><pubDate>Sun, 27 Dec 2026 10:00:00 +0100</pubDate>
<description>&lt;p&gt;Big &lt;a href="x"&gt;changes&lt;/a&gt;&lt;/p&gt;</description></item></channel></rss>`);
  const newest = {
    title: "New & good",
    url: `${SITE}/new`,
    published: "2026-12-27T09:00:00.000Z",
    summary: `Big [changes](${SITE}/blog/x)`,
    truncated: false,
  };
  const rest = { url, title: "News & more", otherFeeds: [] };
  expect(await run(FEED, { url })).toEqual({
    ...rest,
    entries: [
      newest,
      {
        title: "Old: List<String>",
        url: "https://example.com/old",
        published: "2025-12-01T00:00:00.000Z",
        summary: "a".repeat(1000),
        truncated: true,
      },
      {
        title: "Undated",
        url: null,
        published: null,
        summary: "",
        truncated: false,
      },
    ],
    more: false,
    undated: 0,
  });
  expect(await run(FEED, { url, limit: 1 })).toMatchObject({
    entries: [newest],
    more: true,
  });
  expect(await run(FEED, { url, since: "2026-12-27T09:00:00Z" })).toEqual({
    ...rest,
    entries: [newest],
    more: false,
    undated: 1,
  });

  serve(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Releases</title><entry><title>v2</title>
<link rel="self" href="/no"/><link href="/v2"/><updated>2026-12-20T12:30:00+02:00</updated>
<content type="html">&lt;b&gt;Fast&lt;/b&gt;</content></entry><entry><title>v1</title><summary>For List&lt;String&gt;</summary></entry></feed>`);
  expect(await run(FEED, { url })).toMatchObject({
    title: "Releases",
    entries: [
      {
        url: `${SITE}/v2`,
        published: "2026-12-20T10:30:00.000Z",
        summary: "**Fast**",
      },
      { title: "v1", url: null, summary: "For List\\<String>" },
    ],
  });

  serve(
    `<rdf:RDF><channel><title>One</title></channel><item><title>Beside</title><dc:date>2026-01-01</dc:date></item></rdf:RDF>`,
  );
  expect(await run(FEED, { url })).toMatchObject({
    title: "One",
    entries: [{ title: "Beside", published: "2026-01-01T00:00:00.000Z" }],
  });

  serve(
    `{"title":"J","items":[{"id":"1","url":"/1","date_published":"2026-12-26T08:00:00Z","content_html":"<i>Hi</i>"},{"content_text":"<i>"}]}`,
  );
  expect(await run(FEED, { url })).toMatchObject({
    title: "J",
    entries: [
      { title: "", url: `${SITE}/1`, summary: "*Hi*" },
      { url: null, published: null, summary: "\\<i>" },
    ],
  });
});

test("the namespaces of a feed count, and not its prefixes", async () => {
  const url = `${SITE}/feed`;
  const serve = (body: string) => {
    world.answers["/feed"] = () => new Response(body);
  };
  serve(`<!-- <rss> --><a:feed xmlns:a="http://www.w3.org/2005/Atom" xml:base="blog/"><a:title>A</a:title><a:entry xml:base="one/"><a:title>B</a:title>
<a:link href="b"/><a:updated>2026-12-01T00:00:00Z</a:updated><a:content type="xhtml" xml:base="files/"><x:div xmlns:x="http://www.w3.org/1999/xhtml">
<x:script src="a.js"/><x:p title="a:b">See <x:a href="c?d=1&amp;e=2">it</x:a> &lt;b&gt;</x:p></x:div></a:content></a:entry></a:feed>`);
  expect(await run(FEED, { url })).toMatchObject({
    title: "A",
    entries: [
      {
        title: "B",
        url: `${SITE}/blog/one/b`,
        published: "2026-12-01T00:00:00.000Z",
        summary: `See [it](${SITE}/blog/one/files/c?d=1&e=2) \\<b>`,
        truncated: false,
      },
    ],
  });
  serve(`<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:s="http://purl.org/rss/1.0/" xmlns:d="http://purl.org/dc/elements/1.1/">
<s:channel xml:base="/of-the-channel/"><s:title>C</s:title></s:channel><s:item><s:title>D</s:title><s:link>d</s:link><d:date>2026-01-01</d:date>
<e:encoded xmlns:e="http://purl.org/rss/1.0/modules/content/">&lt;i&gt;E&lt;/i&gt;</e:encoded></s:item></r:RDF>`);
  expect(await run(FEED, { url })).toMatchObject({
    title: "C",
    entries: [
      {
        title: "D",
        url: `${SITE}/d`,
        published: "2026-01-01T00:00:00.000Z",
        summary: "*E*",
      },
    ],
  });
  serve(
    `<a:feed xmlns:a="https://example.com/other"><a:title>A</a:title></a:feed>`,
  );
  expect(await run(FEED, { url })).toMatchObject(failure("no RSS and no Atom"));
});

test("the address of an entry is a page, or null", async () => {
  const url = `${SITE}/feed`;
  const links = [
    "javascript:alert(1)",
    "data:text/html,a",
    "mailto:a@example.com",
    "/a",
  ];
  world.answers["/feed"] = () =>
    new Response(
      `<rss><channel>${links.map((link) => `<item><link>${link}</link></item>`).join("")}</channel></rss>`,
    );
  expect(await run(FEED, { url })).toMatchObject({
    entries: [
      { url: null },
      { url: null },
      { url: null },
      { url: `${SITE}/a` },
    ],
  });
});

test("a page gives the feed that it names, and the others that it has", async () => {
  const page = { url: `${SITE}/blog` };
  world.answers["/blog"] = () =>
    new Response(
      `<!doctype html><!-- <base href="/no/"><link rel="alternate" type="application/rss+xml" href="/no"> --><base href="/a/">
<link rel="alternate" type="application/json" href="/wp-json/1"><link rel="alternate" type="application/rss+xml" href="javascript:a()">
<link rel="alternate" type="application/rss+xml" href="feed?a=1&amp;b=2"><link rel="alternate" type="application/atom+xml" href="/comments">`,
      { headers: HTML },
    );
  world.answers["/a/feed"] = () =>
    new Response("<rss><channel><title>Posts</title></channel></rss>");
  expect(await run(FEED, page)).toEqual({
    url: `${SITE}/a/feed?a=1&b=2`,
    title: "Posts",
    entries: [],
    more: false,
    undated: 0,
    otherFeeds: [`${SITE}/comments`],
  });
  world.answers["/a/feed"] = () => new Response("<rss><channel>");
  expect(await run(FEED, page)).toMatchObject(failure("cannot read the feed"));
  world.answers["/blog"] = () => new Response(`{"a":1}`);
  expect(await run(FEED, page)).toMatchObject(failure("cannot read", "title"));
  world.answers["/blog"] = () => new Response("<p>No", { headers: HTML });
  expect(await run(FEED, page)).toMatchObject(failure("no page that names"));
});

/** In this process, with a network of the test, so that no request goes out. */
const readWith = (url: string, answer: (url: string) => Response | undefined) =>
  Effect.gen(function* () {
    return { page: yield* ReadWebPage, feed: yield* ReadWebFeed };
  }).pipe(
    Effect.flatMap(({ page, feed }) =>
      url.endsWith("/feed")
        ? Effect.map(feed({ url }), ({ title }) => ({ text: title }))
        : page({ url }),
    ),
    Effect.provide(
      Layer.merge(
        ReadWebPageImplementation.layer,
        ReadWebFeedImplementation.layer,
      ).pipe(
        Layer.provide([
          RunLog.layerNoop,
          Layer.succeed(
            // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
            HttpClient.HttpClient,
            // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
            HttpClient.make((request) => {
              const response = answer(request.url);
              return response === undefined
                ? Effect.never
                : // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
                  Effect.succeed(HttpClientResponse.fromWeb(request, response));
            }),
          ),
        ]),
      ),
    ),
  );

test("a public page does not send Suco to an address that is not public", async () => {
  const go = (from: string, to: string) => {
    const asked: Array<string> = [];
    return readWith(from, (url) => {
      asked.push(url);
      return url === from
        ? new Response("", { status: 302, headers: { location: to } })
        : new Response("Here", { headers: { "content-type": "text/plain" } });
    }).pipe(
      Effect.match({
        onFailure: ({ reason }) => ({ reason, asked }),
        onSuccess: ({ text }) => ({ reason: text, asked }),
      }),
      Effect.runPromise,
    );
  };
  const start = "https://example.com/";
  for (const [host, place = host] of [
    ["localhost:3000"],
    ["a.localhost"],
    ["127.1", "127.0.0.1"],
    ["2130706433", "127.0.0.1"],
    ["0.0.0.0"],
    ["[::1]"],
    ["[::ffff:10.0.0.1]", "[::ffff:a00:1]"],
    ["[fd12::1]"],
    ["[fe80::1]"],
    ["169.254.169.254"],
    ["10.1.2.3"],
    ["100.64.0.1"],
    ["172.16.0.1"],
    ["172.31.0.1"],
    ["192.168.1.1"],
    ["printer.local"],
    ["metadata.google.internal."],
  ] as const) {
    const { reason, asked } = await go(start, `http://${host}/admin?a=1`);
    expect(reason).toEndWith(`sent it to http://${place}/admin`);
    expect(asked).toEqual([start]);
    // The user can ask for it, and it can go on from there.
    const own = `http://${place}/`;
    expect(await go(own, "http://10.0.0.9/")).toMatchObject({ reason: "Here" });
  }
  for (const host of [
    "172.32.0.1",
    "10.example.com",
    "local.example.com",
    "100.128.0.1",
  ]) {
    expect(await go(start, `https://${host}/`)).toMatchObject({
      reason: "Here",
    });
  }
});

test("a public page does not send Suco to a feed that is not public", async () => {
  const asked: Array<string> = [];
  const error = await readWith("https://example.com/feed", (url) => {
    asked.push(url);
    return new Response(
      '<link rel="alternate" type="application/rss+xml" href="http://10.0.0.1/rss">',
      { headers: HTML },
    );
  }).pipe(Effect.flip, Effect.runPromise);
  expect(error.reason).toEndWith("sent it to http://10.0.0.1/rss");
  expect(asked).toHaveLength(1);
});

test("a server that says nothing is an error after 30 seconds", () =>
  Effect.gen(function* () {
    const fiber = yield* readWith("https://example.com", () => undefined).pipe(
      Effect.flip,
      Effect.forkChild,
    );
    yield* TestClock.adjust("30 seconds");
    expect(yield* Fiber.join(fiber)).toMatchObject({
      _tag: "RequestFailed",
      host: "example.com",
      reason: "No answer in 30 seconds",
    });
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));
