import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { Effect, FileSystem, Schema } from "effect";
import {
  failed,
  GithubUncertain,
  makeRead,
  makeWrite,
} from "../_github/index.ts";
import { AddPullRequestEvidence, type Item } from "./contract.ts";

const LONGEST = 65_536;
const LARGEST = 10 * 1024 * 1024;
/** The address of an uploaded picture is not longer. */
const ADDRESS = 100;
const UPLOADED = String.raw`https://github\.com/user-attachments/assets/[\w-]+`;
const { NullOr, Struct } = Schema;
const Pull = Schema.fromJsonString(
  Struct({
    html_url: Schema.String,
    body: NullOr(Schema.String),
    head: Struct({ sha: Schema.String }),
    base: Struct({ repo: Struct({ private: Schema.Boolean }) }),
  }),
);

/** Both have a hash of the evidence, so what somebody writes about them is no section. */
const MARK = /<!-- \/?suco-evidence [0-9a-f]{64} -->/gu;
const SECTION =
  /<!-- suco-evidence ([0-9a-f]{64}) -->.*<!-- \/suco-evidence \1 -->/su;

/** If a block of code or a comment has no end, it also takes what comes after it. */
const isOpen = ({ markdown = "" }: Pick<typeof Item.Type, "markdown">) =>
  !Bun.markdown.html(`${markdown}\n\n# end`).endsWith("<h1>end</h1>\n");

/** The website changes the ends of the lines. */
const plain = (text: string) => text.replaceAll("\r\n", "\n");

const startOf = (title: string) =>
  `![${title.replaceAll(/[[\]\\]/gu, String.raw`\$&`)}](`;

export const AddPullRequestEvidenceImplementation =
  AddPullRequestEvidence.implement(
    Effect.gen(function* () {
      const read = yield* makeRead;
      const write = yield* makeWrite;
      const fs = yield* FileSystem.FileSystem;

      // greybeard: GitHub has no edit with a condition, so what somebody else changes at the same moment is lost.
      return Effect.fn(
        function* ({ repository, number, commit, items }) {
          const place = `repos/${repository}/pulls/${number}`;
          const look = read(["api", place], Pull);
          const { html_url: url, head, base, ...pull } = yield* look;
          const answer = { url, isPublic: !base.repo.private };
          const before = pull.body ?? "";
          /**
           * Not the name that it has here, because this one can become public. And `gh` replaces it everywhere in
           * the text, so it must be one that nobody else has.
           */
          const nameOf = (file: string, index: number) =>
            `evidence-${head.sha}-${index + 1}${extname(file)}`;
          const textOf = (
            { title, markdown, file }: typeof Item.Type,
            index: number,
          ) =>
            [
              `### ${title}`,
              ...(markdown === undefined ? [] : [markdown]),
              ...(file === undefined
                ? []
                : [`${startOf(title)}./${nameOf(file, index)})`]),
            ].join("\n\n");

          const pictures = yield* Effect.forEach(
            items.flatMap(({ title, file }, index) =>
              file === undefined
                ? []
                : [{ title, file, name: nameOf(file, index), item: index + 1 }],
            ),
            (one) =>
              fs.stat(one.file).pipe(
                // To read a device or a pipe can take for ever.
                Effect.filterOrFail(
                  ({ type, size }) =>
                    type === "File" && Number(size) <= LARGEST,
                  () => ({
                    message: `${one.file} is no file of at most 10 MB`,
                  }),
                ),
                Effect.andThen(fs.readFile(one.file)),
                Effect.mapBoth({
                  onSuccess: (bytes) => ({ ...one, bytes }),
                  onFailure: ({ message }) =>
                    failed(`Item ${one.item}, ${one.title}: ${message}`),
                }),
              ),
          );
          const content = [
            "## Evidence",
            `Commit: ${head.sha}`,
            ...items.map(textOf),
          ].join("\n\n");
          const hash = createHash("sha256").update(content);
          for (const { bytes } of pictures) {
            hash.update(bytes);
          }
          const id = hash.digest("hex");
          const section = `<!-- suco-evidence ${id} -->\n${content}\n\n<!-- /suco-evidence ${id} -->`;
          // Only in the place of a picture of ours, `gh` puts an address.
          const uploaded = pictures.reduce(
            (all, { title, name }) =>
              all.replace(
                RegExp.escape(`${startOf(title)}./${name})`),
                () => String.raw`${RegExp.escape(startOf(title))}${UPLOADED}\)`,
              ),
            RegExp.escape(plain(section)),
          );
          const isThere = (text: string) =>
            new RegExp(uploaded, "u").test(plain(text));

          const [old] = SECTION.exec(before) ?? [];
          const marks = `${before}${content}`.match(MARK) ?? [];
          const text =
            old === undefined
              ? [before, section].filter(Boolean).join("\n\n")
              : before.replace(old, () => section);
          const above = text.slice(0, text.indexOf(section));
          const open = [
            { title: "the text above the evidence", markdown: above },
            ...items,
          ].find(isOpen);
          const problem = [
            !head.sha.startsWith(commit.toLowerCase()) &&
              `The newest commit is ${head.sha}, and not ${commit}`,
            open && `A block of code or a comment has no end in: ${open.title}`,
            marks.length !== (old === undefined ? 0 : 2) &&
              "There are marks of Suco that are not around one section: <!-- suco-evidence … -->",
            Array.from(text).length + pictures.length * ADDRESS > LONGEST &&
              `The text would have more than ${LONGEST} characters`,
          ].find(Boolean);
          if (problem) {
            return yield* failed(problem);
          }
          if (isThere(before)) {
            return { ...answer, changed: false };
          }

          const folder = yield* fs.makeTempDirectoryScoped();
          yield* fs.writeFileString(join(folder, "text.md"), text);
          for (const { name, bytes } of pictures) {
            yield* fs.writeFile(join(folder, name), bytes);
          }
          const inWords = (reason: string) =>
            pictures.reduce(
              (all, { name, file }) => all.replaceAll(`./${name}`, () => file),
              reason,
            );
          const said = yield* write(
            [
              "pr",
              "edit",
              String(number),
              `--repo=${repository}`,
              "--body-file=text.md",
              ...pictures.map(({ name }) => `--attach=./${name}`),
            ],
            Schema.String,
            // Before 2.103, `gh` looks for the pictures of a text only in the folder where it runs.
            { seconds: 300, folder },
          ).pipe(
            Effect.catchTags({
              GithubFailed: ({ reason }) => failed(inWords(reason)),
              GithubUncertain: ({ reason }) => Effect.succeed(inWords(reason)),
            }),
          );
          // If a picture did not come through, `gh` saves the text with the others.
          const now = yield* look.pipe(
            Effect.match({
              onFailure: ({ reason }) =>
                `Suco could not look at the text after that: ${reason}`,
              onSuccess: ({ body }) => {
                if (isThere(body ?? "")) {
                  return "";
                }
                return body === pull.body
                  ? "The text is as it was before"
                  : "The text has changed, but the evidence in it is not complete";
              },
            }),
          );
          return now === ""
            ? { ...answer, changed: true }
            : yield* GithubUncertain.make({
                reason: `${now}. gh said: ${said}`,
              });
        },
        Effect.scoped,
        Effect.catchTag("PlatformError", ({ message }) => failed(message)),
      );
    }),
  );
