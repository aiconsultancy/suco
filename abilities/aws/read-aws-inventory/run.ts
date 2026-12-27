import { Effect, Schema } from "effect";
import { inTime, makeConnect, Region } from "../_aws/index.ts";
import { ReadAwsInventory, Resources } from "./contract.ts";

/** How to list each kind. `aws` reads all pages, and leaves out all that has no name here. */
const LISTS = {
  "ec2 describe-instances":
    "Reservations[].Instances[].{id: InstanceId, name: Tags[?Key=='Name'].Value | [0], type: InstanceType, state: State.Name}",
  "lambda list-functions": "Functions[].{id: FunctionName, type: Runtime}",
  "rds describe-db-instances":
    "DBInstances[].{id: DBInstanceIdentifier, type: Engine, state: DBInstanceStatus}",
  "ecs list-clusters": "clusterArns[].{id: @}",
  "eks list-clusters": "clusters[].{id: @}",
  "elbv2 describe-load-balancers":
    "LoadBalancers[].{id: LoadBalancerName, type: Type, state: State.Code}",
  "s3api list-buckets": "Buckets[].{id: Name}",
};

export const ReadAwsInventoryImplementation = ReadAwsInventory.implement(
  Effect.map(makeConnect, (connect) =>
    Effect.fn(function* ({ profile, regions: given, limit = 20 }) {
      const home = given?.[0] ?? "us-east-1";
      const { account, ask } = yield* connect(profile, home);
      const regions =
        given ??
        (yield* ask({
          region: home,
          command: "ec2 describe-regions",
          query: "sort(Regions[].RegionName)",
          answer: Schema.NonEmptyArray(Region),
        }));
      const [all, unreadable] = yield* Effect.partition(
        regions.flatMap((region) =>
          Object.entries(LISTS).map(([command, list]) => ({
            region,
            command,
            list,
          })),
        ),
        ({ region, command, list }) => {
          const [service = ""] = command.split(" ");
          return ask({
            region,
            command,
            query: `${list} | {found: length(@), first: @[:${limit}]}`,
            answer: Resources,
            input: service === "s3api" ? { BucketRegion: region } : {},
          }).pipe(
            Effect.mapBoth({
              onSuccess: (resources) => ({
                region,
                service,
                ...resources,
                more: resources.found > limit,
              }),
              onFailure: ({ reason }) => ({
                region,
                service,
                // EC2 adds a long text in code to a refusal.
                reason: reason.slice(0, 300),
              }),
            }),
          );
        },
        { concurrency: 8 },
      );
      return {
        account,
        regions,
        resources: all.filter(({ found }) => found > 0),
        unreadable,
      };
    }, inTime),
  ),
);
