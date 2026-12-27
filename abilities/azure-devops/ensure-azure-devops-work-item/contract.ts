import { Schema } from "effect";
import { Ability } from "suco";
import { RequestUncertain } from "suco/http";
import { AZURE_DEVOPS, Project } from "../_azure-devops/index.ts";
import {
  AzureDevopsConflict,
  Markdown,
  WorkItem,
} from "../_azure-devops/work-items.ts";

const { NonEmptyString, optionalKey, String } = Schema;

export class EnsureAzureDevopsWorkItem extends Ability(
  "ensure-azure-devops-work-item",
  {
    description:
      "Return the open work item of Azure DevOps (Azure Boards) with this title and type in a project, or create it if there is none. Capital letters do not matter. It changes nothing in one that is there, and creates nothing if more than one has the title. Azure DevOps can need a moment to find a new one, so do not call it two times in a row. After RequestUncertain, wait a minute and call it again: it finds what was made, if nobody has closed it since then.",
    effect: "writes",
    input: {
      project: Project,
      // In a query, the title is between two of these, and there is no sign to keep one in it.
      title: String.check(
        Schema.isPattern(
          /^(?=.*\S)(?!.*'.*"|.*".*')[^\p{Cc}\p{Zl}\p{Zp}]{1,255}$/u,
        ),
      ).annotate({
        description: "One line. It can have ' or \", but not both",
      }),
      type: optionalKey(
        NonEmptyString.annotate({ description: "Such as Bug. Default: Task" }),
      ),
      description: optionalKey(Markdown),
      area: optionalKey(
        NonEmptyString.annotate({ description: "Whole path: Shop\\Payments" }),
      ),
      tags: optionalKey(
        Schema.Array(String.check(Schema.isPattern(/^[^,;]+$/u))),
      ),
      parent: optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    },
    output: { ...WorkItem.fields, changed: Schema.Boolean },
    ...AZURE_DEVOPS,
    errors: [...AZURE_DEVOPS.errors, RequestUncertain, AzureDevopsConflict],
  },
) {}
