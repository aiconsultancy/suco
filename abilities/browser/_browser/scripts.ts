/** Before all scripts of a page, because a dialog stops the page until somebody answers it. */
export const ANSWER = `
  alert = (text) => console.error("alert: " + text);
  confirm = (text) => (console.error("confirm, answered with no: " + text), false);
  prompt = (text) => (console.error("prompt, not answered: " + text), null);`;

/** The text of a page. A web component and a frame have one of their own, which `innerText` leaves out. */
const TEXT = `
  const isShown = (one) => one.checkVisibility({ visibilityProperty: true });
  const partsOf = (root) => [root, ...[...root.querySelectorAll("*")].filter(isShown).flatMap((one) => {
    const inner = one.shadowRoot ?? one.contentDocument;
    return inner ? partsOf(inner) : [];
  })];
  const parts = partsOf(document);
  const text = parts.flatMap((part) => (part.body ? [part.body] : [...part.children]))
    .filter(isShown).map((one) => one.innerText).join("\\n");`;

export const READ = `(from, to) => {${TEXT}
  const { responseStatus } = performance.getEntriesByType("navigation")[0] ?? {};
  const frames = parts.flatMap((part) => [...part.querySelectorAll("iframe, frame")])
    .filter((one) => isShown(one) && one.offsetWidth * one.offsetHeight >= 100)
    // One that still loads has an empty document of this page.
    .filter((one) => !one.contentDocument || (/^http/.test(one.src) && one.contentDocument.URL === "about:blank"));
  // A character can have more than one unit, such as an emoji, and none of them may go alone.
  const startOf = (at) => new Intl.Segmenter().segment(text).containing(at)?.index ?? at;
  return {
    type: document.contentType, url: location.href, title: document.title, status: responseStatus || null,
    text: text.slice(startOf(from), startOf(to)), length: text.length, frames: frames.map((one) => one.src),
  };
}`;
export const SHOWS = `(wanted) => {${TEXT}
  const plain = (all) => all.replace(/\\s+/g, " ").trim();
  return plain(text).includes(plain(wanted));
}`;

/** The size of the page. Before that, go down to `limit`, because some parts come only then. */
export const SCROLL = `async (limit) => {
  const { documentElement: page } = document;
  for (let top = 0; top < Math.min(limit, page.scrollHeight); top += innerHeight) {
    scrollTo({ top, behavior: "instant" });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  scrollTo({ top: 0, behavior: "instant" });
  return { pageWidth: page.scrollWidth, pageHeight: page.scrollHeight };
}`;
