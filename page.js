const root = document.documentElement;
if (document.querySelector("a.diagram")) {
  import("./diagrams.js");
}
const targetOf = (hash) =>
  document.getElementById(decodeURIComponent(hash.slice(1)));

document.querySelector(".theme").addEventListener("click", () => {
  const now =
    root.dataset.theme ??
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = now === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  try {
    localStorage.setItem("suco-theme", next);
  } catch {
    // The choice lasts until the page closes.
  }
});

for (const pre of document.querySelectorAll("article pre")) {
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "copy";
  copy.textContent = "Copy";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(
        pre.querySelector("code").textContent,
      );
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Select the text to copy it";
    }
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  pre.after(copy);
}

/* Search: each part of a page that has all the words. A word in a heading counts more. */
const input = document.querySelector("#search");
const found = document.querySelector("#found");
const list = found.querySelector("ul");
const status = found.querySelector("p");
const MOST = 12;
let index;
const load = () => {
  index ??= fetch("search.json").then((answer) => answer.json());
  return index;
};

const scoreOf = ({ title, heading, text }, words) => {
  const inTitle = title.toLowerCase();
  const inHeading = heading.toLowerCase();
  const inText = text.toLowerCase();
  let score = 0;
  for (const word of words) {
    const here =
      (inHeading.includes(word) ? 8 : 0) +
      (inTitle.includes(word) ? 4 : 0) +
      (inText.includes(word) ? 1 : 0);
    if (here === 0) {
      return 0;
    }
    score += here;
  }
  return score;
};

const excerptOf = (text, word) => {
  const at = Math.max(0, text.toLowerCase().indexOf(word) - 40);
  return `${at > 0 ? "…" : ""}${text.slice(at, at + 130)}…`;
};

const resultOf = ({ page, id, title, heading, text }, word) => {
  const item = document.createElement("li");
  const link = document.createElement("a");
  link.href = id === "" ? page : `${page}#${id}`;
  const name = document.createElement("b");
  name.textContent =
    heading === "" || heading === title ? title : `${title}: ${heading}`;
  const excerpt = document.createElement("span");
  excerpt.textContent = excerptOf(text, word);
  link.append(name, excerpt);
  item.append(link);
  return item;
};

const close = () => (found.hidden = true);
input.addEventListener("focus", load);
input.addEventListener("input", async () => {
  const words = input.value.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) {
    close();
    return;
  }
  const typed = input.value;
  const parts = await load();
  if (typed !== input.value) {
    return;
  }
  const results = parts
    .map((part) => ({ part, score: scoreOf(part, words) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  list.replaceChildren(
    ...results.slice(0, MOST).map(({ part }) => resultOf(part, words[0])),
  );
  // A screen reader says only a change that is in view.
  found.hidden = false;
  status.textContent =
    results.length === 0
      ? "Nothing found"
      : `${Math.min(results.length, MOST)} of ${results.length} results`;
});
input.addEventListener("keydown", (event) => {
  if (found.hidden) {
    return;
  }
  if (event.key === "Enter") {
    list.querySelector("a")?.click();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    list.querySelector("a")?.focus();
  }
});
list.addEventListener("keydown", (event) => {
  const move = {
    ArrowDown: "nextElementSibling",
    ArrowUp: "previousElementSibling",
  }[event.key];
  if (move) {
    event.preventDefault();
    (event.target.closest("li")[move]?.querySelector("a") ?? input).focus();
  }
});
list.addEventListener("click", close);
addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (found.contains(document.activeElement)) {
      input.focus();
    }
    close();
  } else if (
    event.key === "/" &&
    !/^(?:INPUT|TEXTAREA)$/u.test(document.activeElement.tagName)
  ) {
    event.preventDefault();
    input.focus();
  }
});
addEventListener("click", (event) => {
  if (!event.target.closest("search")) {
    close();
  }
});

/* Mark the part of the page that you read. */
const links = [...document.querySelectorAll(".parts a")];
const headings = links.map(({ hash }) => targetOf(hash));
const mark = () => {
  const now = headings.findLastIndex(
    (heading) =>
      heading.getClientRects().length > 0 &&
      heading.getBoundingClientRect().top < 120,
  );
  for (const [i, link] of links.entries()) {
    if (i === Math.max(now, 0)) {
      link.setAttribute("aria-current", "location");
    } else {
      link.removeAttribute("aria-current");
    }
  }
};
addEventListener("scroll", mark, { passive: true });
mark();

/* Show this page in the list of all pages, without a scroll of the page itself. */
const pages = document.querySelector("#pages");
const here = pages.querySelector('[aria-current="page"]');
if (here) {
  pages.scrollTop = here.offsetTop - pages.clientHeight / 2;
}

/* The catalogue: a filter by words and effect. A link to an ability opens it. */
const filter = document.querySelector(".filter");
if (filter) {
  const words = filter.querySelector("#filter");
  const effects = [...filter.querySelectorAll('[type="checkbox"]')];
  const said = filter.querySelector('[role="status"]');
  const abilities = [...document.querySelectorAll(".ability")];
  const show = () => {
    const wanted = words.value.toLowerCase().split(/\s+/u).filter(Boolean);
    const chosen = effects
      .filter(({ checked }) => checked)
      .map(({ value }) => value);
    let count = 0;
    for (const ability of abilities) {
      const text = ability.querySelector("summary").textContent.toLowerCase();
      const isShown =
        chosen.includes(ability.dataset.effect) &&
        wanted.every((word) => text.includes(word));
      ability.hidden = !isShown;
      count += Number(isShown);
    }
    for (const section of document.querySelectorAll("article section")) {
      section.hidden = !section.querySelector(".ability:not([hidden])");
    }
    said.textContent = `${count} of ${abilities.length} abilities`;
  };
  filter.addEventListener("input", show);
  filter.hidden = false;
  show();
  const open = () => {
    const target = targetOf(location.hash);
    if (target?.closest("[hidden]")) {
      words.value = "";
      for (const effect of effects) {
        effect.checked = true;
      }
      show();
      target.scrollIntoView();
    }
    target?.closest(".ability")?.setAttribute("open", "");
  };
  addEventListener("hashchange", open);
  // A link to the address that is there already does not change it.
  addEventListener("click", ({ target }) => {
    if (target.closest("a")?.hash === location.hash) {
      open();
    }
  });
  open();
}
