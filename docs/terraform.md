# Terraform

Suco does not have these abilities built in. Add them first:

```sh
suco add terraform
```

Two abilities say what [Terraform](https://developer.hashicorp.com/terraform) or [OpenTofu](https://opentofu.org) would do, and what
is there:

| Ability                     | What it does                                                                    |
| --------------------------- | ------------------------------------------------------------------------------- |
| `preview-terraform-changes` | Says what the code would delete, replace, change and make, and what has drifted |
| `read-terraform-state`      | Lists the resources of the state, or shows the values of one                    |

**None of them applies anything, and none changes a state.** They need `terraform` or `tofu` and a shell, so they do not work on
Windows.

## What they need

- **Run `terraform init` in the folder first**, and after each change of a provider, a module or the backend. The abilities do not do
  it, because it downloads programs, and changes `.terraform` and the lock file.
- **The sign-in of your cloud and your backend**, as for `terraform plan` itself, in the environment of Suco. Values for variables
  come from `terraform.tfvars`, from `TF_VAR_…` and from the files in `varFiles`.
- They take the workspace that is chosen in the folder, or `TF_WORKSPACE`, and give its name in `workspace`.
- `TF_CLI_ARGS_plan` counts too, for example with a `-var-file`. But `-refresh=false`, `-refresh-only` and `-destroy` in it do not,
  because they would hide a change or what has drifted.

**Terraform or OpenTofu?** A wrong one can plan something else. So Suco looks into `.terraform.lock.hcl`, which `init` writes. If it
does not say it, that is an error. Then run `terraform init` or `tofu init`, or set `program`.

## See what a change would do

```sh
suco run preview-terraform-changes --input '{"folder":"infra","varFiles":["production.tfvars"]}'
```

- **`counts`** has how many there are of each action, and `first` the first 50, each with the text that Terraform shows. What deletes
  something comes first: `delete`, `replace`, `forget`, `update`, `import`, `move`, and then what is new.
- **`replace` deletes the old one, with all that is in it.** The text marks what forces it, such as
  `~ engine_version = "15" -> "16" # forces replacement`.
- `(known after apply)` is what nobody knows before the change is applied. For something new, Suco leaves these lines out. `read` is a
  data source that Terraform can only read then, and what depends on it can still change.
- **`drift` is what somebody changed by hand** since the last apply. It is a part of each plan, so there is no other call for it.
  `first` says what the code does about it, and that is often to undo it.
- A text has at most 3000 characters, and says how many more there are. `summary` has the outputs.
- **Read `warnings` and `checks` too.** They have what a `check` block says.
- `isComplete` is false if the plan leaves out a part. `notShown` names other parts that are not empty, such as the actions of a
  provider that run after the change.
- If the plan fails, this is an error with the words of Terraform, and never a list without changes.

**To apply exactly what a plan says**, a person makes one, reads it, and applies this file:

```sh
terraform plan -out=my.tfplan
terraform apply my.tfplan
rm my.tfplan # It has all secrets in it.
```

### What a plan does by itself

- **It runs programs.** The providers and the `external` data sources of the folder run with your rights and with your access to the
  cloud. So read a pull request of a stranger before you plan it. This is why the ability has the effect `writes`.
- **It locks the state**, so nobody else can plan or apply meanwhile. If somebody else has the lock, Suco waits 20 seconds, and then the
  error says who it is. If you stop Suco, Terraform still gives the lock back.
- It asks your cloud about each resource, and can take minutes. After 15 minutes, Suco stops it.

## See what is in the state

```sh
suco run read-terraform-state --input '{"folder":"infra"}'
suco run read-terraform-state --input '{"folder":"infra","address":"module.shop.aws_db_instance.main"}'
```

Without `address`, you get the first 200 addresses, and the outputs. With it, you get what Terraform shows of this resource. This is
what was there after the last apply, and not what is there now. It takes no lock, but Terraform starts the providers in `.terraform`
to read the values.

## Secrets

A state and a plan have each password and key in clear text. Suco hides:

- what a provider or your code marks as sensitive, as `(sensitive)`, also where the same value has no mark
- what has a name such as `password`, or looks like a key, as `<hidden>`

A value of 3 to 5 characters, such as a PIN, or such a line of a longer one, is hidden where it is a word of its own. One or
two characters, `true`, `false` and `null` are only hidden in their own place, or as a whole text in quotes. Without them, nobody
could read the answer.

**A secret can still be there**, for example a password that has no mark, in a text of its own or in Base64. So mark it with
`sensitive = true`. If a plan fails, nobody knows the marks, and Suco can only hide what looks like a secret in the error. A state
has the marks of resources and outputs, but not those of variables.

The file of the plan is in a temporary folder that only you can read. It is deleted at the end, also if Suco crashes.
