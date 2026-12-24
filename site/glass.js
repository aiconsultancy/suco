import { calm } from "./page.js";

const JUICE = ["#ff5a36", "#ffb020", "#2ec4b6", "#3d6bff"];
const TOP = 74;
const BOTTOM = 512;
const GONE = 620;

const wave = `M-200 0 ${"q 25 -13 50 0 t 50 0 ".repeat(8)} V620 H-200 Z`;

/** A glass with one layer for each ability. `room` is how many fit in it. */
export const glassIn = (host, id, room) => {
  host.insertAdjacentHTML(
    "beforeend",
    `<svg viewBox="0 0 400 560" role="img">
    <clipPath id="in-${id}"><path d="M44 30 H356 L325 496 Q323 516 303 516 H97 Q77 516 75 496 Z"/></clipPath>
    <path d="M44 30 H356 L325 496 Q323 516 303 516 H97 Q77 516 75 496 Z" fill="#161618"/>
    <g clip-path="url(#in-${id})">
      <rect class="stream" x="192" y="-40" width="16" height="560"/>
      <g class="layers"></g>
      <path d="M356 30 L325 496 Q323 516 303 516 H262 Q284 512 287 490 L316 30 Z" fill="#1d1d1f" opacity=".14"/>
    </g>
    <path class="wall" d="M41 27 L72 497 Q74 519 97 519 H303 Q326 519 328 497 L359 27"/>
    <path class="base" d="M73 503 Q76 536 100 536 H300 Q324 536 327 503 Q322 519 303 519 H97 Q78 519 73 503 Z"/>
  </svg>`,
  );
  const svg = host.querySelector("svg");
  const layers = svg.querySelector(".layers");
  const stream = svg.querySelector(".stream");
  const height = (BOTTOM - TOP) / room;
  const shown = new Map();

  const add = (name) => {
    const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    layer.setAttribute("class", "layer");
    layer.innerHTML = `<path class="juice" d="${wave}"/><text x="200" y="${height / 2 + 4}"></text><text x="200" y="${height / 2 + 28}" class="does"></text>`;
    layer.style.transform = `translateY(${GONE}px)`;
    // What is higher in the glass is behind what is lower.
    layers.prepend(layer);
    layer.getBoundingClientRect();
    shown.set(name, layer);
    return layer;
  };

  const slosh = () => {
    if (calm.matches) {
      return;
    }
    for (const juice of svg.querySelectorAll(".juice")) {
      juice.animate(
        [-90, 60, -32, 14, 0].map((x) => ({ transform: `translateX(${x}px)` })),
        { duration: 1900, easing: "ease-out" },
      );
    }
  };

  return {
    stream: (index) => {
      stream.style.fill = JUICE[index] ?? "none";
      stream.classList.toggle("on", index !== undefined);
    },
    /** Each layer: `name`, `note` and if it `failed`. The first is the lowest. */
    show: (next, label) => {
      svg.setAttribute("aria-label", label);
      for (const [name, layer] of shown) {
        if (!next.some((one) => one.name === name)) {
          shown.delete(name);
          layer.style.transform = `translateY(${GONE}px)`;
          setTimeout(() => layer.remove(), calm.matches ? 0 : 700);
        }
      }
      next.forEach(({ name, note, failed }, index) => {
        const layer = shown.get(name) ?? add(name);
        const [title, does] = layer.querySelectorAll("text");
        title.textContent = name;
        does.textContent = note;
        layer.style.setProperty("--juice", failed ? "#3a3a3f" : JUICE[index]);
        layer.classList.toggle("light", failed || index === 3);
        layer.style.transform = `translateY(${BOTTOM - height * (index + 1)}px)`;
      });
      slosh();
    },
  };
};
