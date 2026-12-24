# Orchestration Studio

An AI-native prototyping harness that lets Platform Product Managers model, simulate, test and communicate system behaviour without writing code.

You describe a proposed system change to Claude Code in plain language. Claude edits a **declarative JSON system definition**, and a **reusable simulation engine** executes it against **scenarios**, producing a full execution trace. A **browser-based workflow interface** shows the definition as a diagram and visualises each run, updating live as the definition changes.

> **Status:** v1.0 release candidate. Orchestration Studio is an installable package that opens **workspaces you own**: a directory of system prototypes, optionally a Git repository, with no framework source code in it. The engine is complete, and the browser workflow interface has Presenter mode, subprocesses and swimlanes. There is no backend, database or external integration. The interface is served only to your own computer, and simulation runs in the browser. All services are deterministic mocks, and no real financial transactions take place.

## Installation and workspaces

Requires Node.js 20.11 or newer. Until it is published to npm, the package is distributed as a tarball built with `npm pack` (see "Framework development").

```sh
# Create a workspace (a new directory, or an existing repository: nothing is overwritten)
npx --package ./orchestration-studio-1.0.0-rc.2.tgz orchestration-studio init my-systems \
    --package-spec file:../orchestration-studio-1.0.0-rc.2.tgz
cd my-systems
npm install
npx orchestration-studio open          # http://127.0.0.1:5173, live as you edit systems/
```

Once the package is published, `npx orchestration-studio init my-systems` is enough, and `init` pins the exact version in `package.json`.

| Command | What it does |
|---|---|
| `orchestration-studio init [dir]` | Creates a workspace, or adds the missing workspace files (`package.json`, `README.md`, `.gitignore`, `CLAUDE.md`) to an existing directory. It **never overwrites or merges** an existing file. Where one lacks something, it prints the change required. A first system is added from `--template starter` (default), `customer-onboarding` (the workshop baseline), `transaction-processing` or `notification-platform`, unless `systems/` already has systems. Other options: `--system <name>`, `--with-tests` (adds vitest for optional custom tests), `--git` (runs `git init`; no remotes), `--package-spec <spec>`. |
| `orchestration-studio open [dir]` | Opens an existing workspace: serves the interface on **127.0.0.1** (`--port`, `--no-browser`). It never writes any file. |
| `orchestration-studio validate [dir]` | Checks every system, scenario file and presentation file, using the same checks as the interface. `--system <name>` limits it to one system. |
| `orchestration-studio test [dir]` | Validates, runs every scenario's expectations, then runs any custom `systems/<name>/*.test.ts` with the workspace's vitest. `--scenarios-only` skips the custom tests. |
| `orchestration-studio simulate <scenario> --system <name> [--json]` | Runs one scenario and prints its trace. |
| `orchestration-studio list --system <name>` | Lists a system's scenarios. |
| `orchestration-studio docs` | Prints where this version's modelling guide and reference are. |

A workspace looks like this:

```
my-systems/
  package.json      pins orchestration-studio exactly ("devDependencies")
  CLAUDE.md         instructions for an AI assistant; imports the installed, version-matched docs
  README.md  .gitignore
  systems/<name>/   system.json, scenarios.json, requirements.md, presentation.json?, <name>.test.ts?
```

- **Single- and multi-system.** A workspace always uses `systems/<name>/`, so a single-system workspace has one entry. Add directories to make it multi-system.
- **Versions.** The pinned version is what runs: a global or `npx` copy of the CLI hands the command to the workspace's own installed copy. To upgrade, run `npm install -D --save-exact orchestration-studio@<version>`, then `npx orchestration-studio test`.
- **Existing definitions** need no migration. Copy `systems/<name>/` into a workspace as is. A custom system test that imports `../../engine/...` needs its imports changed to `orchestration-studio` / `orchestration-studio/testing` (see the [modelling guide](docs/modelling-guide.md#testing)).
- **AI assistants.** The workspace's `CLAUDE.md` is a thin pointer to `docs/modelling-guide.md` and `docs/reference.md`, installed in `node_modules/orchestration-studio/dist/docs/`. These are plain Markdown and usable by any assistant. The package itself has no AI dependency.
- **Privacy and security.** `open` listens on 127.0.0.1 only and accepts only requests addressed to it (Host and Origin checks). It is read-only, and it serves only the built interface and `systems/<name>/{system,scenarios,presentation}.json`. Symbolic links inside `systems/` are not followed. No other workspace file is read or served. Nothing is uploaded, there is no telemetry, and the interface makes no outbound requests.

## Framework development

This repository is the framework itself. Its `systems/` directory holds the example systems, which double as the package's example templates.

```sh
npm ci                                            # installs exact versions from package-lock.json
npm test                                          # run all automated tests
npm run typecheck                                 # TypeScript type checking
npm run simulate -- --list                        # list scenarios of the default system
npm run simulate -- <scenario>                    # run a scenario and print its trace
npm run simulate -- <scenario> --json             # print the raw result as JSON
npm run simulate -- <scenario> --system <dir>     # use another system directory (or a system name)
npm run dev                                       # the workflow interface on this repo's systems/ (http://localhost:5173)
npm run build                                     # build the package into dist/ (interface, engine, CLI, types, templates, docs)
npm run cli -- <command>                          # run the CLI from source
npm pack                                          # build and pack orchestration-studio-<version>.tgz
npm run test:acceptance                           # pack, install into a separate temporary workspace and test it end to end
```

`npm run simulate` (like `orchestration-studio simulate`) exits with:
- `0` if the result meets the scenario's expectations
- `1` if it does not
- `2` for usage, file or validation errors

The default system is `systems/transaction-processing`. The printed report has the following shape (abridged, with placeholders):

```
Execution trace
   <step>. <nodeType>  <label>  [<owning component>]
        <what the node did: resolved condition, service call and response, state change, ...>
        <via> → <next node id>
   ...
State changes
  step <n>  <node id>  <key>: <before> → <after>

Outcome:   <RESULT> (reason: <reason>) after <n> steps
Final state: <key>=<value> ...
Expectation: met | not met (with each unmet expectation listed)
```

For the current behaviour of a system, read its `requirements.md` or run its scenarios. This README describes only the format.

### Using the engine from code

```ts
import { simulate, checkExpectations, resume } from "orchestration-studio"; // "./engine/index" inside this repo

// input: values for declared input fields (others use defaults)
// mocks: per-operation response overrides for this run only
const result = simulate(systemJson, { input: { amount: 2500 }, mocks: { getBalance: { availableBalance: 1000 } } });
if (result.status === "completed") console.log(result.outcome.result, result.outcome.reason);
const failures = checkExpectations(result, scenario.expect); // [] when every expectation is met

// A run that reaches a wait node with no event to deliver is suspended. resume() continues it:
// pure, and the same checkpoint can be resumed any number of times (e.g. to explore alternatives).
if (result.status === "suspended") {
  const next = resume(systemJson, result.checkpoint, { event: "emailVerified", payload: { outcome: "verified" } });
  if (next.accepted) console.log(next.result.status); // "completed", "error" or "suspended" again
  else console.log(next.rejection.code);            // e.g. UNEXPECTED_EVENT: nothing advanced
}
```

## Workflow interface

`orchestration-studio open` (or `npm run dev` in this repo) starts a local browser interface for exploring systems. It runs the same engine in the browser. The local server only supplies the workspace's system files; it has no simulation logic and saves nothing.

- **Discovery.** Every `systems/<dir>/` that contains a `system.json` appears in the System picker, with its scenarios in the Scenario picker. Adding a system needs no frontend change.
- **Diagram.** The definition is drawn as a directed graph with automatic layout (vertical or horizontal), so definitions contain no coordinates.
  - Node types differ by shape and label. Binary decision branches are labelled `true` / `false`; `match` and `rules` decisions draw one arrow per case or rule, labelled from the definition. Component ownership is shown as coloured chips.
  - A service node with a retry policy carries a "↻ up to N attempts" badge, and after a run the attempts it made ("attempt 2/3", "retries exhausted").
  - The executed path is highlighted with step numbers, and untaken nodes are faded.
  - Toolbar: **Workflow / Swimlanes**, **Collapse all / Expand all** (subprocesses), **Full workflow / Executed path only**, **Vertical / Horizontal**, **Fit**, **Fit executed path**. The controls are independent of one another.
  - The initial view starts at the trigger at a legible zoom for screen sharing.
- **Simulation controls.** Inputs are generated from the system's input metadata, and every service operation has a mocked response you can customise.
  - **Mocked responses follow the operation's contract.** Each call has a status picker (labels from the contract); choosing a status shows exactly that status's fields, with typed controls, dropdowns for declared values and a present/absent switch for optional fields. A response that breaks the contract is flagged at its field and the simulation stops with `INVALID_SCENARIO`. Event payloads use the same typed controls.
  - **Advanced options** expose omitted inputs, raw JSON values, fields outside the contract and per-field types (text, number, true/false, null, JSON, or **missing**), to reproduce a contract error. Null and absent fields stay distinct.
  - **Response sequences.** "Respond differently on each call" turns an operation's mock into an ordered list: Call 1, Call 2, and so on. Each call is edited with the same field editor, so no JSON is needed.
    - Calls can be added, removed and reordered. A sequence always keeps at least one call.
    - "Use for every call" on a chosen call goes back to a fixed response, keeping exactly that call's response.
    - The card says whether the mock is a "fixed response", a "sequence of 1" (a second call stops the simulation) or a "sequence of N".
  - **Reset to scenario** discards temporary edits. Edits are never written to disk.
- **Live simulation.** The result is recomputed instantly whenever the definition, the scenario or an input changes; there is no Run button.
  - A **business outcome** (any `result`, such as `accepted` or `pending_review`) is shown separately from a **simulation error** (the engine could not execute the definition).
  - While any input is malformed (e.g. `12a` in a number field), no result is shown.
  - Scenario expectations are checked when the scenario is unmodified.
  - Service calls show their resolved **request** and **response**. The response's source is shown as default, fixed scenario response, or "sequence response 2 of 3". The trace and inspector number an operation's calls ("call #2", counted across every step that calls it). Nodes, call stubs and collapsed subprocesses show "×N" when they made a call more than once, counting only their own calls.
- **Live updates.** Edits to `systems/*/system.json`, `scenarios.json` and `presentation.json` appear without a reload. The server watches `systems/` and pushes each new state of the files, in order (an older snapshot can never replace a newer one). A `presentation.json` edit only redraws the diagram; it never touches the simulation session. This includes new or deleted system directories.
  - Temporary edits are reconciled with the change:
    - values you haven't changed reload from the scenario file;
    - new inputs and operations are added;
    - removed ones are dropped;
    - your edits are kept while still compatible;
    - every discarded edit is announced in a banner.
  - A temporarily invalid file shows the last valid diagram, dimmed, with its errors, and no simulation result. A file that exists but can't be read is reported the same way. It is never treated as deleted.
  - **Connection.** If the server stops or the connection drops, a banner marks the definition and the simulation as possibly out of date. Events can't be delivered to a suspended run until the reconnected server has confirmed the latest files, which are then reconciled as above.
  - **Workspace identity.** The top bar shows the workspace name and framework version; hovering shows the workspace's location.
- **Workspace and Presenter modes.** The switch in the top bar changes only how the system is shown. Both modes share one simulation: the selected scenario, temporary inputs and mocked responses survive a mode switch. Each mode remembers its own view preferences (layout, collapse state, path view, direction).
  - **Workspace** is the detailed interface: simulation controls, trace, node inspector and state.
  - **Presenter** is for stakeholder screen sharing. Outcomes with the same result are grouped into one business outcome ("Rejected"), listing each reason and highlighting the one reached; the executed path is kept. Toggle it with **Group outcomes by result**. Workspace always shows each outcome separately. It has a full-width canvas, large business labels, subprocesses collapsed on first use, a concise outcome banner (outcome, reason, ✓/✗ against the scenario) and no technical detail. **Show details** reveals step numbers, conditions and service calls. **Adjust scenario** opens the same input and mock editors in a drawer. `#/<system>/<scenario>?mode=presenter` opens Presenter directly.
- **Subprocesses.** An optional `presentation.json` groups related steps into business-level subprocesses (see [Presentation metadata](docs/reference.md#presentation-metadata-presentationjson)).
  - A collapsed subprocess is one node. It is highlighted when any of its steps ran, and in Workspace it says how many of its steps ran and by which step it left. Its exits keep their targets; labels on them come from the metadata only.
  - Expanding one subprocess keeps it in place on screen. An expanded subprocess is drawn as a frame around its steps, or as a header tag on its first step when a frame would also enclose unrelated steps.
  - The Subprocess inspector lists the steps inside (with their step numbers in this run) and every exit, marking the one taken.
- **Swimlanes.** One lane per component in the registry, in definition order. Each node sits in the lane of the component that **owns** it. A service call is drawn as a dashed arrow from the calling node to an *operation* pill in the **target** component's lane. The pill means "this operation was called (mocked)". It is not a workflow step, so the diagram never suggests that processing happens inside the target unless the definition gives that component nodes of its own. A pill is highlighted only when its underlying service call ran. In *Executed path only* view, calls that did not run are omitted. Swimlanes work collapsed and expanded.
- **Browsers.** Current desktop Chrome, Edge, Firefox and Safari, at 1280 px wide or more. It isn't designed for mobile.

## Project structure

```
engine/            reusable engine; knows nothing about any example system
  index.ts         public API of the package ("orchestration-studio")
  schema.ts        Zod schemas, supported vocabulary, validateSystem(), validateScenarioFile()
  types.ts         definition, trace and result types
  simulator.ts     simulate(), resume(), checkExpectations()
testing/index.ts   "orchestration-studio/testing": loadSystemDir() etc. for optional custom system tests
cli/               the orchestration-studio command (Node only)
  main.ts          argument parsing, version delegation
  commands/        init, open, validate, test, simulate/list
  workspace/       workspace resolution, allowlisted file scan, watcher, local server, file API, Vite dev plugin
templates/         workspace scaffolding (workspace/) and the starter system (starter/)
docs/              modelling guide and definition reference (shipped, version-stamped, in dist/docs)
systems/           example systems; also the source of the packaged example templates
  transaction-processing/
    system.json    example system definition
    scenarios.json example scenarios with expectations
    requirements.md business rules in plain language
    presentation.json optional business-level subprocess groupings (display only)
    transaction-processing.test.ts  business invariants of this system (optional; travels with the directory)
tests/
  engine.test.ts, validation.test.ts   framework tests: inline systems and frozen fixtures only
  workspace-*.test.ts, cli-*.test.ts   framework tests of the file API, server and CLI (temporary workspaces)
  fixtures/                            frozen definitions used by framework tests (never edited for business changes)
  systems.test.ts                      runs every scenario of every system in systems/
  boundaries.test.ts                   enforces that framework tests never read systems/
scripts/           simulate.ts (repo CLI wrapper), build-package.ts, audit-package.ts, acceptance.sh
web/               workflow interface (React, Vite, React Flow, dagre); no business logic
  src/lib/         pure, unit-tested logic: discovery, graph, layout, execution overlay,
                   run configuration, reconciliation, session sync, presentation metadata
                   (presentation), subprocess collapse (collapse), swimlanes, view state,
                   workspace source protocol (workspaceSource)
  src/components/  React components
```

The definition format, scenarios and results are specified in [docs/reference.md](docs/reference.md). How to change a system is in [docs/modelling-guide.md](docs/modelling-guide.md).

---

## Format 2 (modelling abstractions)

Format 2 raises the level at which systems are modelled. It is a breaking change for definitions; `validate` reports each format-1 shape with a hint, and [docs/migration-v2.md](docs/migration-v2.md) walks through the migration.

- **Service contracts** (required): every operation declares its request and responses (statuses, typed fields, allowed values, ranges, optional fields); the example response becomes `default`. Mocks that break a contract are `INVALID_SCENARIO`, so workflows no longer need type and range guards.
- **Decisions**: compound conditions (`all`, `any`, `not`, short-circuiting), `match` on one value with static exhaustiveness checking, and first-match `rules`.
- **Retry policies** on service nodes (`retry: { on, maxAttempts }`), scoped to one visit of the node. They model repeated mocked calls, not production idempotency.
- **Computed values** (`add`, `subtract`, nestable) wherever a value is used; the `action` node is removed. Outcomes can `set` state.
- **Scenarios** can assert `calls` and `callOrder`.
- **Interface**: N-way decision edges, retry badges and attempts, contract-driven mock and event editors, and Presenter grouping of outcomes by result.
- **Example systems** are restructured with these constructs (onboarding: 29 → 14 nodes; transaction processing: 39 → 24; notification: 34 → 21) with the same outcomes, reasons, business state and service calls. Malformed-response scenarios became contract checks; see each system's `requirements.md`, "Service contracts".

## Known limitations

- Mock responses can vary by call (mock sequences), but not by input or request content, or with time.
- State, requests, responses and payloads are flat and hold primitives only. There are no lists or nested objects, and no iteration over collections.
- The only functions are `add` and `subtract`.
- There is no general loop construct: retries and polling use `retry`, other loops are cycles bounded by `maxSteps`. Retries are immediate (no delay or backoff).
- The engine doesn't enforce that a state key keeps the same value type across writes.
- Asynchronous execution is limited to suspending at a wait node for one declared event and resuming with `resume()`. There are no timeouts on waits, no "any of several events", no events buffered before their wait, no correlation between runs, no parallel branches and no real-time behaviour. Suspended runs are not persisted.
- An earlier call's response can't be referenced once the operation has been called again: `responses.<op>` holds the latest.

### Workflow interface (Phase 3, milestone 1)

- The interface needs its local server (`orchestration-studio open` or `npm run dev`); the built files alone show no systems.
- Large, mostly linear workflows are tall. The initial view favours legibility, so use **Fit workflow** for the overview.
- The diagram is read-only. Nodes cannot be dragged and definitions cannot be edited in the browser.
- Temporary edits live only in the browser tab. Reloading the page restores the selected scenario.
- No sequence diagrams or current-versus-proposed comparison yet.

### Asynchronous execution in the interface

- A suspended run shows the waiting node (amber, "waiting") and a card to send the awaited event; Presenter shows the same card on the canvas. Advanced options let you pick any declared event or send raw JSON, to show that the engine rejects it.
- Sending an event calls `resume()`; the continued run replaces the live run on screen until **Restart simulation** (fresh run, current configuration, injected events discarded). **Reset to scenario** still restores the scenario's configuration.
- A continued run is discarded, with a notice, when the definition or scenario file changes, or when the run configuration changes. It is kept across presentation-only changes and mode, layout and collapse changes. Injected events are not replayed against a new definition.
- A double click on **Send** delivers the event once, and an event is only delivered to the exact suspension on screen.
- A resumption is drawn as "⏸ 3 → ▶ 4" in details; a wait node's step count includes only its visits.

### External workspaces (v1.0)

- One workspace per `open`. There is no project manager or list of recent workspaces; run `open` once per workspace, on different ports if several at once.
- `systems/` and each `systems/<name>/` must be real directories: symbolic links are not followed. A symlinked system is listed as unreadable.
- The bundled type declarations use extensionless imports, so editor types for custom tests need `moduleResolution: "Bundler"` (the scaffolded `tsconfig.json` sets it).
- Change detection uses recursive file watching with a 2-second rescan as a fallback, so on filesystems where watching is unsupported, updates can take up to 2 seconds.
- Windows is supported in the code but was not independently verified for v1.0.

### Presenter mode and subprocesses (Phase 3, milestone 2)

- Subprocesses cannot be nested or overlap, and each belongs to one component.
- View preferences (mode aside) are not in the URL; a reload restores the mode, system and scenario.
- In swimlanes, an edge between nodes of different components is drawn as a simple step route, which may cross other nodes. In the example systems every node belongs to the orchestrating component, so this does not occur. Tracked in [BACKLOG.md](BACKLOG.md).
- Repeated calls are shown as "×N". A service node counts its own runs. A call stub or collapsed subprocess counts the runs of the service nodes behind it. The operation's run-wide call number appears per call in the trace and inspector ("call #2").
- An expanded subprocess's steps are not forced together in the layout (the expanded layout is the original one). When they are interleaved with other steps, only a header tag marks the subprocess.

## License

[MIT](LICENSE) © 2026 Alok Kumar
