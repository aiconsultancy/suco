// Keep the image as the fallback. Read only text and geometry from the SVG.
async function explore(link) {
  const response = await fetch(link.href);
  if (!response.ok) return;
  const svg = new DOMParser().parseFromString(
    await response.text(),
    "image/svg+xml",
  );
  const cards = svg.querySelectorAll("svg > g > g");
  if (!cards.length) return;
  const { width, height } = svg.documentElement.viewBox.baseVal;
  const stage = document.createElement("span");
  stage.className = "diagram-stage";
  const note = document.createElement("span");
  note.className = "diagram-note";
  note.setAttribute("role", "status");
  const hint = "Select a block for details.";
  note.textContent = hint;
  const clear = () => {
    stage
      .querySelector('[aria-pressed="true"]')
      ?.setAttribute("aria-pressed", "false");
    note.textContent = hint;
  };
  for (const card of cards) {
    const button = document.createElement("button");
    const [label, detail] = card.querySelectorAll("text");
    const box = card.querySelector("rect");
    const { e: x } = card.transform.baseVal.consolidate().matrix;
    const { f: y } = card.parentElement.transform.baseVal.consolidate().matrix;
    button.type = "button";
    button.textContent = `${label.textContent}: ${detail.textContent}`;
    button.setAttribute("aria-pressed", "false");
    button.style.left = `${(100 * x) / width}%`;
    button.style.top = `${(100 * y) / height}%`;
    button.style.width = `${(100 * box.width.baseVal.value) / width}%`;
    button.style.height = `${(100 * box.height.baseVal.value) / height}%`;
    button.addEventListener("click", () => {
      const selected = button.getAttribute("aria-pressed") === "true";
      clear();
      if (selected) return;
      button.setAttribute("aria-pressed", "true");
      const title = document.createElement("strong");
      title.textContent = label.textContent;
      note.replaceChildren(
        title,
        " · ",
        card.querySelector("desc").textContent,
      );
    });
    stage.append(button);
  }
  stage.addEventListener("keydown", (event) => {
    if (event.key === "Escape") clear();
  });
  const image = link.querySelector("img");
  stage.prepend(image);
  link.before(stage, note);
  link.textContent = "Open full-size SVG";
  link.setAttribute(
    "aria-label",
    `Open full-size SVG: ${svg.querySelector("title").textContent}`,
  );
}

for (const link of document.querySelectorAll("a.diagram")) {
  explore(link).catch((error) =>
    console.warn("Diagram details unavailable", error),
  );
}
