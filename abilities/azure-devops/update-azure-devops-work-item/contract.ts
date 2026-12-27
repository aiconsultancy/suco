import { Schema } from "effect";
import { Ability } from "suco";
import { RequestUncertain } from "suco/http";
import { AZURE_DEVOPS } from "../_azure-devops/index.ts";
import {
  AzureDevopsConflict,
  Markdown,
  WorkItem,
} from "../_azure-devops/work-items.ts";

const { NonEmptyString, optionalKey } = Schema;
const { state, assignee } = WorkItem.fields;

export class UpdateAzureDevopsWorkItem extends Ability(
  "update-azure-devops-work-item",
  {
    description:
      "Change the state of a work item of Azure DevOps (Azure Boards), assign it, add a comment, or all of this at once. If one of them is not possible, or somebody else changes the item at the same moment (then the error names /rev), nothing changes. Each call adds the comment again, so after RequestUncertain, read the item first. The assigned person, the one who made the item and those who follow it can get a mail.",
    effect: "writes",
    input: {
      id: Schema.Int.check(Schema.isGreaterThan(0)),
      state: optionalKey(
        NonEmptyString.annotate({
          description:
            "Such as Active or Done. Each type has its own, and the error names them",
        }),
      ),
      assignee: optionalKey(
        NonEmptyString.annotate({ description: "Email address or whole name" }),
      ),
      comment: optionalKey(Markdown),
    },
    output: {
      ...WorkItem.fields,
      before: Schema.Struct({ state, assignee }),
      changed: Schema.Boolean,
    },
    ...AZURE_DEVOPS,
    errors: [...AZURE_DEVOPS.errors, RequestUncertain, AzureDevopsConflict],
  },
) {}
