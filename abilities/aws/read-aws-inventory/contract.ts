import { Schema } from "effect";
import { Ability } from "suco";
import { AwsFailed, PROFILE, Region } from "../_aws/index.ts";

const { Array, Int, NullOr, optionalKey, String, Struct } = Schema;
const detail = optionalKey(NullOr(String));

export const Resources = Struct({
  found: Int,
  first: Array(
    Struct({ id: String, name: detail, type: detail, state: detail }),
  ),
});

export class ReadAwsInventory extends Ability("read-aws-inventory", {
  description:
    "What is in this AWS account, and in which regions? Finds EC2 instances, Lambda functions, RDS databases, ECS and EKS clusters, load balancers and S3 buckets, and no other kinds. It looks in all regions that are on, which can take a minute.",
  effect: "reads",
  input: {
    ...PROFILE,
    regions: optionalKey(
      Schema.NonEmptyArray(Region).annotate({
        description: "Default: all that are on in the account",
      }),
    ),
    limit: optionalKey(
      Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
        description: "For each service in each region. Default: 20",
      }),
    ),
  },
  output: {
    account: String,
    regions: Array(String).annotate({ description: "Where it looked" }),
    resources: Array(
      Struct({
        region: String,
        service: String,
        ...Resources.fields,
        more: Schema.Boolean,
      }),
    ).annotate({ description: "Only where there is something" }),
    unreadable: Array(
      Struct({ region: String, service: String, reason: String }),
    ).annotate({ description: "Nobody knows what is there, and why" }),
  },
  errors: [AwsFailed],
}) {}
