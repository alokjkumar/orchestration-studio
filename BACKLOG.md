# Backlog

Known gaps and follow-up work, not yet scheduled. Each item says what is wrong, why it matters and what "done" looks like.

## Workflow interface

### Cross-component edge routing in swimlanes

**Found in:** Phase 3, milestone 2 (Presenter mode, v0.4.0).

**Problem.** In the swimlane layout, each lane keeps dagre's arrangement of its own nodes, so edges between two nodes owned by the **same** component keep dagre's routes, which avoid nodes. An edge between nodes owned by **different** components has no dagre route after the lanes are separated. It is drawn as a simple step route (`getSmoothStepPath`) from the source's bottom to the target's top, which can cross other nodes, lanes or labels.

**Why it matters.** It doesn't affect today's example systems: in both, every node belongs to the orchestrating component, and other components appear only as call stubs. A system in which several components own workflow steps, for example a workflow handed from one service to another, would show crossing edges. Those diagrams could be hard to read or misleading.

**Done when:**
- Cross-lane edges are routed so they don't pass through nodes, call stubs or edge labels. Possible approaches: an orthogonal router with obstacle avoidance, or dagre ranking with lane constraints. Any new dependency needs approval.
- There is a **representative multi-owner workflow test**: a system (an inline test system or a new frozen fixture, not an edit to `tests/fixtures/reference-flow.json`) where at least three components own nodes. It should include:
  - a hand-off from one component to another and back;
  - a decision whose branches lead to nodes owned by different components;
  - a collapsed subprocess with an exit to another lane.
- Automated checks in `web/src/lib/swimlanes.test.ts` assert, in both directions, collapsed and expanded, that no cross-lane edge route intersects a node or call stub that is not its source or target.
- The interface's known limitations (in `docs/user-guide.md` if any are listed there) are updated.

## Packaging and workspaces (v1.0)

### Check the interface by hand on Linux and Windows

**Found in:** v1.0 external workspaces.

**Problem.** CI runs the end-to-end package test on Linux, macOS and Windows with Node.js 22, 24 and 26 (`.github/workflows/ci.yml`), and the whole matrix passes. Its first full run found a Windows-only bug (a path comparison in the workspace scan), fixed before 1.0.0. The interface itself has only been checked by hand in a browser on macOS: live updates, the diagram, export and Presenter mode on Linux and Windows are covered only as far as the automated tests reach.

**Done when:** a manual browser check of the main journey (open, choose a scenario, edit a mock, a live definition change, export) is done on Linux and on Windows, and the README's "Compatibility" section says so.

### Type declarations for NodeNext consumers

**Problem.** `dist/types` uses extensionless relative imports, so editors resolve them only with `moduleResolution: "Bundler"`. The scaffolded `tsconfig.json` sets that, but a workspace using `NodeNext` would see type errors. Runtime is unaffected.

**Done when:** the declarations resolve under both, e.g. with `.js` extensions in engine imports or a bundled `.d.ts`.

### Test a registry install before publishing

**Found in:** the 1.0.0 release.

**Problem.** The release checks install the packed tarball as a file, not from a registry, so a problem that only shows when npm serves the package (metadata, the `bin` shim, how `npx` resolves it) is found only by the check after publishing in `RELEASING.md`, when the version is already public. 1.0.0 passed that check.

**Done when:** `release:check --stage publish` also publishes the tarball to a local, temporary registry (for example Verdaccio) and runs the workspace acceptance test against it.

### A short demonstration in the README

**Problem.** The README describes the live diagram in words only. A short GIF (under 1 MB) after the introduction, showing a mocked fraud score edited from 95 to 20, the simulation rerunning, and a switch to Presenter, would show the value at a glance. Don't add a placeholder.

**Done when:** the GIF is in the repository and linked from the README at the release tag, and the package audit still passes (the README is shipped; the image is not).
