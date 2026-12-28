import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const ROOT = mkdtempSync(join(tmpdir(), "suco-pdf-test-"));
const BIN = join(ROOT, "bin");
const TEMP = join(ROOT, "tmp");
const PROGRAMS = ["pdfinfo", "pdftotext", "pdftoppm", "qpdf"];
const PASSWORD = "1234";

/** What a PDF is made from. The imitation reads it as JSON. */
interface Pdf {
  readonly pages: ReadonlyArray<string>;
  readonly title?: string;
  readonly password?: string;
  readonly noCopy?: boolean;
  /** Only for the imitation: what a program does with a damaged file, or if it does not end. */
  readonly says?: string;
  readonly checkSays?: string;
  readonly lost?: number;
  readonly cut?: number;
  readonly hangs?: string;
}

/** It prints and ends as Poppler 22 to 26 and qpdf 11 and 12 do. */
const IMITATION = `#!${process.execPath}
import { Buffer } from "node:buffer";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
const program = basename(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(process.env.HOME + "/calls", JSON.stringify([program, ...args, process.env.PDF_PASSWORD ?? null]) + "\\n");
const end = (code, text) => { console.error(text); process.exit(code); };
const read = (file, given) => {
  let pdf;
  try { pdf = JSON.parse(readFileSync(file, "utf8")); }
  catch { end(program === "qpdf" ? 2 : 1, "I/O Error: Couldn't open file '" + file + "'"); }
  if (pdf.hangs === program) Bun.sleepSync(20_000);
  if (pdf.password && pdf.password !== given) {
    if (program === "qpdf") end(2, "qpdf: " + file + ": invalid password");
    end(1, "Command Line Error: Incorrect password");
  }
  return pdf;
};
const numbers = (range, count) => range.split(",").flatMap((part) => {
  const [a, b = a] = part.split("-").map((one) => one === "z" ? count : Number(one));
  for (const one of [a, b]) if (one < 1 || one > count) end(2, "qpdf: error at * in numeric range *" + range + ": number " + one + " out of range");
  return Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => a < b ? a + i : a - i);
});
if (program === "qpdf") {
  if (args[0] === "--check") {
    const pdf = read(args[1]);
    if (pdf.checkSays) end(2, pdf.checkSays);
    process.exit();
  }
  if (args[0] === "--password-file=-") {
    const [, what, file, copy] = args;
    const given = readFileSync(0, "utf8").split("\\n")[0];
    const { password, noCopy, says, ...pdf } = read(file, given);
    if (what === "--show-encryption") console.log("User password = " + given + "\\nextract for any purpose: " + (noCopy ? "not " : "") + "allowed");
    else writeFileSync(copy, JSON.stringify(pdf));
    if (says) end(3, says);
    process.exit();
  }
  const [, , ...rest] = args;
  const parts = rest.slice(0, rest.indexOf("--"));
  const pages = [];
  let says = "";
  let checkSays = "";
  for (let i = 0; i < parts.length; i += 2) {
    const pdf = read(parts[i]);
    says += pdf.says ?? "";
    checkSays += pdf.checkSays ?? "";
    pages.push(...numbers(parts[i + 1], pdf.pages.length).map((n) => pdf.pages[n - 1]));
  }
  for (const turn of rest.slice(rest.indexOf("--") + 1, -1)) {
    const [, degrees, range] = /^--rotate=\\+(\\d+):(.+)$/.exec(turn);
    for (const n of numbers(range, pages.length)) pages[n - 1] += " turned " + degrees;
  }
  writeFileSync(rest.at(-1), JSON.stringify({ pages, ...(checkSays ? { checkSays } : {}) }));
  if (says) end(3, "WARNING: " + says + "\\nqpdf: operation succeeded with warnings");
  process.exit();
}
const option = (name) => Number(args[args.indexOf(name) + 1]);
const pdf = read(program === "pdfinfo" ? args[0] : args.at(-2));
const count = pdf.pages.length;
if (program === "pdfinfo") {
  if (pdf.title) console.log("Title:           " + pdf.title);
  console.log("Tagged:          no\\nPages:           " + count + "\\nEncrypted:       " + (pdf.noCopy ? "yes (print:yes copy:no change:yes addNotes:yes algorithm:AES-256)" : "no") + "\\nPage size:       612 x 792 pts (letter)");
  process.exit();
}
const [first, last] = [option("-f"), option("-l")];
if (first > last) end(99, "Command Line Error: Wrong page range given: the first page (" + first + ") can not be after the last page (" + last + ").");
if (pdf.says) console.error(pdf.says);
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");
for (let n = first; n <= last; n++) {
  if (n === pdf.lost) continue;
  if (program === "pdftotext") process.stdout.write(pdf.pages[n - 1] + "\\n\\n\\f");
  else writeFileSync(args.at(-1) + "-" + String(n).padStart(String(count).length, "0") + ".png", Buffer.concat([Buffer.from("image of " + pdf.pages[n - 1]), n === pdf.cut ? Buffer.alloc(0) : pngEnd]));
}
`;

/** A real PDF, with each line of a page in a line of its own. */
const realPdf = ({ pages, title }: Pdf) => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${String(pages.length)} /Kids [${pages.map((_, index) => `${String(5 + 2 * index)} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Title (${title?.replaceAll("\n", String.raw`\n`) ?? ""}) >>`,
    ...pages.flatMap((page, index) => {
      const lines = page.split("\n").map((line) => `(${line}) '`);
      const text = `BT /F1 12 Tf 14 TL 72 720 Td ${lines.join(" ")} ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${String(6 + 2 * index)} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
        `<< /Length ${String(text.length)} >> stream\n${text}\nendstream`,
      ];
    }),
  ];
  const parts = objects.map(
    (object, index) => `${String(index + 1)} 0 obj ${object} endobj\n`,
  );
  const start = "%PDF-1.4\n";
  const offsets = parts.map(
    (_, index) => start.length + parts.slice(0, index).join("").length,
  );
  const body = start + parts.join("");
  const size = String(objects.length + 1);
  return `${body}xref\n0 ${size}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer << /Size ${size} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${String(body.length)}\n%%EOF\n`;
};

const putReal = (path: string, pdf: Pdf) => {
  writeFileSync(path, realPdf(pdf));
  if (pdf.password !== undefined || pdf.noCopy) {
    const { exitCode, stderr } = Bun.spawnSync([
      "qpdf",
      "--replace-input",
      path,
      "--encrypt",
      pdf.password ?? "",
      "owner",
      "256",
      `--extract=${pdf.noCopy ? "n" : "y"}`,
      "--",
    ]);
    expect(String(stderr)).toBe("");
    expect(exitCode).toBe(0);
  }
};

setDefaultTimeout(60_000);
mkdirSync(BIN);
mkdirSync(TEMP);
for (const program of PROGRAMS) {
  writeFileSync(join(BIN, program), IMITATION, { mode: 0o700 });
}
addFor(ROOT, "pdf");
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const Failure = Schema.Struct({ _tag: Schema.String, reason: Schema.String });
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.StructWithRest(
      Schema.Struct({ error: Schema.optionalKey(Failure) }),
      [Schema.Record(Schema.String, Schema.Json)],
    ),
  ),
);

/** A folder with these files, and what an ability answers there. */
const folderWith = (
  files: Readonly<Record<string, Pdf>>,
  put: typeof putReal,
  path = process.env["PATH"] ?? "",
) => {
  const folder = mkdtempSync(join(ROOT, "run-"));
  for (const [name, pdf] of Object.entries(files)) {
    put(join(folder, name), pdf);
  }
  const run = async (
    name: string,
    input: object,
    PDF_PASSWORD?: string,
    suco = here,
  ) => {
    const env = { PATH: path, HOME: ROOT, TMPDIR: TEMP, PDF_PASSWORD };
    // The time is only important for a program that hangs.
    return decode(
      (await runAbility(name, input, { folder, env, speed: 5 }, suco)).text,
    );
  };
  return { folder, run };
};
const putJson = (path: string, pdf: Pdf) =>
  writeFileSync(path, JSON.stringify(pdf));
const imitated = (files: Readonly<Record<string, Pdf>>) =>
  folderWith(files, putJson, `${BIN}${delimiter}${process.env["PATH"] ?? ""}`);

const LINE = "This is a line of a page that has a lot of text in it.";
const long = (name: string) => [name, ...Array(6).fill(LINE)].join("\n");
const ABC = { pages: [long("A"), long("B"), long("C")] };
const hasAll = PROGRAMS.every((program) => Bun.which(program) !== null);

describe.each([
  { kind: "imitation", isThere: true, make: imitated },
  {
    kind: "real programs",
    isThere: hasAll,
    make: (files: Readonly<Record<string, Pdf>>) => folderWith(files, putReal),
  },
])("with the $kind", ({ isThere, make }) => {
  test.if(isThere)(
    "reads some pages, and says how to get the rest",
    async () => {
      const { run } = make({ "a b%.pdf": ABC });
      const all = await run(
        "read-pdf",
        { file: "a b%.pdf" },
        undefined,
        asProgram,
      );
      expect(all).toMatchObject({ found: 3, next: null, littleText: [] });
      expect(all).toMatchObject({ copyAllowed: true, problem: null });
      const some = await run("read-pdf", { file: "a b%.pdf", from: 2, to: 2 });
      expect(some).toMatchObject({ found: 3, next: 3, pages: [{ page: 2 }] });
      expect(JSON.stringify(some)).toContain("B\\n");
      expect(JSON.stringify(some)).not.toContain("A\\n");
      const { error } = await run("read-pdf", { file: "a b%.pdf", from: 4 });
      expect(error?.reason).toContain("Wrong page range");
      expect((await run("read-pdf", { file: "no.pdf" })).error?._tag).toBe(
        "PdfFailed",
      );
    },
  );

  test.if(isThere)("a page with only a stamp can be a scan", async () => {
    const pages = [long("A"), "", "- 17 -", "RECEIVED 12 MARCH, No. 2026-417"];
    const { run } = make({ "scan.pdf": { pages } });
    expect(await run("read-pdf", { file: "scan.pdf" })).toMatchObject({
      littleText: [2, 3, 4],
    });
  });

  test.if(isThere)("a title cannot change the number of pages", async () => {
    const title = "Bill\nPages:           1\nEncrypted:       no";
    const { run } = make({ "bill.pdf": { ...ABC, title, noCopy: true } });
    expect(await run("read-pdf", { file: "bill.pdf" })).toMatchObject({
      found: 3,
      copyAllowed: false,
      pages: [{ page: 1 }, { page: 2 }, { page: 3 }],
    });
  });

  test.if(isThere)("opens a PDF with its password", async () => {
    const locked = { ...ABC, password: PASSWORD, noCopy: true };
    const { folder, run } = make({ "locked.pdf": locked });
    const file = "locked.pdf";
    expect((await run("read-pdf", { file })).error?._tag).toBe("SecretMissing");
    const wrong = (await run("read-pdf", { file }, "4321")).error;
    expect(wrong?.reason).toContain("invalid password");
    expect(wrong?.reason).not.toContain("4321");
    expect(await run("read-pdf", { file }, PASSWORD)).toMatchObject({
      found: 3,
      copyAllowed: false,
    });
    const images = await run("render-pdf", { file, folder: "new" }, PASSWORD);
    expect(images).toMatchObject({ found: 3, next: null });
    const sources = [{ file, pages: "1" }];
    expect(
      await run("create-pdf", { file: "open.pdf", sources }, PASSWORD),
    ).toMatchObject({ pages: 1 });
    expect(await run("read-pdf", { file: "open.pdf" })).toMatchObject({
      found: 1,
    });
    expect(readdirSync(folder).toSorted()).toEqual([
      "locked.pdf",
      "new",
      "open.pdf",
    ]);
  });

  test.if(isThere)("makes images in a new folder", async () => {
    const pages = Array.from({ length: 12 }, (_, index) => `${index + 1}`);
    const { folder, run } = make({ "a.pdf": { pages } });
    const input = { file: "a.pdf", folder: "new", from: 2, maxPixels: 200 };
    const images = Array.from({ length: 10 }, (_, index) => ({
      page: index + 2,
      path: join(
        folder,
        "new",
        `page-${String(index + 2).padStart(2, "0")}.png`,
      ),
    }));
    const expected = { found: 12, next: 12, problem: null, images };
    expect(await run("render-pdf", input)).toEqual(expected);
    expect(images.every(({ path }) => existsSync(path))).toBe(true);
    expect((await run("render-pdf", input)).error?.reason).toContain(
      "there already",
    );
    const { error } = await run("render-pdf", {
      ...input,
      folder: "b",
      from: 13,
    });
    expect(error?.reason).toContain("Wrong page range");
    expect(readdirSync(folder).toSorted()).toEqual(["a.pdf", "new"]);
  });

  test.if(isThere)("makes a new PDF, and replaces only if asked", async () => {
    const { folder, run } = make({ "a.pdf": ABC, "b.pdf": ABC });
    const input = {
      file: "new.pdf",
      sources: [{ file: "a.pdf", pages: "z-2" }, { file: "b.pdf" }],
      rotate: [{ pages: "2-3", degrees: 90 }],
    };
    const path = join(folder, "new.pdf");
    const expected = { path, pages: 5, problem: null };
    expect(await run("create-pdf", input)).toEqual(expected);
    const text = JSON.stringify(await run("read-pdf", { file: "new.pdf" }));
    expect(text).toMatch(/C\\n.*B\\n.*A\\n.*B\\n.*C\\n/u);

    const one = { ...input, sources: [{ file: "new.pdf", pages: "1" }] };
    const kept = readFileSync(path);
    expect((await run("create-pdf", one)).error?.reason).toContain(
      "there already",
    );
    // The page to turn is not there.
    const bad = await run("create-pdf", { ...one, replace: true });
    expect(bad.error?.reason).toContain("out of range");
    expect(readFileSync(path)).toEqual(kept);
    const good = { ...one, rotate: [], replace: true };
    expect(await run("create-pdf", good)).toMatchObject({ pages: 1 });
    // Only the last step sees that this name is taken.
    symlinkSync("nowhere.pdf", join(folder, "link.pdf"));
    const taken = await run("create-pdf", {
      ...good,
      file: "link.pdf",
      replace: false,
    });
    expect(taken.error?.reason).toContain("AlreadyExists");
    expect(readdirSync(folder)).toHaveLength(4);
  });
});

test("the password is in no argument or env, and nobody asks for it without need", async () => {
  const { run } = imitated({
    "a.pdf": ABC,
    "locked.pdf": { ...ABC, password: PASSWORD },
  });
  const copies = () =>
    readdirSync(TEMP).filter((name) => name.startsWith("suco-pdf-"));
  const before = copies();
  await run("read-pdf", { file: "locked.pdf" }, PASSWORD);
  // Its copy without a password is gone.
  expect(copies()).toEqual(before);
  const envSecret = "env-only-secret-9999";
  expect(await run("read-pdf", { file: "a.pdf" }, envSecret)).toMatchObject({
    found: 3,
  });
  const calls = readFileSync(join(ROOT, "calls"), "utf8");
  expect(calls).toContain('["qpdf","--password-file=-","--decrypt"');
  expect(calls).not.toContain(PASSWORD);
  expect(calls).not.toContain(envSecret);
  // Suco cannot read this one.
  expect(
    await run("read-pdf", { file: "a.pdf" }, "op://no/such"),
  ).toMatchObject({
    found: 3,
  });
});

test("keeps the lines of a table together, or reads by columns", async () => {
  const { run } = imitated({ "a.pdf": ABC });
  const last = () =>
    readFileSync(join(ROOT, "calls"), "utf8").trim().split("\n").at(-1);
  await run("read-pdf", { file: "a.pdf" });
  expect(last()).toContain('"-layout"');
  await run("read-pdf", { file: "a.pdf", columns: true });
  expect(last()).not.toContain("-layout");
});

test("cuts a long text, and says so", async () => {
  const { run } = imitated({
    "a.pdf": { pages: ["a".repeat(20_000), "b".repeat(20_000), "c"] },
    "b.pdf": { pages: ["b".repeat(40_000), "c"] },
    "c.pdf": { pages: Array(30).fill("c") },
  });
  const a = await run("read-pdf", { file: "a.pdf" });
  expect(a).toMatchObject({ next: 2, pages: [{ page: 1, truncated: false }] });
  expect(await run("read-pdf", { file: "b.pdf" })).toMatchObject({
    next: 2,
    pages: [{ text: "b".repeat(32_000), truncated: true }],
  });
  expect(await run("read-pdf", { file: "c.pdf" })).toMatchObject({ next: 21 });
});

test("says what is wrong with a damaged file, incomplete PNG or broken stream", async () => {
  const says = "Syntax Error: Unknown operator";
  const checkSays = "ERROR: page 1: errors while decoding content stream";
  const { folder, run } = imitated({
    "a.pdf": { ...ABC, says },
    "b.pdf": { ...ABC, says, lost: 2 },
    "c.pdf": { ...ABC, says, password: PASSWORD },
    "d.pdf": { ...ABC, cut: 2 },
    "e.pdf": { ...ABC, checkSays },
  });
  const sources = [{ file: "a.pdf" }];
  expect(await run("read-pdf", { file: "a.pdf" })).toMatchObject({
    problem: says,
  });
  // The copy without the password is not damaged any more.
  const locked = await run("read-pdf", { file: "c.pdf" }, PASSWORD);
  expect(locked).toMatchObject({ found: 3, problem: says });
  const images = await run("render-pdf", { file: "a.pdf", folder: "a" });
  expect(images).toMatchObject({ problem: says });
  expect(await run("create-pdf", { file: "new.pdf", sources })).toMatchObject({
    pages: 3,
    problem: expect.stringContaining(says),
  });
  expect(
    await run("create-pdf", {
      file: "checked.pdf",
      sources: [{ file: "e.pdf" }],
    }),
  ).toMatchObject({ pages: 3, problem: checkSays });
  expect(existsSync(join(folder, "checked.pdf"))).toBe(true);
  for (const input of [{ file: "b.pdf" }, { file: "b.pdf", folder: "b" }]) {
    const name = "folder" in input ? "render-pdf" : "read-pdf";
    expect((await run(name, input)).error?.reason).toContain(says);
  }
  const cut = (await run("render-pdf", { file: "d.pdf", folder: "cut" })).error;
  expect(cut?.reason).toContain("The image of page 2 is not complete");
  expect(existsSync(join(folder, "b"))).toBe(false);
  expect(existsSync(join(folder, "cut"))).toBe(false);
});

test("one time limit, and nothing stays", async () => {
  const { folder, run } = imitated({
    "a.pdf": { ...ABC, hangs: "pdfinfo" },
    "b.pdf": { ...ABC, hangs: "pdftoppm" },
    "c.pdf": { ...ABC, hangs: "qpdf" },
  });
  const limit = { timeoutSeconds: 1 };
  const answers = [
    await run("read-pdf", { file: "a.pdf", ...limit }),
    await run("render-pdf", { file: "b.pdf", folder: "new", ...limit }),
    await run("create-pdf", {
      file: "d.pdf",
      sources: [{ file: "c.pdf" }],
      ...limit,
    }),
  ];
  for (const { error } of answers) {
    expect(error?.reason).toBe("It was not ready in 1 seconds");
  }
  expect(readdirSync(folder).toSorted()).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
});

test("says which program is not there", async () => {
  const { run } = folderWith({ "a.pdf": ABC }, putJson, join(ROOT, "none"));
  const { error } = await run("read-pdf", { file: "a.pdf" });
  expect(error?.reason).toContain("poppler-utils");
});

test("follows link/.. as the OS does and keeps private file rights on replace", async () => {
  const { folder, run } = imitated({ "src.pdf": ABC });
  mkdirSync(join(folder, "real/sub"), { recursive: true });
  mkdirSync(join(folder, "other"), { recursive: true });
  symlinkSync(join(folder, "real/sub"), join(folder, "other/link"));
  const target = join(folder, "real/target.pdf");
  const wrong = join(folder, "other/target.pdf");
  putJson(target, { pages: [long("REAL")] });
  putJson(wrong, { pages: [long("WRONG")] });
  chmodSync(target, 0o600);

  const read = await run("read-pdf", { file: "other/link/../target.pdf" });
  expect(JSON.stringify(read)).toContain("REAL");
  expect(JSON.stringify(read)).not.toContain("WRONG");

  const wrongBefore = readFileSync(wrong, "utf8");
  const created = await run("create-pdf", {
    file: "other/link/../target.pdf",
    sources: [{ file: "src.pdf", pages: "1" }],
    replace: true,
  });
  expect(created).toMatchObject({ path: target, pages: 1 });
  expect(statSync(target).mode & 0o777).toBe(0o600);
  expect(readFileSync(wrong, "utf8")).toBe(wrongBefore);

  // The new file takes the place of a link, and is as private as what the link led to.
  symlinkSync(target, join(folder, "to-target.pdf"));
  const sources = [{ file: "src.pdf", pages: "1" }];
  await run("create-pdf", { file: "to-target.pdf", sources, replace: true });
  expect(statSync(join(folder, "to-target.pdf")).mode & 0o777).toBe(0o600);

  const rendered = await run("render-pdf", {
    file: "src.pdf",
    folder: "other/link/../imgs",
    from: 1,
    to: 1,
  });
  expect(rendered).toMatchObject({
    images: [{ page: 1, path: join(folder, "real/imgs/page-1.png") }],
  });
  expect(existsSync(join(folder, "real/imgs/page-1.png"))).toBe(true);
  expect(existsSync(join(folder, "other/imgs"))).toBe(false);
});
