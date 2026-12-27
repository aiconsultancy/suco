import { Effect, Schema } from "effect";
import { makeAzureDevops } from "../_azure-devops/index.ts";
import {
  AzureDevopsConflict,
  htmlOf,
  isSame,
  Item,
  itemOf,
  patchOf,
  statesOf,
} from "../_azure-devops/work-items.ts";
import { EnsureAzureDevopsWorkItem } from "./contract.ts";

const { Array, Int, Struct } = Schema;
const ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const Found = Struct({ workItems: Array(Struct({ id: Int })) });

export const EnsureAzureDevopsWorkItemImplementation =
  EnsureAzureDevopsWorkItem.implement(
    Effect.map(makeAzureDevops, (connect) =>
      // greybeard: two calls at the same moment can both create the item, because Azure DevOps has no conditional create.
      Effect.fn(function* (
        { project, type = "Task", description, parent, ...input },
        { secrets },
      ) {
        const azure = yield* connect(secrets.AZURE_DEVOPS_TOKEN);
        const title = input.title.trim();
        const path = `/${encodeURIComponent(project)}/_apis/wit`;
        // After this, `type` is a name that Azure DevOps knows, and so cannot change the query.
        const open = (yield* statesOf(azure, project, type))
          .filter(({ category }) => !/^(?:Completed|Removed)$/u.test(category))
          .map(({ name }) => name);
        const quote = title.includes('"') ? "'" : '"';
        const query = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] = "${type}" AND [System.State] IN ("${open.join(`","`)}") AND [System.Title] = ${quote}${title}${quote}`;
        const { workItems } = yield* azure.ask(
          `${path}/wiql`,
          Found,
          { $top: 10 },
          { query },
        );
        if (workItems.length > 1) {
          return yield* AzureDevopsConflict.make({
            reason: `More than one open ${type} has this title: ${workItems.map(({ id }) => id).join(", ")}`,
          });
        }
        // The form of a bug shows this text, and not its description.
        const text = isSame(type, "Bug")
          ? "Microsoft.VSTS.TCM.ReproSteps"
          : "System.Description";
        const [hit] = workItems;
        const found = hit
          ? itemOf(
              azure.base,
              hit.id,
              (yield* azure.ask(`/_apis/wit/workitems/${hit.id}`, Item)).fields,
            )
          : undefined;
        // The query can be some seconds behind. The project can also be an ID, and then nobody knows its name here.
        if (
          found &&
          (isSame(found.project, project) || ID.test(project)) &&
          isSame(found.title, title) &&
          isSame(found.type, type) &&
          open.includes(found.state)
        ) {
          return { ...found, changed: false };
        }
        const { id, fields } = yield* azure.change(
          "POST",
          `${path}/workitems/$${encodeURIComponent(type)}`,
          patchOf({
            "/fields/System.Title": title,
            [`/fields/${text}`]: description && htmlOf(description),
            "/fields/System.AreaPath": input.area,
            "/fields/System.Tags": input.tags?.join("; "),
            "/relations/-": parent && {
              rel: "System.LinkTypes.Hierarchy-Reverse",
              url: `${azure.base}/_apis/wit/workItems/${parent}`,
            },
          }),
          Item,
        );
        return { ...itemOf(azure.base, id, fields), changed: true };
      }),
    ),
  );
