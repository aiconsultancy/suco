const root = document.documentElement;
export const calm = matchMedia("(prefers-reduced-motion: reduce)");

/* Theme: the new one spreads from the button. */
const themeButton = document.querySelector(".theme");
const isLight = () => root.dataset.theme === "light";
const showTheme = () => {
  themeButton.setAttribute(
    "aria-label",
    isLight() ? "Use the dark theme" : "Use the light theme",
  );
  document
    .querySelector('meta[name="theme-color"]')
    .setAttribute("content", isLight() ? "#fffdf9" : "#1d1d1f");
};
showTheme();
themeButton.addEventListener("click", () => {
  const next = isLight() ? "dark" : "light";
  const swap = () => {
    root.dataset.theme = next;
    showTheme();
  };
  const { left, top, width } = themeButton.getBoundingClientRect();
  root.style.setProperty(
    "--from",
    `${left + width / 2}px ${top + width / 2}px`,
  );
  if (document.startViewTransition && !calm.matches) {
    document.startViewTransition(swap);
  } else {
    swap();
  }
  try {
    localStorage.setItem("suco-theme", next);
  } catch {
    // The choice lasts until the page closes.
  }
});

/* Copy the install commands. */
for (const pre of document.querySelectorAll(".installs pre")) {
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "copy";
  copy.textContent = "Copy";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Select the text to copy it";
    }
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  pre.after(copy);
}

/* The blend: a job lights up the part of the circles that does it. */
const CIRCLES = {
  skills: [220, 210],
  alchemy: [420, 210],
  suco: [320, 385],
};
const RADIUS = 190;
const venn = document.querySelector(".venn");
const drawing = venn.querySelector("svg");
const jobs = [...venn.querySelectorAll("[data-in]")];

const pick = (names) => {
  const inside = names.split(" ");
  const others = Object.keys(CIRCLES).filter((name) => !inside.includes(name));
  const shape = inside.reduce(
    (content, name) => `<g clip-path="url(#in-${name})">${content}</g>`,
    '<rect width="640" height="600" fill="#fff"/>',
  );
  const holes = others.map((name) => {
    const [x, y] = CIRCLES[name];
    return `<circle cx="${x}" cy="${y}" r="${RADIUS}" fill="#000"/>`;
  });
  venn.querySelector("#picked").innerHTML = shape + holes.join("");
  for (const job of jobs) {
    job.setAttribute("aria-pressed", String(job.dataset.in === names));
  }
  for (const answer of venn.querySelectorAll("[data-for]")) {
    answer.hidden = answer.dataset.for !== names;
  }
  if (!calm.matches) {
    venn
      .querySelector(".region")
      .animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260 });
  }
};
for (const job of jobs) {
  job.addEventListener("click", () => pick(job.dataset.in));
}
drawing.addEventListener("click", (event) => {
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
    drawing.getScreenCTM().inverse(),
  );
  const names = Object.entries(CIRCLES)
    .filter(([, [x, y]]) => Math.hypot(point.x - x, point.y - y) < RADIUS)
    .map(([name]) => name);
  if (names.length > 0) {
    pick(names.join(" "));
  }
});
pick("skills alchemy suco");

/* The shelf marks the ability whose label is open. */
const rows = [...document.querySelectorAll(".shelf li a")];
const mark = () => {
  const open = rows.find((row) => row.hash === location.hash) ?? rows[0];
  for (const row of rows) {
    row.classList.toggle("is-open", row === open);
  }
};
addEventListener("hashchange", mark);
mark();
