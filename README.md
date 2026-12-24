# Orchestration Studio

An AI-native environment for designing, simulating and communicating how systems behave.

You describe a change to a system in plain language ("hold large transactions for manual review"). Your AI coding assistant turns it into an edit to a **declarative system prototype**. Orchestration Studio **simulates** the prototype against scenarios, **tests** every expected outcome, and shows it as a **live diagram** you can present to stakeholders. It is built for platform and technical product managers who need to reason about service interactions, failures and business rules before anything is built.

**What it is not:**
- a production workflow or orchestration engine;
- a programming language or a low-code platform;
- a replacement for integration testing;
- just a diagramming tool.

Services are deterministic mocks, nothing real is called, and a prototype says nothing about whether real services behave the way it assumes.

## Why

Product teams prototype user interfaces before building them. Platform products have no screens to mock up: their behaviour is in the interactions between services, in what happens when one fails, and in the business rules that decide each outcome. Teams usually capture that behaviour in documents and static diagrams, which can't be run, and which drift from what is built.

An Orchestration Studio prototype is a small, precise model of that behaviour:
- **executable:** every scenario runs and shows its full trace;
- **testable:** each business rule is demonstrated by a scenario with an expected outcome;
- **presentable:** the same model is a diagram you can walk stakeholders through, changing inputs and service responses live.

Because the model is plain JSON with a fixed vocabulary, an AI assistant can edit it reliably from a business description, and you can review the result by running it rather than by reading code.

## Quickstart (about 5 minutes)

You need Node.js 22.12 or newer, and npm.

```sh
npx orchestration-studio@latest init my-systems --template transaction-processing
cd my-systems
npm install
npm run open
```

`init` creates a **workspace**, a directory of your own that pins the exact framework version it was created with, with one example system: transaction processing (account checks, balance, fraud scoring, compliance and a ledger). `npm run open` starts the interface on your computer and opens it in your browser. If no browser opens, open the address it prints (`127.0.0.1:5173` by default) yourself.

1. In the **Scenario** picker, choose **high-fraud-risk**. The diagram highlights the path the transaction took, and the result is **pending_review** (`high_fraud_risk`).
2. In the mocked responses, open **Score fraud risk** and change `riskScore` from 95 to 20. The simulation reruns immediately: the transaction now continues through compliance screening and is **accepted**.
3. Open the **Trace** tab to see each step: the decisions with their values, each service call with its request and response, and each change to state.
4. Click **Reset to scenario** to go back.

## Your first change with an AI assistant

Leave the interface open and open the `my-systems` directory in your AI coding assistant, such as Claude Code. The workspace's `AGENTS.md` (and `CLAUDE.md`, for Claude Code) tells the assistant how to work there, and points it at the modelling guide installed with the framework.

Then ask, in business terms:

> Hold any transaction of 5,000.00 or more for manual review, with the reason `large_amount`, before fraud scoring. Add scenarios for just below and exactly at the limit.

As the assistant edits `system.json`, the diagram updates live. It should also update `requirements.md` and `scenarios.json`, and run:

```sh
npx orchestration-studio validate
npx orchestration-studio test
```

Review the change in the interface, try the new scenarios, and ask for adjustments. When you're happy, commit the workspace to Git.

## Present it

Switch to **Presenter** in the top bar for screen sharing. It shows a full-width diagram with business labels and a concise outcome banner.
- **Group outcomes by result** shows every "pending review" outcome as one, with each reason listed and the one reached highlighted.
- **Show details** reveals step numbers, conditions and service calls.
- **Adjust scenario** opens the input and mock editors, to answer "what if the fraud service is down?" live.

## Workspaces

A workspace is any directory with a `systems/` directory. Each system is one directory, `systems/<name>/`, holding `system.json` (the definition), `scenarios.json`, `requirements.md` and optionally `presentation.json` (diagram groupings).

- **It's yours.** It contains no framework source. Keep it in its own Git repository, alongside other files if you like.
- **Version pinned.** `package.json` pins one exact framework version. That version runs your CLI, interface and engine, and its documentation is installed with it.
- **More systems.** Add a directory under `systems/` (or ask your assistant to); it appears in the interface immediately.
- **`init` in an existing repository** only adds missing files. It never overwrites or merges anything.

The [user guide](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/docs/user-guide.md) covers workspaces, upgrading, the interface and testing in detail.

## Commands

Run from inside a workspace.

| Command | What it does |
|---|---|
| `npx orchestration-studio init [dir]` | Create a workspace, or add the missing workspace files to an existing directory. `--template starter` (default), `customer-onboarding`, `transaction-processing` or `notification-platform`; `--system <name>`, `--with-tests`, `--git`, `--package-spec <spec>`. |
| `npx orchestration-studio open` | Serve the interface on 127.0.0.1 and open it. `--port <n>`, `--no-browser`. |
| `npx orchestration-studio validate` | Check every system, scenario file and presentation file. `--system <name>`. |
| `npx orchestration-studio test` | Validate, run every scenario's expectations, then any custom tests. `--system <name>`, `--scenarios-only`. |
| `npx orchestration-studio simulate <scenario>` | Run one scenario and print its trace. `--system <name>`, `--json`. |
| `npx orchestration-studio list` | List a system's scenarios. `--system <name>`. |
| `npx orchestration-studio docs` | Show where this version's guides are installed. |

`validate`, `test` and `simulate` exit with 0 on success, 1 on failure and 2 on usage errors, so they can run in CI.

## Privacy: what runs where

**Orchestration Studio runs on your machine.**
- `open` listens on 127.0.0.1 only and accepts only requests addressed to it. It is read-only, and serves only the built interface and the files `systems/<name>/{system,scenarios,presentation}.json`. Symbolic links are not followed.
- Simulation runs in your browser.
- The only thing the interface keeps in your browser is an explicit Light or Dark theme choice (local storage). Nothing about your systems is stored. Diagram exports are made in your browser and downloaded directly.
- There is no telemetry, no account, and the framework makes no outbound requests.

**Your AI assistant is a separate product.** Whatever it reads, including your system definitions and requirements, is processed under that assistant's terms, typically on its provider's servers. Keep confidential details out of a workspace unless your assistant is approved for them.

**Custom tests are code.** Workspace files are data, except optional `*.test.ts` files, which `test` runs with your user's permissions. `test --scenarios-only`, `validate` and `open` never run them. Review tests you didn't write before running `test`.

## Limitations

Orchestration Studio models behaviour at the level a product conversation needs. By design:
- Services are mocks. A mock can return a different response on each call, but responses cannot depend on the request's content or on time.
- Retries are immediate (no delays or backoff). Waits are for one declared event: there are no timeouts, "any of several events" waits or parallel branches.
- State, requests and responses are flat records of primitive values. There are no lists and no iteration.
- The interface is read-only: you change systems through their files (or your assistant), not by editing the diagram.

The [reference](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/docs/reference.md) lists the full vocabulary and its limits. A request it can't express is reported as such, rather than worked around.

## Compatibility

- **Node.js:** 22.12 or newer (the 22, 24 and 26 release lines).
- **Verified:** Linux, macOS and Windows, each with Node.js 22, 24 and 26. Continuous integration runs the end-to-end package test (install, init, validate, test, open) on every combination, on GitHub's standard runners (Ubuntu x64, macOS on Apple silicon, Windows x64).
- **Checked by hand so far only on macOS:** the interface in the browser. Linux and Windows are covered by the automated tests, which include the local server, but not yet by a manual browser check.
- **Browsers:** current desktop Chrome, Edge, Firefox and Safari, at 1280 px wide or more.

## Documentation

| Document | For |
|---|---|
| [User guide](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/docs/user-guide.md) | Workspaces, working with an AI assistant, the interface, testing and every command. |
| [Modelling guide](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/docs/modelling-guide.md) | How systems are modelled: principles, workflow and conventions. Your assistant reads it; it is worth reading yourself. |
| [Reference](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/docs/reference.md) | The complete definition, scenario and result format, and the programmatic API. |
| [Changelog](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/CHANGELOG.md) | Changes in each release. |

The guides are installed with the framework, matching its version: `npx orchestration-studio docs` shows where.

## Contributing

Orchestration Studio is developed in the open at [github.com/alokjkumar/orchestration-studio](https://github.com/alokjkumar/orchestration-studio). To report a bug or suggest a change, open an issue there. To work on the framework itself, see [CONTRIBUTING.md](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/CONTRIBUTING.md). Report security problems privately, as described in [SECURITY.md](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/SECURITY.md).

## License

[MIT](https://github.com/alokjkumar/orchestration-studio/blob/v1.0.0/LICENSE) © 2026 Alok Kumar.

The browser interface bundles third-party open-source packages (among them React, React Flow, dagre, Lucide and html-to-image) under the MIT, ISC and BSD-3-Clause licences. Their licence texts are installed with the package in `dist/web/THIRD-PARTY-LICENSES.md`.
