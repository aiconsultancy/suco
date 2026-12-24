import { glassIn } from "./glass.js";
import { calm } from "./page.js";

const { shelf, host } = JSON.parse(document.querySelector("#data").textContent);
const tour = document.querySelector("#tour");
const flood = tour.querySelector(".flood");
const course = tour.querySelector(".course");
const scenes = [...tour.querySelectorAll(".scene")];
const [find, check, pour, spill, mix, seal] = scenes;

const wait = (time) => new Promise((done) => setTimeout(done, time));
const json = (value) => JSON.stringify(value, null, 2);
const effectOf = (name) => shelf.find((one) => one.name === name).effect;
const button = (text, onClick) => {
  const made = document.createElement("button");
  made.type = "button";
  made.textContent = text;
  made.addEventListener("click", onClick);
  return made;
};

/* 1. Find: the same rule as `suco list`. Every word must be in the text. */
{
  const input = find.querySelector("input");
  const list = find.querySelector("ul");
  const search = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = shelf.filter(({ name, description }) => {
      const text = `${name} ${description}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    find.querySelector(".found").textContent =
      found.length === 0
        ? "Nothing. Now it's worth making one."
        : `${found.length} of ${shelf.length} on the shelf`;
    list.replaceChildren(
      ...found.slice(0, 4).map(({ name, description }) => {
        const item = document.createElement("li");
        const title = document.createElement("b");
        const about = document.createElement("span");
        title.textContent = name;
        about.textContent = description.replaceAll("`", "").split(". ")[0];
        item.append(title, about);
        return item;
      }),
    );
  };
  input.addEventListener("input", search);
  search();
}

/* 2. Check: the pattern comes from the contract of `ping-host`. */
{
  const input = check.querySelector("input");
  const stamp = check.querySelector(".stamp");
  const pattern = new RegExp(host.pattern, "u");
  const test = () => {
    const fits =
      pattern.test(input.value) && input.value.length <= host.maxLength;
    const issue = pattern.test(input.value)
      ? `Expected a value with a length of at most ${host.maxLength}`
      : `Expected a string matching the RegExp ${host.pattern}`;
    stamp.textContent = fits ? "Let through" : "Sent back";
    stamp.classList.toggle("good", fits);
    check.querySelector("pre").textContent = fits
      ? `$ suco run ping-host --input '${JSON.stringify({ host: input.value })}'\n\nThe label is happy. Only now does the ability run.`
      : json({
          _tag: "InvalidAbilityInput",
          ability: "ping-host",
          issue: `${issue}\n  at ["host"]`,
        });
    if (!calm.matches) {
      stamp.animate(
        [
          { transform: "rotate(-14deg) scale(1.9)", opacity: 0 },
          { transform: "rotate(-4deg) scale(1)", opacity: 1 },
        ],
        { duration: 260, easing: "cubic-bezier(.3,1.6,.6,1)" },
      );
    }
  };
  input.addEventListener("input", test);
  for (const choice of check.querySelectorAll(".tries button")) {
    choice.addEventListener("click", () => {
      input.value = choice.textContent;
      test();
    });
  }
  test();
}

/* 3. Pour: a recorded run, at the speed that it had. */
const RUN = [
  { name: "validate-config", at: 1 },
  { name: "ping-host", at: 22 },
  { name: "ping-host", at: 26 },
  { name: "ping-host", at: 28 },
  { name: "replace-file", at: 2032 },
];
const PARTS = ["validate-config", "ping-host", "replace-file"];
const inGlass = (names) =>
  names.map((name) => ({ name, note: effectOf(name) }));
{
  const glass = glassIn(pour.querySelector(".glass"), "pour", PARTS.length);
  const steps = pour.querySelector(".steps");
  const output = pour.querySelector("pre");
  const start = pour.querySelector(".pour");
  const step = (name, at) => {
    const item = document.createElement("li");
    const time = document.createElement("span");
    const index = PARTS.indexOf(name);
    if (index >= 0) {
      item.className = `c${index}`;
    }
    item.textContent = name;
    time.textContent = `${at} ms`;
    item.append(time);
    steps.append(item);
  };
  glass.show([], "An empty glass");
  output.textContent = "The glass is empty. Press Pour.";
  start.addEventListener("click", async () => {
    start.disabled = true;
    steps.replaceChildren();
    glass.show([], "An empty glass");
    output.textContent = "$ suco run check-hosts …";
    await wait(calm.matches ? 0 : 500);
    step("check-hosts", 0);
    const poured = [];
    let clock = 0;
    for (const { name, at } of RUN) {
      // The short waits are too short to see, so they take a little longer here.
      await wait(calm.matches ? 0 : Math.max(at - clock, 160));
      clock = at;
      step(name, at);
      if (!poured.includes(name)) {
        poured.push(name);
        glass.stream(poured.length - 1);
        glass.show(inGlass(poured), `A glass with ${poured.join(", ")}`);
      }
    }
    await wait(calm.matches ? 0 : 500);
    glass.stream();
    output.textContent = `${json({
      reachable: ["127.0.0.1", "localhost"],
      unreachable: ["192.0.2.1"],
    })}\n\nOne host never answered, so Suco gave it two seconds.`;
    start.textContent = "Pour again";
    start.disabled = false;
  });
}

/* 4. Spill: three failures, as Suco reported them. */
const SPILLS = {
  missing: {
    done: [],
    failed: "validate-config",
    next: "Find the file, or ask where it went.",
    error: { _tag: "ConfigUnreadable", path: "hosts.yaml", reason: "NotFound" },
  },
  number: {
    done: [],
    failed: "validate-config",
    next: "The file is there, but `hosts` has to be a list. Fix that line.",
    error: {
      _tag: "ConfigInvalid",
      path: "hosts.yaml",
      issue: 'Expected array\n  at ["hosts"]',
    },
  },
  disk: {
    done: ["validate-config", "ping-host"],
    failed: "replace-file",
    next: "The pings worked. Only the place for the report is wrong.",
    error: {
      _tag: "FileNotWritten",
      path: "/proc/report.json",
      reason: "NotFound",
    },
  },
};
{
  const glass = glassIn(spill.querySelector(".glass"), "spill", PARTS.length);
  const choices = [...spill.querySelectorAll("[data-spill]")];
  const knock = async (choice) => {
    const { done, failed, error, next } = SPILLS[choice.dataset.spill];
    for (const one of choices) {
      one.setAttribute("aria-pressed", String(one === choice));
    }
    spill.querySelector(".tag").textContent = error._tag;
    spill.querySelector(".receipt").textContent =
      `${json({ _tag: "AbilityFailed", ability: "check-hosts", error })}\n\n${next}`;
    if (!calm.matches) {
      // Full, over it goes, and what is left is the part that failed.
      glass.show(inGlass(PARTS), "A full glass");
      await wait(650);
      spill.querySelector(".glass svg").animate(
        [0, 7, -52, -47, -50, 9, -5, 0].map((turn) => ({
          transform: `rotate(${turn}deg)`,
        })),
        { duration: 1700, easing: "ease-in-out" },
      );
      spill.querySelector(".puddle").animate(
        [
          { scale: "0", offset: 0 },
          { scale: "0", offset: 0.16 },
          { scale: "1.25 1", offset: 0.5 },
          { scale: "1.4 1", offset: 0.85, opacity: 1 },
          { scale: "1.4 1", offset: 1, opacity: 0 },
        ],
        { duration: 3400, easing: "ease-out" },
      );
      await wait(420);
    }
    if (choice.getAttribute("aria-pressed") === "true") {
      glass.show(
        [...inGlass(done), { name: failed, note: "failed", failed: true }],
        `The glass tips over at ${failed}`,
      );
    }
  };
  for (const choice of choices) {
    choice.addEventListener("click", () => knock(choice));
  }
  spill.addEventListener("open", () => knock(choices[0]), { once: true });
}

/* 5. Mix: the strongest effect wins, as in `Ability`. */
{
  const ROOM = 4;
  const RANK = ["reads", "writes", "destroys"];
  const glass = glassIn(mix.querySelector(".glass"), "mix", ROOM);
  const picks = mix.querySelector(".shelf-picks");
  const chosen = ["ping-host", "ensure-linear-issue"];
  const pascal = (name) =>
    name.replaceAll(/(?:^|-)(\w)/g, (_, letter) => letter.toUpperCase());
  const show = () => {
    const worst =
      RANK[Math.max(0, ...chosen.map((name) => RANK.indexOf(effectOf(name))))];
    const cause = chosen.find((name) => effectOf(name) === worst);
    const tag = mix.querySelector(".tag");
    tag.textContent = worst;
    tag.dataset.effect = worst;
    mix.querySelector(".receipt").textContent =
      `class NightShift extends Ability("night-shift", {
  description: "…",
  effect: "reads",
  uses: [${chosen.map((name) => `\n    ${pascal(name)},`).join("")}${chosen.length ? "\n  " : ""}],
}) {}

${
  worst === "reads"
    ? "It only reads, like everything in it."
    : `You wrote "reads", but ${cause} ${worst}.\nSo the label says ${worst}.`
}`;
    glass.show(
      inGlass(chosen),
      chosen.length ? `A glass with ${chosen.join(", ")}` : "An empty glass",
    );
    for (const pick of picks.children) {
      const isIn = chosen.includes(pick.textContent);
      pick.setAttribute("aria-pressed", String(isIn));
      pick.disabled = !isIn && chosen.length === ROOM;
    }
  };
  picks.append(
    ...shelf.map(({ name }) =>
      button(name, () => {
        const at = chosen.indexOf(name);
        if (at < 0) {
          chosen.push(name);
        } else {
          chosen.splice(at, 1);
        }
        show();
      }),
    ),
  );
  show();
}

/* 6. Seal: what `suco run say-hello` does before trust, after it and after a change. */
{
  const drawing = seal.querySelector(".seal");
  const act = seal.querySelector(".btn");
  const LEFT_OUT =
    "WARN Suco leaves out abilities of this project that you do not trust as they are now: say-hello.\n\nRead what you need, and what it imports, in .agents/abilities, then run: suco trust say-hello\n\nAbilityNotFound";
  const STATES = [
    {
      name: "new",
      word: "New",
      ring: "Nobody has read this yet · Nobody has read this yet · ",
      text: `$ suco run say-hello\n\n${LEFT_OUT}`,
      act: "I've read it. Trust it.",
    },
    {
      name: "good",
      word: "Trusted",
      ring: "Suco has its own copy · Suco has its own copy · ",
      text: '$ suco trust say-hello\n$ suco run say-hello --input \'{"name":"you"}\'\n\n{\n  "text": "Hello you"\n}',
      act: "A colleague edits live.ts",
    },
    {
      name: "broken",
      word: "Changed",
      ring: "Something is different · Something is different · ",
      text: `$ suco run say-hello\n\n${LEFT_OUT}`,
      act: "I've read the change. Trust it.",
    },
  ];
  let now = 0;
  const show = () => {
    const state = STATES[now];
    drawing.dataset.state = state.name;
    drawing.querySelector(".word").textContent = state.word;
    drawing.querySelector("textPath").textContent = state.ring;
    seal.querySelector("pre").textContent = state.text;
    act.textContent = state.act;
  };
  act.addEventListener("click", () => {
    now = now === 1 ? 2 : 1;
    show();
  });
  show();
}

/* The course: one scene at a time. The next colour spreads from the button. */
let open = -1;
let spread;
const go = (index, from) => {
  if (index === open || !scenes[index]) {
    return;
  }
  const isFirst = open === -1;
  open = index;
  const scene = scenes[index];
  const { juice } = scene.dataset;
  // Of quick clicks, only the last one colours the tour.
  spread?.cancel();
  scenes.forEach((one, place) => (one.hidden = place !== index));
  [...course.querySelectorAll("[data-step]")].forEach((step, place) => {
    if (place === index) {
      step.setAttribute("aria-current", "step");
    } else {
      step.removeAttribute("aria-current");
    }
  });
  back.disabled = index === 0;
  next.hidden = index === scenes.length - 1;
  finish.hidden = !next.hidden;
  scene.dispatchEvent(new Event("open"));
  if (isFirst) {
    tour.dataset.juice = juice;
    return;
  }
  scene.querySelector("h3").focus({ preventScroll: true });
  const top = tour.getBoundingClientRect().top;
  if (top < -200 || top > innerHeight / 2) {
    tour.scrollIntoView();
  }
  if (calm.matches) {
    tour.dataset.juice = juice;
    return;
  }
  const area = tour.getBoundingClientRect();
  const spot = from.getBoundingClientRect();
  const x = spot.left + spot.width / 2 - area.left;
  const y = spot.top + spot.height / 2 - area.top;
  const far = Math.hypot(
    Math.max(x, area.width - x),
    Math.max(y, area.height - y),
  );
  flood.dataset.juice = juice;
  const flow = flood.animate(
    {
      clipPath: [
        `circle(0px at ${x}px ${y}px)`,
        `circle(${far}px at ${x}px ${y}px)`,
      ],
    },
    { duration: 650, easing: "cubic-bezier(.5,0,.2,1)", fill: "forwards" },
  );
  spread = flow;
  flow.finished.then(
    () => {
      tour.dataset.juice = juice;
      flow.cancel();
    },
    () => undefined,
  );
  scene.classList.remove("enter");
  scene.getBoundingClientRect();
  scene.classList.add("enter");
};

const list = document.createElement("ol");
scenes.forEach((scene, index) => {
  const item = document.createElement("li");
  const step = button(scene.dataset.name, () => go(index, step));
  step.dataset.step = "";
  item.append(step);
  list.append(item);
});
const back = button("Back", () => go(open - 1, back));
const next = button("Next", () => go(open + 1, next));
const finish = document.createElement("a");
finish.href = "#install";
finish.textContent = "Install Suco";
back.className = "btn line";
next.className = "btn dark";
finish.className = "btn dark";
course.append(list, back, next, finish);
tour.addEventListener("keydown", (event) => {
  const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!scenes[open + by] || event.target.closest("input, pre")) {
    return;
  }
  event.preventDefault();
  const step = list.children[open + by].firstChild;
  go(open + by, step);
  if (list.contains(event.target)) {
    step.focus({ preventScroll: true });
  }
});
tour.classList.add("live");
go(0);
