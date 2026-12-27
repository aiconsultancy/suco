import { Effect } from "effect";
import { inTime } from "../_spreadsheets/index.ts";
import { makeLoad } from "../_spreadsheets/load.ts";
import { ReadSpreadsheet } from "./contract.ts";

export const ReadSpreadsheetImplementation = ReadSpreadsheet.implement(
  Effect.map(makeLoad, (load) =>
    Effect.fn(
      function* ({ files }) {
        const { tables } = yield* load(files);
        return { tables };
      },
      Effect.scoped,
      inTime,
    ),
  ),
);
