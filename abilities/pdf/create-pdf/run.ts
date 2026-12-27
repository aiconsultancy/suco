import { Effect, FileSystem } from "effect";
import { makePdf, problemIn } from "../_pdf/index.ts";
import { CreatePdf } from "./contract.ts";

export const CreatePdfImplementation = CreatePdf.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const pdf = yield* makePdf;

    return (input, { secrets }) => {
      const { sources, rotate = [], replace, timeoutSeconds } = input;
      const make = Effect.fnUntraced(function* (draft: string, path: string) {
        const parts = yield* Effect.forEach(
          sources,
          ({ file, pages = "1-z" }) =>
            Effect.map(pdf.open(file, secrets), (one) => ({ ...one, pages })),
        );
        const { stderr } = yield* pdf.run("qpdf", [
          "--empty",
          "--pages",
          ...parts.flatMap((part) => [part.path, part.pages]),
          "--",
          ...rotate.map(
            ({ pages, degrees }) => `--rotate=+${String(degrees)}:${pages}`,
          ),
          draft,
        ]);
        const { found } = yield* pdf.look(draft);
        // `qpdf` copies broken streams without reading them, so check the result too.
        const check = yield* pdf.run("qpdf", ["--check", draft], {}, [0, 2, 3]);
        const said = parts.map((part) => part.said).join("");
        const problem = problemIn(said + stderr + check.stderr);
        return { path, pages: found, problem };
      });
      // Only `link` fails if there is a file now.
      const finish = replace ? fs.rename : fs.link;
      return pdf.write(input.file, make, finish, timeoutSeconds, replace);
    };
  }),
);
