import { Effect, Schema } from "effect";
import { makeAzureDevops, maybe } from "../_azure-devops/index.ts";
import { Fields, itemOf, nameOf, Person } from "../_azure-devops/work-items.ts";
import { COMMENTS, LONGEST, ReadAzureDevopsWorkItem } from "./contract.ts";

const { Array, Json, Record, String, Struct } = Schema;
const Whole = Struct({
  fields: Schema.StructWithRest(
    Struct({ ...Fields.fields, "System.Description": maybe(String) }),
    [Record(String, Json)],
  ),
  relations: maybe(
    Array(
      Struct({
        rel: String,
        url: String,
        attributes: maybe(Struct({ name: maybe(String) })),
      }),
    ),
  ),
});
const Comments = Struct({
  continuationToken: maybe(String),
  comments: Array(
    Struct({ createdBy: maybe(Person), createdDate: String, text: String }),
  ),
});

const isPerson = Schema.is(Person);
const isLong = (value: unknown, longest: number) =>
  typeof value === "string" && value.length > longest;
const cut = (text: string, longest: number) =>
  text.slice(0, longest).toWellFormed();
/** The names of the fields that Azure DevOps itself has for a person. */
const OF_A_PERSON =
  /^(?:System|Microsoft\.VSTS)\..*(?:By|AssignedTo|AuthorizedAs)$/u;
const show = (name: string, value: Schema.Json) => {
  // In any other field, a text that looks like a person is what somebody wrote.
  const isName = typeof value === "object" || OF_A_PERSON.test(name);
  const plain = isName && isPerson(value) ? nameOf(value) : value;
  return typeof plain === "string" ? cut(plain, LONGEST.field) : plain;
};

export const ReadAzureDevopsWorkItemImplementation =
  ReadAzureDevopsWorkItem.implement(
    Effect.map(makeAzureDevops, (connect) =>
      Effect.fn(function* ({ id, next }, { secrets }) {
        const { ask, base } = yield* connect(secrets.AZURE_DEVOPS_TOKEN);
        const { fields, relations } = yield* ask(
          `/_apis/wit/workitems/${id}`,
          Whole,
          { $expand: "relations" },
        );
        const item = itemOf(base, id, fields);
        const { comments, continuationToken } = yield* ask(
          `/${encodeURIComponent(item.project)}/_apis/wit/workItems/${id}/comments`,
          Comments,
          {
            // There is no version of it without `preview`.
            "api-version": "6.0-preview.3",
            order: "desc",
            $top: COMMENTS,
            ...(next && { continuationToken: next }),
          },
        );
        const { "System.Description": description, ...others } = fields;
        return {
          ...item,
          description: cut(description ?? "", LONGEST.field),
          fields: Object.fromEntries(
            Object.entries(others).flatMap(([name, value]) =>
              // `WEF_` is for the boards.
              name in Fields.fields || name.startsWith("WEF_") || value == null
                ? []
                : [[name, show(name, value)]],
            ),
          ),
          truncated: Object.values(fields).some((value) =>
            isLong(value, LONGEST.field),
          ),
          links: (relations ?? []).map(({ rel, url, attributes }) => ({
            relation: rel,
            // In another organization, the number is that of another item.
            id: rel.includes(".Remote.")
              ? null
              : Number(/\/workItems\/(\d+)$/iu.exec(url)?.[1]) || null,
            name: attributes?.name ?? null,
            url,
          })),
          comments: comments.map((one) => ({
            author: nameOf(one.createdBy ?? "") || null,
            created: one.createdDate,
            text: cut(one.text, LONGEST.comment),
            truncated: isLong(one.text, LONGEST.comment),
          })),
          next: continuationToken || null,
        };
      }),
    ),
  );
