import { Effect, Schema } from "effect";
import { Fields, FIELDS, makeJira } from "../_atlassian/index.ts";
import { COMMENTS, LONGEST, ReadJiraIssue } from "./contract.ts";

const { Array, NullOr, optionalKey, String, Struct } = Schema;
const Linked = optionalKey(
  Struct({ key: String, fields: Struct({ summary: String }) }),
);
const Whole = Struct({
  key: String,
  fields: Struct({
    ...Fields.fields,
    description: optionalKey(NullOr(String)),
    issuelinks: optionalKey(
      Array(
        Struct({
          type: Struct({ inward: String, outward: String }),
          inwardIssue: Linked,
          outwardIssue: Linked,
        }),
      ),
    ),
  }),
});
const Comments = Struct({
  total: Schema.Int,
  comments: Array(
    Struct({
      author: optionalKey(NullOr(Struct({ displayName: String }))),
      created: String,
      body: String,
    }),
  ),
});

const cut = (text: string, longest: number) => ({
  text: text.slice(0, longest),
  truncated: text.length > longest,
});

export const ReadJiraIssueImplementation = ReadJiraIssue.implement(
  Effect.map(makeJira, (connect) =>
    Effect.fn(function* ({ key, skipComments = 0 }, { secrets }) {
      const { get, issueOf } = yield* connect(secrets.ATLASSIAN_API_TOKEN);
      const path = `/rest/api/2/issue/${key}`;
      const [issue, { comments, total }] = yield* Effect.all(
        [
          get(path, Whole, { fields: `${FIELDS},description,issuelinks` }),
          get(`${path}/comment`, Comments, {
            orderBy: "-created",
            startAt: skipComments,
            maxResults: COMMENTS,
          }),
        ],
        { concurrency: 2 },
      );
      const { description, issuelinks = [] } = issue.fields;
      const { text, truncated } = cut(description ?? "", LONGEST.description);
      return {
        ...issueOf(issue.key, issue.fields),
        description: text,
        truncated,
        links: issuelinks.flatMap(({ type, inwardIssue, outwardIssue }) =>
          [
            { relation: type.inward, issue: inwardIssue },
            { relation: type.outward, issue: outwardIssue },
          ].flatMap(({ relation, issue: other }) =>
            other === undefined
              ? []
              : [{ relation, key: other.key, summary: other.fields.summary }],
          ),
        ),
        comments: comments.map((one) => ({
          author: one.author?.displayName ?? null,
          created: one.created,
          ...cut(one.body, LONGEST.comment),
        })),
        // A page can have less than somebody asked for.
        moreComments: skipComments + comments.length < total,
      };
    }),
  ),
);
