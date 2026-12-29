import { draw } from "./draw.ts";

export const diagrams = {
  overview: draw(
    "01",
    "How a request reaches an ability",
    [
      [
        "terminal",
        "CLI",
        "Shell command",
        "sky",
        "Use suco run to call an ability by name with JSON input.",
      ],
      [
        "code",
        "MCP",
        "Agent request",
        "sky",
        "The MCP server exposes Suco tools to an agent.",
      ],
      [
        "clock",
        "Daemon",
        "Service event",
        "sky",
        "A configured trigger chooses the target and maps fields from the event.",
      ],
    ],
    [
      [
        "layers",
        "Catalogue",
        "Find the named ability or workflow",
        "ink",
        "Each caller uses a catalogue assembled for its context. The processes do not share a live catalogue.",
      ],
    ],
    [
      [
        "run",
        "Bound ability",
        "Check the input and call the handler",
        "leaf",
        "The same contract applies whether a person, agent or service starts the run.",
      ],
    ],
    [
      [
        "file",
        "Run history",
        "Record the outcome",
        "sky",
        "Use inspect-runs to follow a run and its child calls.",
      ],
      [
        "store",
        "Optional state",
        "Remember values across runs",
        "sky",
        "An ability can store its own data or retain a limited number of past results.",
      ],
    ],
  ),
  ability: draw(
    "02",
    "Inside an ability",
    [
      [
        "file",
        "contract.ts",
        "What callers can rely on",
        "sky",
        "The contract names the ability and declares its schemas, safety label, dependencies and optional state or secrets.",
      ],
      [
        "code",
        "run.ts",
        "How the work gets done",
        "leaf",
        "The implementation obtains services from Effect and returns a handler for typed inputs.",
      ],
    ],
    [
      [
        "layers",
        "BoundAbility",
        "The catalogue connects a contract to its implementation",
        "ink",
        "Binding gives the caller an invoke function that accepts JSON and exposes the contract for discovery.",
      ],
    ],
    [
      [
        "check",
        "Success",
        "An output that fits the schema",
        "leaf",
        "The Kubernetes inspection returns structured workload lists. A Pod that keeps restarting is a valid observation.",
      ],
      [
        "branch",
        "Expected failure",
        "A declared error with a tag",
        "zest",
        "The alert workflow handles KubernetesFailed by reporting that the cluster is unavailable.",
      ],
    ],
  ),
  discovery: draw(
    "03",
    "Where abilities come from",
    [
      [
        "layers",
        "Built in",
        "Providers",
        "sky",
        "Providers register the abilities distributed with Suco.",
      ],
      [
        "file",
        "Installed",
        "User folders",
        "sky",
        "First-party and third-party abilities can be added to the user’s library.",
      ],
      [
        "check",
        "Project",
        "Trusted copies",
        "zest",
        "Suco checks the project files and their imports against the revision the user trusted.",
      ],
    ],
    [
      [
        "branch",
        "Resolve dependencies",
        "Use each contract’s declared dependencies to determine order",
        "ink",
        "A composite names the contracts it uses. The catalogue resolves their implementations before the composite.",
      ],
    ],
    [
      [
        "layers",
        "Catalogue",
        "Find a contract, inspect it or run the bound ability",
        "leaf",
        "The catalogue can also include workflows. Untrusted project abilities are left out.",
      ],
    ],
  ),
  execution: draw(
    "04",
    "What is wrong in the shop namespace?",
    [
      [
        "terminal",
        "check-namespace",
        "context: prod   /   namespace: shop",
        "sky",
        "The caller chooses the cluster context. The alert supplies its namespace. You can also call this workflow directly.",
      ],
    ],
    [
      [
        "run",
        "inspect-kubernetes-workloads",
        "Read Pods, Deployments, StatefulSets and DaemonSets",
        "ink",
        "The workflow selects entries with a problem and combines their kind, name and problem into short lines.",
      ],
    ],
    [
      [
        "pulse",
        "Problem",
        "CrashLoopBackOff",
        "leaf",
        "The message names the failing Pod and includes the Deployment condition when available.",
      ],
      [
        "check",
        "None found",
        "Empty summary",
        "leaf",
        "No problem was found in the inspected workloads. The morePods field tells you if the list was truncated.",
      ],
      [
        "branch",
        "Check failed",
        "Keep the alert",
        "zest",
        "For KubernetesFailed or StepRefused, send-new-alerts adds Cluster unavailable to the original alert.",
      ],
    ],
  ),
  composition: draw(
    "05",
    "How send-new-alerts builds one message",
    [
      [
        "pulse",
        "read-prometheus-status",
        "Read alerts and rules, then check that the lists are complete",
        "sky",
        "Stop if either list is incomplete or an alerting rule has unknown health during startup.",
      ],
    ],
    [
      [
        "branch",
        "Select new firing alerts",
        "Compare labels with the previous result. No new alerts? Skip delivery.",
        "ink",
        "The workflow processes up to four alerts at once. It skips pending alerts and labels already firing on the previous run.",
      ],
    ],
    [
      [
        "layers",
        "With a namespace",
        "Call check-namespace",
        "leaf",
        "Pass alert.labels.namespace and input.context. Add the returned problems to the alert summary.",
      ],
      [
        "file",
        "Without a namespace",
        "Use the alert summary",
        "leaf",
        "For a host alert with no namespace, the name and summary are enough. No cluster query is needed.",
      ],
    ],
    [
      [
        "file",
        "send-ntfy-message",
        "Combine new alerts and send one notification to a private topic",
        "zest",
        "The workflow returns the message ID, new alert text and labels still firing. The caller does not need the raw workload lists.",
      ],
    ],
  ),
  safety: draw(
    "06",
    "Who decides what may run?",
    [
      [
        "check",
        "reads",
        "Inspect data",
        "leaf",
        "A read can still record run history and update the ability’s own state.",
      ],
      [
        "file",
        "writes",
        "Make changes",
        "sky",
        "For example, write-file creates a new file.",
      ],
      [
        "branch",
        "destroys",
        "Irreversible",
        "zest",
        "Sending a notification cannot be undone. Scheduling send-new-alerts requires allowDestroys: true.",
      ],
    ],
    [
      [
        "layers",
        "Effective safety label",
        "Use the most severe label across declared dependencies",
        "ink",
        "An ability that calls a destructive ability also carries the destroys label.",
      ],
    ],
    [
      [
        "code",
        "Agent",
        "The agent applies its policy",
        "sky",
        "The agent’s harness decides whether to ask the user. Suco does not add a general approval prompt.",
      ],
      [
        "clock",
        "Daemon",
        "Check the trigger settings",
        "zest",
        "A destructive target requires allowDestroys: true on the trigger that starts it.",
      ],
    ],
  ),
  state: draw(
    "07",
    "When should the team hear about it?",
    [
      [
        "pulse",
        "Current alert",
        "Firing in the shop namespace",
        "sky",
        "An alert is identified by its full set of labels. A change to the summary alone does not make it new.",
      ],
      [
        "store",
        "Last successful result",
        "last.output.firing",
        "sky",
        "The workflow keeps 20 results. It uses only the previous result to decide which labels are new.",
      ],
    ],
    [
      [
        "branch",
        "Were these labels firing last time?",
        "Compare the full label set, then keep the current firing list",
        "ink",
        "After a successful check sees the alert clear, its labels drop out of the firing list. A recurrence counts as new.",
      ],
    ],
    [
      [
        "check",
        "No · New or back",
        "Include it in the message",
        "leaf",
        "On the first run all firing alerts count as new. Later runs can report a recurrence after a recovery.",
      ],
      [
        "clock",
        "Yes · Still firing",
        "Skip this alert",
        "leaf",
        "If all firing alerts are already known, the workflow returns an empty new list and sends no notification.",
      ],
    ],
  ),
  storage: draw(
    "08",
    "Two storage interfaces",
    [
      [
        "layers",
        "Effect Layers",
        "The host selects implementations for each interface",
        "ink",
        "An ability works with state through its contract. It does not need database credentials or storage-specific code.",
      ],
    ],
    [
      [
        "store",
        "AbilityStates",
        "State and kept results",
        "sky",
        "The CLI can share ability state between computers. Daemon runs currently use local or in-memory state.",
      ],
      [
        "file",
        "RunLog",
        "Run history and traces",
        "leaf",
        "The recorder tracks run outcomes and relationships between calls. Remote ability state does not move this history.",
      ],
    ],
    [
      [
        "layers",
        "Local or remote",
        "SQLite, memory or remote",
        "sky",
        "Remote options are PostgreSQL, Cloudflare D1, S3 and Azure Blob. The configured backend stores the state.",
      ],
      [
        "layers",
        "Local recorder",
        "SQLite or memory",
        "leaf",
        "The local database persists across processes. In-memory history ends with the process.",
      ],
    ],
  ),
  remote: draw(
    "09",
    "Where shared state lives",
    [
      [
        "store",
        "AbilityStates",
        "Choose one remote backend for the project",
        "ink",
        "These alternatives store state and kept results. They do not replicate data to each other.",
      ],
    ],
    [
      [
        "code",
        "Database adapters",
        "Store values in rows",
        "sky",
        "The database adapters manage a table for Suco state.",
      ],
      [
        "layers",
        "Bucket adapter",
        "Store values as objects",
        "leaf",
        "Use a private bucket or container and configure the prefix for the project.",
      ],
    ],
    [
      [
        "store",
        "PostgreSQL or D1",
        "Postgres server or Cloudflare",
        "sky",
        "PostgreSQL uses a dedicated database. D1 uses the Cloudflare API.",
      ],
      [
        "store",
        "S3 or Azure Blob",
        "Bucket or container",
        "leaf",
        "S3 and Azure Blob use different credentials and share the bucket interface.",
      ],
    ],
  ),
  workflows: draw(
    "10",
    "How a workflow runs",
    [
      [
        "file",
        "Workflow definition",
        "Declare input, ordered steps and output",
        "sky",
        "Suco checks references to abilities and values before running the workflow.",
      ],
    ],
    [
      [
        "branch",
        "Choose the next step",
        "Run steps in order and name each result",
        "ink",
        "A step can use the input and earlier results. A fail step ends the workflow with a reason.",
      ],
    ],
    [
      [
        "run",
        "run",
        "Call an ability",
        "leaf",
        "The with fields supply input. A catch rule can handle a declared error.",
      ],
      [
        "layers",
        "each",
        "Process a list",
        "leaf",
        "Items run in order by default. Set atOnce to limit concurrent work.",
      ],
      [
        "branch",
        "match",
        "Choose a case",
        "leaf",
        "The first matching case runs. An else branch handles the remaining inputs.",
      ],
    ],
    [
      [
        "check",
        "Workflow output",
        "After the last step, select the values to return",
        "sky",
        "Output fields can refer to named step results. Missing optional values are omitted.",
      ],
    ],
  ),
  events: draw(
    "11",
    "From event to run",
    [
      [
        "clock",
        "Built-in cron",
        "Emit a scheduled tick",
        "sky",
        "Cron emits a tick with its schedule name. Missed ticks are not replayed.",
      ],
      [
        "pulse",
        "Installed service",
        "Emit a typed event",
        "sky",
        "A service owns its connection or listener and can run without a trigger.",
      ],
    ],
    [
      [
        "branch",
        "Match triggers",
        "Check the service, event type and configured field values",
        "ink",
        "An event can match several triggers. A trigger fixes the target, so the payload cannot select an ability.",
      ],
    ],
    [
      [
        "check",
        "Check and map",
        "Apply overlap and trust rules, then construct the input",
        "zest",
        "By default a trigger skips an overlapping run. A changed project requires trust and a successful reload.",
      ],
    ],
    [
      [
        "run",
        "Start a cancellable run",
        "Invoke the configured ability or workflow",
        "leaf",
        "Cancelling a run leaves the event service listening. The daemon does not automatically retry failed runs.",
      ],
    ],
  ),
  provider: draw(
    "12",
    "Inside a provider",
    [
      [
        "layers",
        "Provider registration",
        "Export contracts and register their implementations",
        "ink",
        "The CLI collects provider exports when building the catalogue. Each provider groups abilities for one area.",
      ],
    ],
    [
      [
        "code",
        "Ability handlers",
        "Implement individual contracts",
        "sky",
        "Each ability has its own folder. A composite imports the contracts of its dependencies.",
      ],
      [
        "layers",
        "Optional client",
        "Share access to one system",
        "leaf",
        "The provider can supply a client to its own abilities. The client reads its settings and manages access to the service.",
      ],
    ],
    [
      [
        "terminal",
        "Runtime services",
        "Use Effect services for files, processes or HTTP",
        "sky",
        "A provider can use a runtime service directly, or share a client when several handlers use the same API.",
      ],
    ],
  ),
  boundaries: draw(
    "13",
    "Which packages depend on core?",
    [
      [
        "terminal",
        "CLI",
        "Select and connect the layers for this host",
        "ink",
        "The CLI composes the catalogue, providers, daemon and storage implementations.",
      ],
    ],
    [
      [
        "file",
        "Library",
        "Load abilities",
        "sky",
        "The library loads trusted and installed abilities. It also uses the workflows package.",
      ],
      [
        "clock",
        "Daemon",
        "Route events",
        "zest",
        "The supervisor owns service lifetimes, reload and cancellation.",
      ],
      [
        "store",
        "Local",
        "Persist runs",
        "leaf",
        "The local package implements run history and state storage on this computer.",
      ],
    ],
    [
      [
        "layers",
        "Portable core",
        "Define contracts, the catalogue, runs, state and event services",
        "ink",
        "Providers, workflows and Alchemy also use core. Core imports no other Suco package and does not require Bun or Node.",
      ],
    ],
  ),
};
