import { Array, Effect, Schema } from "effect";
import { askEach, findAccounts, inTime, makeAz } from "../_azure/index.ts";
import { Counts, ReadAzureInventory, Resources, Unused } from "./contract.ts";

const SEEN =
  "resourcecontainers | where type =~ 'microsoft.resources/subscriptions' | project id = subscriptionId | order by id asc";
const COUNTS =
  "resources | summarize found = count() by service = tolower(type), region = location | order by service asc, region asc";
/** A machine that is `stopped` costs money, and one that is `deallocated` does not. */
const RESOURCES = `resources
| extend service = tolower(type), region = location, power = tostring(split(tostring(properties.extended.instanceView.powerState.code), '/')[1])
| extend type = coalesce(tostring(properties.hardwareProfile.vmSize), tostring(sku.name), kind), state = coalesce(power, tostring(properties.powerState.code), tostring(properties.state), tostring(properties.status), tostring(properties.runningStatus))`;
const DETAILS = `${RESOURCES} | where service in ('microsoft.app/containerapps', 'microsoft.compute/virtualmachines', 'microsoft.containerservice/managedclusters', 'microsoft.dbformysql/flexibleservers', 'microsoft.dbforpostgresql/flexibleservers', 'microsoft.documentdb/databaseaccounts', 'microsoft.insights/components', 'microsoft.operationalinsights/workspaces', 'microsoft.sql/servers/databases', 'microsoft.storage/storageaccounts', 'microsoft.web/sites')
| project service, region, id, type, state | order by service asc, region asc, id asc`;
/** Site Recovery, Azure Backup and Kubernetes have disks that wait, and so has somebody who restores one. Only a static IPv4 address costs money, or its prefix does. */
const UNUSED = `${RESOURCES} | extend why = case(
service == 'microsoft.compute/disks' and properties.diskState =~ 'Unattached' and tostring(properties.creationData.createOption) !~ 'Restore' and not(strcat(name, ' ', tostring(tags)) matches regex '(?i)ms-asr-|asrseeddisk|asrreplica|asr-replicadisk|rsvaultbackup|kubernetes.io-created-for-pvc'), 'A disk without a machine',
service == 'microsoft.compute/virtualmachines' and power =~ 'stopped', 'A machine that is stopped, but not deallocated',
service == 'microsoft.network/publicipaddresses' and properties.publicIPAllocationMethod =~ 'Static' and properties.publicIPAddressVersion =~ 'IPv4' and isempty(tostring(properties.ipConfiguration.id)) and isempty(tostring(properties.natGateway.id)) and isempty(tostring(properties.publicIPPrefix.id)), 'An address that nothing uses',
service == 'microsoft.web/serverfarms' and toint(properties.numberOfSites) == 0 and tostring(sku.tier) !in~ ('Free', 'Shared', 'Dynamic', 'FlexConsumption'), 'A plan without an app',
'') | where isnotempty(why) | project why, id, type | order by id asc`;

const LIST =
  "--query={found: totalRecords, first: data, more: totalRecords > count || resultTruncated == 'true'}";
const Seen = Schema.Struct({
  first: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const UNSEEN =
  "Azure Resource Graph does not show it, as if it is disabled, you may read only a part of it, or the tenant has more than 1000";

export const ReadAzureInventoryImplementation = ReadAzureInventory.implement(
  Effect.map(makeAz, (az) =>
    Effect.fn(function* ({ subscriptions: wanted, limit = 100 }) {
      const accounts = yield* findAccounts(az, wanted);
      type Account = (typeof accounts)[number];
      const read = ({ id, tenantId }: Account) => {
        // `az` signs in to the tenant of the ID after the `#`, and does not send that part.
        const url = `--url=/providers/Microsoft.ResourceGraph/resources?api-version=2024-04-01#/subscriptions/${id}`;
        const near = accounts.filter((one) => one.tenantId === tenantId);
        const ask = <A>(list: Schema.Codec<A>, query: string, $top = 1000) =>
          az(list, ["rest", url, LIST], {
            query,
            subscriptions: near.map((one) => one.id),
            options: { $top },
          });
        return Effect.all(
          {
            tenant: Effect.succeed(tenantId),
            seen: ask(Seen, SEEN),
            counts: ask(Counts, COUNTS),
            resources: ask(Resources, DETAILS, limit),
            unused: ask(Unused, UNUSED, limit),
          },
          { concurrency: 4 },
        );
      };
      const tenants = Array.dedupeWith(
        accounts,
        (one, other) => one.tenantId === other.tenantId,
      );
      const { answers, unreadable } = yield* askEach(tenants, read);
      const seen = answers.flatMap((one) => one.seen.first.map(({ id }) => id));
      const reasonOf = ({ tenantId }: Account) =>
        unreadable.find((one) => one.tenantId === tenantId)?.reason ?? UNSEEN;
      return {
        subscriptions: accounts.filter(({ id }) => seen.includes(id)),
        unreadable: accounts
          .filter(({ id }) => !seen.includes(id))
          .map((one) => ({ ...one, reason: reasonOf(one) })),
        tenants: answers,
      };
    }, inTime),
  ),
);
