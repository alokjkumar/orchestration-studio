# Orchestration Studio: user guide

How to work with Orchestration Studio day to day: workspaces, working with an AI assistant, the browser interface, and testing. To install it and run a first simulation, start with the README's quickstart. How systems are modelled is in the [modelling guide](modelling-guide.md), and the full definition format is in the [reference](reference.md).

## Workspaces

A **workspace** is a directory you own that holds your system prototypes. It is independent of the Orchestration Studio framework: you don't need the framework's source code, and you can keep the workspace in its own Git repository.

```
my-systems/
  package.json      pins the orchestration-studio version (devDependencies)
  AGENTS.md         instructions for AI coding assistants
  CLAUDE.md         points Claude Code at AGENTS.md
  README.md  .gitignore
  systems/<name>/   one directory per system
```

Each system directory holds:

| File | Purpose |
|---|---|
| `system.json` | The definition: components, service contracts, inputs, state and workflow. |
| `scenarios.json` | Named scenarios, each with inputs, mocked responses and the expected result. |
| `requirements.md` | The business rules in prose. |
| `presentation.json` | Optional groupings for the diagram. Display only. |
| `<name>.test.ts` | Optional custom tests (code; see "Testing"). |

**Creating a workspace.** `orchestration-studio init <dir>` creates the files above, with a first system from a template:
- `starter` (the default): a small expense approval;
- `customer-onboarding`;
- `transaction-processing`;
- `notification-platform`.

Run `init` in an existing directory, such as a repository you already have, and it adds only the files that are missing. It never overwrites or merges a file; where an existing one lacks something, it prints the change to make.

| Option | Effect |
|---|---|
| `--template <name>` | The first system's template. |
| `--system <name>` | The first system's directory name. |
| `--with-tests` | Adds vitest, for optional custom tests. |
| `--git` | Runs `git init` (no remote is added). |
| `--package-spec <spec>` | What to write as the dependency instead of the exact running version, e.g. `file:../orchestration-studio-<version>.tgz` to test a package file that isn't published. |

**Several systems.** Add a directory under `systems/`, by hand or by asking your assistant; it appears in the interface immediately. To add an example, run `npx orchestration-studio init --template <name>` in the workspace: it adds that system if `systems/<name>/` is free (`--system <other-name>` otherwise), and changes nothing else.

**Versions.** The workspace pins one exact framework version in `package.json`. That version runs the CLI, the interface and the engine, and its documentation is installed with it, so your assistant always reads the docs that match. A copy of the CLI run from elsewhere hands the command to the workspace's own version.

To upgrade, install the new version (`latest`, or a specific version such as `1.2.0`) and test:

```sh
npm install --save-dev --save-exact orchestration-studio@latest
npx orchestration-studio test
```

The changelog in the source repository lists what changed in each version.

**Version control.** The workspace is yours: commit `systems/` and the workspace files, and branch and review changes as you would any other project. `node_modules/` is ignored by the generated `.gitignore`.

## Working with an AI assistant

Orchestration Studio is designed to be driven by an AI coding assistant, such as Claude Code, that can read and edit files in the workspace and run commands.

1. Open the workspace in your assistant. `AGENTS.md` tells it what the workspace is, which files to change, and which commands to run before it reports back. It also links the installed modelling guide and reference. `CLAUDE.md` imports `AGENTS.md`, for Claude Code.
2. Keep `npm run open` running, so you can watch the diagram change as the assistant edits.
3. Describe the change in business terms. For example: "Hold transactions over 5,000 for manual review", "Retry the stock check up to three times when it times out", or "Add a scenario where the payment is declined".
4. The assistant edits `system.json`, `requirements.md` and `scenarios.json` (and `presentation.json` if the system has one), then runs `validate`, `test` and `simulate`. If the change needs something the definition format can't express, it should say so and offer alternatives instead of working around it.
5. Review the diagram and the scenarios, ask for adjustments, and commit when you're happy.

You don't need to read or write JSON, but you can: everything is plain files.

**Your data and the assistant.** Orchestration Studio runs locally (see "Privacy" in the README). Your AI assistant is a separate product: whatever it reads, including your system definitions and requirements, is processed under that assistant's terms, typically by its provider's servers. Keep confidential details out of a workspace you share with an assistant you haven't approved for them.

## The interface

`npm run open`, in the workspace, serves the interface on this computer and opens it in your browser. It runs `orchestration-studio open`, which you can also run as `npx orchestration-studio open` (for example in a repository whose `package.json` has no `open` script). The address is `127.0.0.1:5173` by default; `npm run open -- --port <n>` uses another port, and `--no-browser` doesn't open a browser.

Open the interface from the browser that `open` starts, or by typing the address it prints. For your protection, the local server refuses requests that come from other websites, so a link to the address on another web page (a wiki, a chat message, a rendered README) shows "Forbidden" instead of the interface. It runs the simulation engine in your browser. The local server only supplies the workspace's system files; it has no simulation logic and saves nothing. Press Ctrl+C to stop it.

### Systems, scenarios and the diagram

- Every `systems/<name>/` with a `system.json` appears in the **System** picker, and its scenarios in the **Scenario** picker.
- The definition is drawn as a diagram with automatic layout, vertical or horizontal.
  - Node types differ by shape. Yes/no decisions label their branches `true` and `false`. Multi-way decisions draw one labelled arrow per case or rule.
  - Ownership is shown as coloured component chips.
  - A service call with a retry policy has a "↻ up to N attempts" badge.
- After a run, the executed path is highlighted with step numbers, and steps that didn't run are faded.
- **Toolbar** (icon buttons; hover for each one's name): **Workflow / Swimlanes**, **Collapse all / Expand all** (subprocesses), **Full workflow / Executed path only**, **Vertical / Horizontal**, **Curved / Rectangular** arrows (each mode remembers its own), **Fit** and **Fit executed path**.

### Running scenarios

There is no Run button. The result is recomputed whenever the definition, the scenario or an input changes.

- **Inputs** are generated from the system's input fields.
- **Mocked responses** follow each operation's contract.
  - Pick a status, and you see exactly that status's fields: typed controls, dropdowns for declared values, and a present/absent switch for optional fields.
  - A response that breaks the contract is flagged at its field, and the simulation stops with `INVALID_SCENARIO`.
- **Response sequences:** "Respond differently on each call" gives an operation one response per call (Call 1, Call 2, …). Use it to test retries, or a service that fails and then recovers.
  - Calls can be added, removed and reordered.
  - "Use for every call" goes back to a fixed response.
  - The card says whether the mock is a "fixed response" or a sequence. A call beyond the end of a sequence stops the simulation, rather than repeating the last response.
- **Advanced options** let you omit inputs, enter raw JSON, add fields outside the contract, or edit a response as JSON, for example to reproduce a contract error.
- **Reset to scenario** discards your temporary edits. Edits made in the interface are never written to disk. To keep a configuration, ask your assistant to add it as a scenario.
- The result shows a **business outcome** (such as `accepted` or `pending_review`, with its reason) separately from a **simulation error** (the definition or scenario could not be executed). An unmodified scenario is also checked against its expectations (✓/✗).

### Waiting for events

A workflow with a `wait` step stops there until an external event arrives. The step is marked "waiting", and a card lets you **send** the event with its payload. The run then continues from where it stopped. It is not re-run.
- Send different events from the same pause to explore alternatives.
- **Restart simulation** starts a fresh run.
- Advanced options let you send any declared event, or raw JSON, to see how a wrong one is rejected.

A continued run is discarded, with a notice, when the definition, the scenario file or the run configuration changes.

### Trace, Node and State

The results panel has three tabs:
- **Trace** lists every step in order:
  - each decision with its values and the branch taken (conditions that were not evaluated are struck through);
  - each service call with its request, its response and where the response came from ("call #2" counts across the whole run);
  - each retry attempt;
  - each state change.
- **Node** (or **Subprocess**) shows the selected node's definition and what it did in this run. Select a node by clicking it in the diagram.
- **State** shows the final state, or the state at the pause.

### Live updates

Edits to `system.json`, `scenarios.json` and `presentation.json` appear without a reload. That includes new and deleted systems.
- Your temporary edits are kept while they still fit the new definition. Anything that no longer fits is dropped and announced in a banner.
- The system on screen stays selected, with its scenario and your edits, while other systems are added, changed or removed. If the system on screen is removed, the first remaining system is shown, and a banner says so.
- A briefly invalid file shows the last valid diagram, dimmed, with its errors.
- If the connection to the local server drops, a banner marks everything as possibly out of date until it reconnects.

### Presenter mode

The **Workspace / Presenter** switch changes only how the system is shown. Both share the same simulation.

- **Workspace** is the detailed view: simulation controls and the Trace, Node and State tabs.
  - Drag a side panel's inner edge to resize it (or focus the edge and use the arrow keys). Double-click the edge to return to the default width. Each panel can also be hidden and shown again with the panel buttons at either end of the diagram toolbar.
  - The map in the diagram's top-right corner shows the whole workflow; drag or scroll in it to move around. **−** minimises it to a **Map** button, which reopens it.
- **Presenter** is for screen sharing with stakeholders: a full-width canvas, large business labels, subprocesses collapsed, and a concise outcome banner.
  - **Group outcomes by result** draws all outcomes with the same result (for example every "rejected") as one, lists the reasons, and highlights the one reached.
  - **Show details** reveals step numbers, conditions and service calls.
  - **Adjust scenario** opens the input and mock editors in a drawer, so you can answer "what if…?" live.
  - `#/<system>/<scenario>?mode=presenter` opens Presenter directly.

### Subprocesses and swimlanes

- **Subprocesses** come from an optional `presentation.json` that groups related steps into business-level steps, such as "Verify account".
  - A collapsed subprocess is one node, highlighted when any of its steps ran. Its exits keep their business labels.
  - Expand it to see the steps inside. Its **Subprocess** tab lists them, with their step numbers, and the exit taken.
  - Groupings never change the simulation.
- **Swimlanes** give each component its own lane. Each step sits in the lane of the component that owns it. A service call is drawn as an arrow to an operation pill in the target component's lane. The pill means "this operation was called (mocked)"; it is not a step of the workflow.

### Exporting the diagram

The **Export** button (download icon), between the Workspace / Presenter switch and the theme switch, saves the diagram as a file.
- **Format:** **PDF** (one page the size of the diagram), **SVG** or **JPG**. The SVG reproduces the on-screen look exactly in browsers; design tools that don't support embedded HTML may show it incompletely, so use the PDF or JPG there.
- **Contents:**
  - **Full workflow:** every step, with the executed path highlighted.
  - **Executed path only:** just the steps that ran (available once a run has a path).
  - **Current view:** exactly the area on screen, at its current zoom.
- **Look:** **Workspace** or **Presenter**, with that mode's own layout, arrows, expanded or collapsed subprocesses, details and grouped outcomes, whichever mode is on screen. **Current view** always uses the mode on screen.
- Exports always use the light theme. The file is made in your browser and downloaded directly; nothing is uploaded or written to the workspace. It is named after the system, scenario, contents and look, for example `transaction-processing-successful-transaction-executed-path-presenter.pdf`.
- Export is unavailable while a definition file is invalid.

### Light and dark themes

The theme switch at the right of the top bar (**Auto** monitor, **Light** sun, **Dark** moon) sets the colour theme in both modes.
- **Auto**, the default, follows your browser or operating-system setting and changes with it.
- **Light** or **Dark** overrides that setting. The choice is remembered in this browser only (its local storage), never in the workspace. Choose **Auto** to go back to the browser default.

The interface supports current desktop Chrome, Edge, Firefox and Safari, at 1280 px wide or more. It isn't designed for mobile.

## Testing

| Command | What it checks |
|---|---|
| `npx orchestration-studio validate` | Every system, scenario file and presentation file. It uses the same checks as the interface, and warnings (unreachable steps, unreachable branches, a retry on every status) fail it too. `--system <name>` limits it to one system. |
| `npx orchestration-studio test` | `validate`, then every scenario's expectations, then any custom `systems/<name>/*.test.ts` files. |
| `npx orchestration-studio test --scenarios-only` | `validate` and the scenarios only. |
| `npx orchestration-studio simulate <scenario> --system <name>` | Runs one scenario and prints its trace, state changes, outcome and whether the expectations were met (`--json` prints the raw result). `--system` can be left out in a workspace with one system. |
| `npx orchestration-studio list --system <name>` | Lists a system's scenarios. |

The commands exit with 0 on success, 1 on failures (an invalid system or unmet expectations) and 2 on usage or workspace errors, so they can run in CI.

**Scenarios are the main way to test.** Each one states the expected outcome and, optionally, the final state, the service calls made, and the steps visited or skipped. They need no code.

**Custom tests are code.** A `<name>.test.ts` file is TypeScript that `test` runs with vitest (`init --with-tests` adds it), with your user's permissions. Review custom tests you didn't write before running `test`. `test --scenarios-only` never runs them, and neither does `open` or `validate`.

## Command reference

| Command | |
|---|---|
| `orchestration-studio init [dir]` | Create a workspace, or add the missing workspace files to an existing directory (see "Workspaces"). |
| `orchestration-studio open [dir]` | Serve the interface on 127.0.0.1. `--port <n>`, `--no-browser`. |
| `orchestration-studio validate [dir]` | Check systems, scenarios and presentation files. `--system <name>`. |
| `orchestration-studio test [dir]` | Validate, run scenarios, then custom tests. `--system <name>`, `--scenarios-only`. |
| `orchestration-studio simulate <scenario>` | Run one scenario and print its trace. `--system <name>`, `--json`. |
| `orchestration-studio list` | List a system's scenarios. `--system <name>`. |
| `orchestration-studio docs` | Show where this version's user guide, modelling guide and reference are installed. |
| `orchestration-studio --version`, `--help` | |
