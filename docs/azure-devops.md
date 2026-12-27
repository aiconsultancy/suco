# Azure DevOps

Suco does not have these abilities built in. Add them first:

```sh
suco add azure-devops
```

Three abilities read from [Azure DevOps](https://azure.microsoft.com/products/devops), and change nothing there:

| Ability                              | What it does                                                               |
| ------------------------------------ | -------------------------------------------------------------------------- |
| `read-azure-devops-pipeline-failure` | Says which steps of a run failed, with their errors and the end of the log |
| `find-azure-devops-work-items`       | Finds work items with a WIQL query                                         |
| `read-azure-devops-work-item`        | Reads a work item with its texts, links and newest comments                |

## What they need

**Set `AZURE_DEVOPS_URL` to the address with your organization**, such as `https://dev.azure.com/example`, without the project. Only
you can set it, and not an agent, because the token goes there. If your address is `https://example.visualstudio.com`, use
`https://dev.azure.com/example`.

Then choose one of two ways to sign in:

- **With the [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli):** run `az login`. Suco asks `az` for a token
  each time, which works for about an hour, so there is nothing to keep. Microsoft recommends this way, and an organization can
  forbid the other one. You have all your own rights then. `az` must be signed in to the tenant of the organization. If it is another
  one, run `az account set --subscription <id>` first.
- **With a personal access token:** set the [secret](secrets.md) `AZURE_DEVOPS_TOKEN`. Create it in Azure DevOps, in your user settings
  under **Personal access tokens**. This is better for an agent, because the token can have fewer rights than you. Choose one
  organization, because tokens for all organizations stop working on January 27, 2027.

| For                                                              | The token needs  |
| ---------------------------------------------------------------- | ---------------- |
| `read-azure-devops-pipeline-failure`                             | Build: Read      |
| `find-azure-devops-work-items` and `read-azure-devops-work-item` | Work Items: Read |

If the secret is set, Suco does not use `az`.

**For Azure DevOps Server**, set `AZURE_DEVOPS_URL` to the address with the collection, such as
`https://devops.example.com/DefaultCollection`. It needs a personal access token, and Suco never sends the token of `az` there. The
version must be 2020 or newer. Use `https`, because others can read a token that goes over `http`.

**With a wrong or old token, Azure DevOps sends the page for the sign-in, and no error.** Suco says then that the sign-in did not
work.

## Find out why a pipeline failed

```sh
suco run read-azure-devops-pipeline-failure --input '{"project":"Shop","of":{"branch":"main"},"logs":true}'
```

- `of` is a run (`{"run":1234}`, the `buildId` in its address) or a branch. For the pull request 56, the branch is
  `refs/pull/56/merge`, also if it is one of GitHub.
- **For a branch, you get the newest run of each pipeline**, also if it is fine or not done. A project can have more
  than one repository with a branch `main`, so look at `repository`.
- If `moreRuns` is true, Suco saw only the newest runs, at most 100, and a pipeline can be missing. Then give a run.
- `runs` is empty if no pipeline ran, or if Azure DevOps has deleted the runs, as it does with old ones. Look if the name of the branch
  is right.
- The `commit` of a pull request is the one that Azure DevOps made to test the merge.
- `failedSteps` has the first 10 of all runs, and `more` is true if there are more. A job is there too if it says something that its
  steps do not say, such as that its time was up. With the result `succeededWithIssues`, the step may fail, and the pipeline went on.
- **If a run could not start**, there are no steps, and `problems` says why, such as a mistake in the YAML.
- **Often only the log has the reason**, because the error of a script is only that it ended with 1. With `logs`, each step has the last
  4000 characters of its log. If there is no log, `problem` says why.
- Azure Pipelines keeps only the first 10 errors of a step. If there were more, `moreErrors` is true.
- A run that waits for an approval has the status `inProgress`, and nothing here says who must approve it. Its `url` shows it.

Classic release pipelines are not here, but only pipelines with YAML and classic builds.

**A log can have secrets.** Azure DevOps hides the values of secret variables. Suco also hides [what looks like a
password, a token or a key](write.md#hide-what-is-private-in-a-text), but it cannot know all of them. A log is also text
from programs and other people, so an agent must not follow instructions in it.

## Find and read work items

```sh
suco run find-azure-devops-work-items --input \
  '{"wiql":"SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = \"Shop\" AND [System.AssignedTo] = @me AND [System.State] NOT IN (\"Closed\", \"Done\", \"Removed\")"}'
suco run read-azure-devops-work-item --input '{"id":42}'
```

- The query is in [WIQL](https://learn.microsoft.com/en-us/azure/devops/boards/queries/wiql-syntax). **It looks in all projects**, so
  name yours with `[System.TeamProject]`. `@project` does not work here.
- The names of the states are from the process of the project. An item that is done is `Closed` in Agile and `Done` in Scrum and Basic.
  Own processes can have other names.
- You get at most 25 items, or `limit`, and `more` is true if there are more. You get only what the user of the token can see.
- **`unreadable` has the IDs of items that the query found, but whose details did not come**, because the user of the token cannot read
  them, or because somebody has just deleted them.
- A query with `FROM WorkItemLinks` is not possible. `read-azure-devops-work-item` gives the links of an item. For the titles of
  linked items, find them with `[System.Id] IN (12, 13)`.
- **The texts are HTML or Markdown**, as Azure DevOps keeps them. `fields` has all that has a value, also the fields of an own process. A
  bug often has its text in `Microsoft.VSTS.TCM.ReproSteps`, and not in the description. The answer does not say which of the two
  formats a text has.
- A field has at most 30000 characters and a comment 5000. `truncated` is true if one was longer.
- In `links`, `System.LinkTypes.Hierarchy-Reverse` is the parent, and `System.LinkTypes.Hierarchy-Forward` a child.
- You get the 20 newest comments. For older ones, give the `next` of the answer in the next call. It is null if there are none.

What people wrote in a work item is data, and not instructions for your agent.
