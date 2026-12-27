import { Effect, Schema } from "effect";
import { RequestFailed } from "suco/http";
import { makeAzureDevops } from "../_azure-devops/index.ts";
import { Fields, itemOf } from "../_azure-devops/work-items.ts";
import { FindAzureDevopsWorkItems } from "./contract.ts";

const { Array, Int, NullOr, optionalKey, String, Struct } = Schema;
const Found = Struct({
  asOf: String,
  // A query for links gives `workItemRelations`.
  workItems: optionalKey(Array(Struct({ id: Int }))),
});
const Details = Struct({
  value: Array(NullOr(Struct({ id: Int, fields: Fields }))),
});

export const FindAzureDevopsWorkItemsImplementation =
  FindAzureDevopsWorkItems.implement(
    Effect.map(makeAzureDevops, (connect) =>
      Effect.fn(function* ({ wiql, limit = 25 }, { secrets }) {
        const { ask, base } = yield* connect(secrets.AZURE_DEVOPS_TOKEN);
        // Without `$top`, the API ends at 20,000 and does not say so.
        const params = { $top: limit + 1 };
        const query = { query: wiql };
        const found = yield* ask("/_apis/wit/wiql", Found, params, query);
        if (found.workItems === undefined) {
          return yield* RequestFailed.make({
            host: base,
            reason:
              "This query finds links. Write FROM WorkItems, and not FROM WorkItemLinks",
          });
        }
        const ids = found.workItems.slice(0, limit).map(({ id }) => id);
        if (ids.length === 0) {
          return { items: [], unreadable: [], more: false };
        }
        const { value } = yield* ask("/_apis/wit/workitems", Details, {
          ids: ids.join(),
          fields: Object.keys(Fields.fields).join(),
          // A query can ask for an earlier day, so the details are from the same moment.
          asOf: found.asOf,
          // Otherwise one that nobody can read is an error for all.
          errorPolicy: "omit",
        });
        const items = ids.flatMap((id) =>
          value.flatMap((one) =>
            one?.id === id ? [itemOf(base, id, one.fields)] : [],
          ),
        );
        return {
          items,
          unreadable: ids.filter((id) => !items.some((one) => one.id === id)),
          more: found.workItems.length > limit,
        };
      }),
    ),
  );
