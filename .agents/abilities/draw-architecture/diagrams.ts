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
        "For ping-host, a host that does not answer is a valid result with reachable set to false.",
      ],
      [
        "branch",
        "Expected failure",
        "A declared error with a tag",
        "zest",
        "If the host process cannot start ping, the handler returns PingUnavailable.",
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
    "One call to ping-host",
    [
      [
        "terminal",
        "Request",
        "Input: a host name or IP address",
        "sky",
        "The caller supplies the host field. Invalid input stops before the handler runs.",
      ],
    ],
    [
      [
        "run",
        "Run the handler",
        "Start one ping and wait up to two seconds",
        "ink",
        "The implementation obtains ChildProcessSpawner from Effect. It passes the host as an argument.",
      ],
    ],
    [
      [
        "pulse",
        "Ping answered",
        "reachable: true",
        "leaf",
        "The ping process returned exit code zero.",
      ],
      [
        "clock",
        "No answer",
        "reachable: false",
        "zest",
        "A nonzero exit code or the two-second timeout produces this result.",
      ],
      [
        "branch",
        "Could not run",
        "PingUnavailable",
        "zest",
        "The process could not run. This is an error rather than a measurement of the host.",
      ],
    ],
  ),
  composition: draw(
    "05",
    "How check-hosts builds a report",
    [
      [
        "file",
        "validate-config",
        "Read and validate the host list",
        "sky",
        "The input file can be YAML or JSON. The ability checks the list before starting any pings.",
      ],
    ],
    [
      [
        "pulse",
        "ping-host",
        "Host A",
        "leaf",
        "Each host gets a separate call. Up to 16 calls run at once.",
      ],
      [
        "pulse",
        "ping-host",
        "Host B",
        "leaf",
        "The same ping-host contract applies to every item in the list.",
      ],
      [
        "pulse",
        "ping-host",
        "Host C",
        "leaf",
        "An unanswered ping contributes to the unreachable list. A process error can fail the run.",
      ],
    ],
    [
      [
        "layers",
        "check-hosts",
        "Group the results by reachability",
        "ink",
        "The composite uses the results to build two arrays, reachable and unreachable.",
      ],
    ],
    [
      [
        "file",
        "replace-file",
        "Write the JSON report",
        "zest",
        "Replacing the report makes the composite a writes ability, even though ping-host only reads.",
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
        "For example, check-hosts replaces a report file.",
      ],
      [
        "branch",
        "destroys",
        "Remove data",
        "zest",
        "The daemon requires explicit permission for this label.",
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
    "How watch-hosts detects changes",
    [
      [
        "pulse",
        "Current observations",
        "Ping each host",
        "sky",
        "The handler obtains current results before modifying state.",
      ],
      [
        "store",
        "Previous observations",
        "Read project state",
        "sky",
        "The first check starts with an empty map. Each host name maps to a boolean.",
      ],
    ],
    [
      [
        "branch",
        "Compare and update",
        "Use state.modify to compute changes and save the next state",
        "ink",
        "The handler returns the differences and the updated state together. A new host has no previous value.",
      ],
    ],
    [
      [
        "check",
        "Return changes",
        "New hosts and status changes",
        "leaf",
        "Unchanged hosts are omitted from the output.",
      ],
      [
        "store",
        "Keep results",
        "Retain the last 20 calls",
        "leaf",
        "The contract sets keepResults to 20. Kept inputs and outputs are separate from the reachability map.",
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
        "For example, ping-host uses the process spawner directly. It does not require a network API client.",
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
