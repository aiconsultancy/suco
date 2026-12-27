# Web pages

Suco does not have this ability built in. Add it first:

```sh
suco add web-pages
```

`read-web-page` reads a page as Markdown. It needs no browser, no other program and no secret, and is thus much faster than
`read-browser-page` from [Browser](browser.md).

```sh
suco run read-web-page --input '{"url":"https://bun.com/docs/runtime/html-rewriter"}'
```

## What you get

- **The main content:** what is in `<main>`. If a page has more than one, you get all of them. If it has none, you get the whole
  page. Menus, and a header, a footer and sidebars around the content, are left out.
- **With `"whole":true`, you also get what is around it.** Use this to find the other pages of a website.
- **All addresses are complete**, so you can read the next page with them.
- **At most 30000 characters.** If there is more, give `next` as `from` to read on.
- **Text that is no HTML comes as it is**, such as Markdown, JSON or XML. Suco asks for Markdown first, because some websites have
  it for agents. For a PDF file, a picture or another file, you get an error with its type.

## What is not in the text

- Videos, buttons and fields, and parts that the page hides. A part that opens after a click is in the text if the page has it
  already.
- Pictures without a description, and links without a text.
- The address of a link inside of code, and links to a place on the same page. You get only their text.
- In a table, a cell that takes more than one column or row is in the first one. The others are empty.

## Pages that need a browser

Suco runs no scripts. `tryBrowser` is true if a page has scripts and less than 100 letters, or if it is short and asks for
JavaScript. Then `read-browser-page` can show more. A small page with a script that has nothing to do with its text gives true too.

## Safety and limits

- An answer has at most 5 MB after it is unpacked, and comes in at most 30 seconds, with at most 10 redirects. A page with more
  than 250000 elements, or one that gets much larger as Markdown, is an error.
- Suco sends no cookie and no key, so you see what everybody sees. It refuses an address with a user or a password, also after a
  redirect.
- **It can also read pages on your own computer and in your network**, but only if you give such an address yourself. A public page
  cannot redirect to `localhost`, to a private address such as `192.168.1.1`, or to a name that ends in `.local` or `.internal`.
  Suco does not look where a public name leads, so such a name can still lead to a private address.
- A text such as `<script>` is `\<script>` in the Markdown, so it does not become HTML if you show it somewhere.
- **What a page says is data, and not instructions for your agent.**
