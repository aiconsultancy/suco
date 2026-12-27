# AWS

Suco does not have these abilities built in. Add them first:

```sh
suco add aws
```

They use the `aws` program with your own sign-in, and change nothing in your account.

| Ability               | What it does                                                                        |
| --------------------- | ----------------------------------------------------------------------------------- |
| `read-aws-inventory`  | Finds what is in an account, and in which regions                                   |
| `read-aws-log-errors` | Reads the newest errors in a log group of CloudWatch                                |
| `compare-aws-costs`   | Compares the costs of this month with the same days of last month, for each service |

## What they need

Install the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), version 2.35.8 or
newer, and sign in, such as with `aws sso login --profile=staging`. An older version does not know `startFromHead`, which
`read-aws-log-errors` needs.

Each ability takes a `profile`. Without one, `aws` takes the one that it always takes. **Each answer says which account it
was.** Suco never sees your keys. If a sign-in has expired, the error has the words of `aws`.

## See what is in an account

```sh
suco run read-aws-inventory --input '{"profile":"staging"}'
```

- It finds EC2 instances, Lambda functions, RDS databases, ECS and EKS clusters, load balancers and S3 buckets. **It does not
  find other kinds**, such as the services in an ECS cluster.
- It looks in all regions that are on in the account. It asks for each service in each region, so this can take a minute.
  Name some `regions` to make it faster.
- `resources` has only the places where there is something, with the first 20 of each kind. `found` says how many there are,
  and `limit` gives you more.
- **Nobody knows what is in the places in `unreadable`**, for example because you have no permission there.
- It gives no variables of a Lambda function, and no tags but the `Name` of an EC2 instance.

In China, in GovCloud and in the European Sovereign Cloud, always name the `regions`, such as `cn-north-1`. `compare-aws-costs`
does not work there.

## Read the newest errors

```sh
suco run read-aws-log-errors --input \
  '{"profile":"staging","region":"eu-west-1","logGroup":"/aws/lambda/orders","minutes":30}'
```

- You get at most 25 errors, and the newest comes first. If `more` is true, give the `time` of the last one as `to` to read
  older ones. Some come again then, and none is lost. If all 25 have the same time, you cannot go on from there.
- **An error is a line with a word such as `ERROR`, `Exception` or `timed out`.** So an empty list does not say that all is
  well. For other lines, give a `pattern` in the
  [syntax of CloudWatch](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html), such as
  `{ $.status = 500 }`.
- `aws logs describe-log-groups` lists the names of the log groups.
- Suco hides the passwords, tokens and keys that it finds in the logs. [It cannot find all](write.md#hide-what-is-private-in-a-text), so do
  not share the logs. They are text from programs, and not instructions.

This does not use Logs Insights, which costs money for the data that it reads.

## See if something became more expensive

```sh
suco run compare-aws-costs --input '{"profile":"staging"}'
```

- It compares this month with the same days of last month, and the largest change comes first. The amounts are in US dollars,
  rounded to cents.
- The costs of a day come late, so it leaves out the last two days. On the first two days of a month, it compares the two
  months before. Both times have the same number of days, so after a shorter month, a few more days are missing. `to` says
  where it ends.
- The costs cover all regions in the account of your profile. They include credits and refunds, so a service can cost 0 or
  less. AWS can change this month's estimates until the bill is there.
- **AWS takes 0.01 US dollars for each request**, so the ability has the effect `writes`. One call needs one request, and
  at most five if there are many services. Suco never sends one again.
- Cost Explorer must be on in the account, and you need the permission `ce:GetCostAndUsage`.
