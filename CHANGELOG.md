# Changelog

All notable changes to Orchestration Studio are recorded here. Versions follow [Semantic Versioning](https://semver.org/): for the definition format, a breaking change is one that makes a valid definition or scenario file invalid, or changes its simulated result.

## 1.0.0 (unreleased)

The first public release.

- **Workspaces.** An installable package with a CLI (`init`, `open`, `validate`, `test`, `simulate`, `list`, `docs`) that works in directories you own, pinned to one exact framework version. Workspaces include `AGENTS.md` and `CLAUDE.md` instructions for AI coding assistants, which point at the version-matched guides installed with the framework.
- **Definition format.** Components and service operations with declared **contracts** (statuses, typed fields, allowed values, ranges, optional fields); decisions as yes/no **conditions** (combinable with `all`, `any`, `not`), **match** (exhaustiveness-checked) and first-match **rules**; declared **retry** policies on service calls; **computed values** (`add`, `subtract`); state updates; outcomes with an optional `set`; and **wait** steps that suspend a run until a declared event arrives.
- **Scenarios.** Inputs, mocked responses (fixed, or one per call), events, and expectations on the outcome, error or suspension, the final state, the number and order of service calls, and the steps visited.
- **Simulation.** A pure, deterministic engine with a full, self-describing trace, suspend and resume at wait steps, and contract checks on every mocked response.
- **Interface.** A live diagram that updates as files change, with the executed path, retries and call counts; contract-driven editors for inputs, mocked responses and events; Workspace and Presenter modes, with outcomes grouped by result; collapsible business-level subprocesses (`presentation.json`); component swimlanes; curved or rectangular arrows; resizable side panels; icon controls with tooltips; export of the full workflow, the executed path or the current view as PDF, SVG or JPG, in either mode's look; and light and dark themes, following the browser or system setting by default.
- **Examples.** Templates for a starter expense approval, customer onboarding, transaction processing and a notification platform.
- **Requirements.** Node.js 22.12 or newer. Tested on Linux, macOS and Windows with Node.js 22, 24 and 26 by continuous integration.
- **Licences.** MIT. The interface's bundled third-party packages and their licences are listed in `dist/web/THIRD-PARTY-LICENSES.md`.
- **Privacy.** The interface server listens on 127.0.0.1 only, is read-only, serves only the system files, and makes no outbound requests. There is no telemetry.

The 1.0.0 release candidates were distributed privately for testing. Their definition format changed before this release. Definitions written for them need rewriting, and `validate` reports each place that needs it.
