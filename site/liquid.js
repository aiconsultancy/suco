import { calm } from "./page.js";

/*
 * The juice in the letters. Each letter has a level, and a surface that tilts
 * and swings back like a pendulum. The loop stops when everything is still.
 */
const EMPTY = 90;
const FULL = 33;
const tubes = document.querySelector(".tubes");
const slice = tubes.querySelector(".slice");

const letters = [...tubes.querySelectorAll(".tube")].map((element, index) => ({
  element,
  surface: tubes.querySelector(`#${element.dataset.level}-level path`),
  level: EMPTY,
  rise: 0,
  target: FULL + index * 1.5,
  tilt: 0,
  swing: 0,
  chop: 0,
  phase: index * 1.7,
  wait: 200 + index * 170,
}));

const draw = (letter) => {
  const points = [];
  for (let x = -9; x <= 109; x += 6) {
    const y =
      letter.level +
      letter.tilt * (x - 50) +
      letter.chop * Math.sin(x / 9 + letter.phase);
    points.push(`${x} ${y.toFixed(2)}`);
  }
  letter.surface.setAttribute("d", `M${points.join(" L")} V130 H-9Z`);
};

let running = false;
let before = 0;
const frame = (now) => {
  const seconds = Math.min((now - before) / 1000, 0.04);
  before = now;
  let isMoving = false;
  for (const letter of letters) {
    letter.wait -= seconds * 1000;
    if (letter.wait > 0) {
      isMoving = true;
      continue;
    }
    const gap = letter.target - letter.level;
    letter.rise += (gap * 26 - letter.rise * 5.5) * seconds;
    letter.level += letter.rise * seconds;
    letter.swing += (-letter.tilt * 60 - letter.swing * 2.2) * seconds;
    letter.tilt += letter.swing * seconds;
    letter.chop = Math.min(
      3.4,
      letter.chop + Math.abs(letter.rise) * seconds * 0.12,
    );
    letter.chop *= 1 - 1.3 * seconds;
    letter.phase += 7 * seconds;
    draw(letter);
    isMoving ||=
      Math.abs(gap) > 0.05 ||
      Math.abs(letter.swing) > 0.004 ||
      Math.abs(letter.tilt) > 0.002 ||
      letter.chop > 0.05;
  }
  running = isMoving;
  if (isMoving) {
    requestAnimationFrame(frame);
  }
};
const stir = () => {
  if (!running && !calm.matches) {
    running = true;
    before = performance.now();
    requestAnimationFrame(frame);
  }
};

if (!calm.matches) {
  letters.forEach(draw);
  stir();
}

const limit = (value, most) => Math.max(-most, Math.min(most, value));
addEventListener(
  "pointermove",
  ({ movementX, clientX, clientY }) => {
    const box = tubes.getBoundingClientRect();
    if (clientY > box.bottom + 80) {
      return;
    }
    letters.forEach((letter, index) => {
      const middle = box.left + (box.width * (index + 0.5)) / letters.length;
      const near = Math.max(
        0,
        1 - Math.abs(clientX - middle) / (box.width / 2),
      );
      letter.swing = limit(letter.swing + movementX * 0.012 * near, 2.6);
    });
    stir();
  },
  { passive: true },
);

let scrolled = scrollY;
addEventListener(
  "scroll",
  () => {
    const by = scrollY - scrolled;
    scrolled = scrollY;
    if (calm.matches || scrollY > innerHeight * 1.2) {
      return;
    }
    slice.style.rotate = `${scrollY / 4}deg`;
    for (const letter of letters) {
      letter.chop = Math.min(3.4, letter.chop + Math.abs(by) * 0.012);
    }
    stir();
  },
  { passive: true },
);

/* A click drinks the letter. It fills again. */
for (const letter of letters) {
  letter.element.addEventListener("click", () => {
    const { target } = letter;
    letter.target = EMPTY - 6;
    stir();
    setTimeout(() => {
      letter.target = Math.min(target, FULL + 5);
      stir();
    }, 1100);
  });
}
