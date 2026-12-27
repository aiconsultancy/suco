import { Effect } from "effect";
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
import { UpdateAzureDevopsWorkItem } from "./contract.ts";

export const UpdateAzureDevopsWorkItemImplementation =
  UpdateAzureDevopsWorkItem.implement(
    Effect.map(makeAzureDevops, (connect) =>
      Effect.fn(function* ({ id, state, assignee, comment }, { secrets }) {
        const azure = yield* connect(secrets.AZURE_DEVOPS_TOKEN);
        const path = `/_apis/wit/workitems/${id}`;
        const old = yield* azure.ask(path, Item);
        const { type, project, ...before } = itemOf(azure.base, id, old.fields);

        const states = state ? yield* statesOf(azure, project, type) : [];
        const wanted = states.find(({ name }) => isSame(name, state ?? ""));
        if (state && !wanted) {
          return yield* AzureDevopsConflict.make({
            reason: `A ${type} cannot have the state ${state}. Possible: ${states.map(({ name }) => name).join(", ")}`,
          });
        }
        const patch = patchOf({
          "/fields/System.State":
            wanted?.name === before.state ? undefined : wanted?.name,
          "/fields/System.AssignedTo": assignee,
          "/fields/System.History": comment && htmlOf(comment),
        });
        // Azure DevOps refuses all of it if somebody has changed the item since then.
        const test = { op: "test", path: "/rev", value: old.rev };
        const now =
          patch.length === 0
            ? old
            : yield* azure.change("PATCH", path, [test, ...patch], Item);
        return {
          ...itemOf(azure.base, id, now.fields),
          before: { state: before.state, assignee: before.assignee },
          changed: now.rev !== old.rev,
        };
      }),
    ),
  );
