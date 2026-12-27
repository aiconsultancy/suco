/** Before all scripts of a page, because a dialog stops the page until somebody answers it. */
export const ANSWER = `
  alert = (text) => console.error("alert: " + text);
  confirm = (text) => (console.error("confirm, answered with no: " + text), false);
  prompt = (text) => (console.error("prompt, not answered: " + text), null);
  addEventListener("beforeunload", (event) => event.stopImmediatePropagation(), true);`;

/** The text of a page. A web component and a frame have one of their own, which `innerText` leaves out. */
const TEXT = `
  const plain = (all) => (all ?? "").replace(/\\s+/g, " ").trim();
  const isShown = (one) => one.checkVisibility({ visibilityProperty: true });
  const partsOf = (root) => [root, ...[...root.querySelectorAll("*")].filter(isShown).flatMap((one) => {
    const inner = one.shadowRoot ?? one.contentDocument;
    return inner ? partsOf(inner) : [];
  })];
  const parts = partsOf(document);
  const allOf = (css) => parts.flatMap((part) => [...part.querySelectorAll(css)]).filter(isShown);
  const text = parts.flatMap((part) => (part.body ? [part.body] : [...part.children]))
    .filter(isShown).map((one) => one.innerText).join("\\n");`;

export const READ = `() => {${TEXT}
  const { responseStatus } = performance.getEntriesByType("navigation")[0] ?? {};
  const frames = allOf("iframe, frame").filter((one) => one.offsetWidth * one.offsetHeight >= 100)
    // One that still loads has an empty document of this page.
    .filter((one) => !one.contentDocument || (/^http/.test(one.src) && one.contentDocument.URL === "about:blank"));
  return {
    type: document.contentType, url: location.href, title: document.title, status: responseStatus || null,
    text, length: text.length, frames: frames.map((one) => one.src),
  };
}`;
export const SHOWS = `(wanted) => {${TEXT}
  const fields = allOf("input:not([type=password]), textarea").map((one) => one.value);
  return [text, ...fields].some((one) => plain(one).includes(plain(wanted)));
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

/**
 * Find the only element that is meant, and click on it, or fill in `value`. All is one step for the
 * page, so no other element can come in its place. Gives why it did nothing, or an empty text.
 */
export const ACT = `(target, value, site) => {${TEXT}
  const isFill = value !== undefined;
  const noField = ":is([type=button], [type=checkbox], [type=file], [type=image], [type=radio], [type=reset], [type=submit])";
  const fields = "select, textarea, input:not(" + noField + ")";
  const usable = "a[href], button, summary, [onclick], [role], [tabindex], input" + noField;
  const nameOf = (one) => plain(one.computedName) || plain(one.innerText);
  const tagOf = (one) => one.cloneNode().outerHTML.slice(0, 200);

  let found;
  try { found = allOf(target.css ?? (isFill ? fields : usable)); } catch (error) { return String(error); }
  const names = target.css ? [] : found.map(nameOf);
  if (!target.css) found = found.filter((one, index) => names[index] === plain(target))
    // A link in an entry of a menu is one thing for a person.
    .filter((one, _, same) => !same.some((other) => other !== one && one.contains(other)));
  const others = [...new Set(names)].filter((name) => name && name.length < 100);
  if (found.length === 0) return "Nothing on the page has this name or css. " + others.slice(0, 50).join(" | ");
  if (found.length > 1) return "More than one. Give a css: " + found.slice(0, 10).map(tagOf).join(" ");
  const [one] = found;
  const off = ":disabled, [aria-disabled=true]";
  if (one.matches(off) || (isFill && one.readOnly)) return "It is disabled";
  const view = one.ownerDocument.defaultView;
  const around = [];
  for (let frame = view.frameElement; frame; frame = frame.ownerDocument.defaultView.frameElement) around.push(frame);
  const place = () => JSON.stringify([one, ...around].map((part) => part.getBoundingClientRect()));
  const before = place();
  one.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  // Some pages put something else there when they scroll, so look again after that.
  if (place() !== before) return "The page still moves";
  const send = (Kind, type, more) =>
    one.dispatchEvent(new view[Kind](type, { bubbles: true, cancelable: true, composed: true, view, ...more }));

  if (!isFill) {
    const box = one.getClientRects()[0] ?? one.getBoundingClientRect();
    const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, detail: 1, isPrimary: true, pointerType: "mouse" };
    const root = one.getRootNode();
    const covered = (top) => top ? "This is over it: " + tagOf(top) : "It is outside of the screen";
    const problem = () => {
      if (!one.isConnected) return "The page took it away";
      if (one.matches(off)) return "It is disabled";
      const top = root.elementFromPoint(at.clientX, at.clientY);
      // The text in a button of a web component can belong to its host.
      if (top !== root.host && ![one, ...(one.labels ?? [])].some((part) => part.contains(top))) return covered(top);
      // The page around a frame can have something over it too.
      let [x, y] = [at.clientX, at.clientY];
      for (const frame of around) {
        const box = frame.getBoundingClientRect();
        x += box.x + frame.clientLeft;
        y += box.y + frame.clientTop;
        const over = frame.getRootNode().elementFromPoint(x, y);
        if (over !== frame) return covered(over);
      }
      return "";
    };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const why = problem();
      if (why && type === "pointerdown") return why;
      // As for a person: a menu can open and cover its button before the click is over.
      if (why) {
        console.error("The click ended early. " + why);
        break;
      }
      send(/mouse/.test(type) ? "MouseEvent" : "PointerEvent", type, { ...at, buttons: /down/.test(type) ? 1 : 0 });
      if (type === "mousedown") one.focus();
    }
    return "";
  }
  if (!one.matches(fields)) return "It is no field that this can fill in";
  // Some pages make a list anew when it gets the focus, or put another field in its place.
  one.focus();
  if (!one.isConnected) return "The page took the field away when it got the focus";
  if (site && (view.location.origin !== site || one.type !== "password")) {
    return "BROWSER_PASSWORD is only for a field with the type password at " + site;
  }
  const options = [...(one.options ?? [])].filter((option) => !option.matches(":disabled"));
  const named = options.filter(({ label }) => label === value);
  const [option, ...more] = named.length > 0 ? named : options.filter((other) => other.value === value);
  // A country can also be at the top of its list a second time.
  if (more.some((other) => other.value !== option.value || other.label !== option.label)) {
    return "More than one option has this name";
  }
  const refused = "It does not take this value. " + options.slice(0, 50).map(({ label }) => label).join(" | ");
  if (one.options) {
    if (!option) return refused;
    // Another option can have the same value.
    one.selectedIndex = option.index;
  } else {
    const [old, wanted] = [one.value, value.replaceAll("\\r\\n", "\\n")];
    one.value = wanted;
    if (one.value !== wanted) {
      one.value = old;
      return refused;
    }
  }
  send("InputEvent", "input", { inputType: "insertText", data: value });
  send("Event", "change");
  globalThis.filled = one;
  return "";
}`;
/** The page can move the focus when it gets the value, and a key would then press another button. */
export const FOCUS = `() => {
  // On a new page, there is none.
  globalThis.filled?.focus();
  return globalThis.filled?.matches(":focus") ?? false;
}`;
