import { Schema } from "effect";
import { Ability } from "suco";
import { AzureFailed, LOOKED, WHERE } from "../_azure/index.ts";

const { Array, Int, NullOr, optionalKey, String, Struct } = Schema;
const listOf = <A extends Schema.Struct.Fields>(row: A) =>
  Struct({ found: Int, first: Array(Struct(row)), more: Schema.Boolean });
const PLACE = { service: String, region: String };
export const Counts = listOf({ ...PLACE, found: Int });
export const Resources = listOf({
  ...PLACE,
  id: String,
  type: NullOr(String),
  state: NullOr(String),
});
export const Unused = listOf({ why: String, id: String, type: NullOr(String) });

export class ReadAzureInventory extends Ability("read-azure-inventory", {
  description:
    "What is in these Azure subscriptions, in which regions, what runs, and what costs money for nothing? `counts` has all kinds that Azure Resource Graph knows. `resources` has only virtual machines with their power state, web and function apps, container apps, databases, Kubernetes clusters, storage accounts, and what `read-azure-log-errors` can read. `unused` has only disks without a machine, static addresses and paid App Service plans that nothing uses, and machines that are stopped but not deallocated. It leaves out disks of Azure Backup, Site Recovery and Kubernetes. A disk can have the only copy of something, so ask before you delete one.",
  effect: "reads",
  input: {
    ...WHERE,
    limit: optionalKey(
      Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
        description: "For `resources` and `unused`. Default: 100",
      }),
    ),
  },
  output: {
    ...LOOKED,
    tenants: Array(
      Struct({
        tenant: String,
        counts: Counts,
        resources: Resources,
        unused: Unused,
      }),
    ),
  },
  errors: [AzureFailed],
}) {}
