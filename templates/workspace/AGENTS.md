# AGENTS.md

Instructions for AI coding assistants working in this directory.

This is an **Orchestration Studio workspace**: prototypes of how systems behave, described as declarative JSON and simulated by the `orchestration-studio` package (pinned in `package.json`). The framework's source code is not part of this workspace and is not needed.

## Your job here

Product managers describe system changes in natural language. You turn them into edits to the files in `systems/<name>/`:

- `system.json`: the definition (components, service contracts, input, state, workflow).
- `scenarios.json`: declarative scenarios with expected outcomes. This is how systems are tested.
- `requirements.md`: the business rules in prose. Keep it in step with `system.json`.
- `presentation.json` (optional): business-level groupings for the diagram. Display only.
- `<name>.test.ts` (optional): custom cross-scenario invariants.

## Rules

- Change only files under `systems/`, unless the user asks otherwise.
- Never edit anything in `node_modules/`, including the framework itself. If a request can't be expressed with the definition vocabulary (see the modelling guide), stop, explain what is missing, offer a definition-only workaround if one exists, and let the user decide. Don't work around the framework.
- Keep JSON files valid after every write where practical: the interface (`npx orchestration-studio open`) updates live as you edit.
- Before reporting work as done, run:
  - `npx orchestration-studio validate`
  - `npx orchestration-studio test` (scenarios, plus custom `*.test.ts` files if the workspace has them; `--scenarios-only` skips those)
  - `npx orchestration-studio simulate <scenario> --system <name>` for the scenarios you touched.
- Custom `*.test.ts` files are code that runs on this machine. Only add or run them when the user wants them.

## Modelling guide and reference (match the installed framework version)

Read both before changing a system. They are installed with the framework:

- `node_modules/orchestration-studio/dist/docs/modelling-guide.md`: principles, workflow and conventions.
- `node_modules/orchestration-studio/dist/docs/reference.md`: the complete definition format.

@node_modules/orchestration-studio/dist/docs/modelling-guide.md
@node_modules/orchestration-studio/dist/docs/reference.md

If those files are missing, run `npm install`. `npx orchestration-studio docs` prints their location.
