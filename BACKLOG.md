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

### Verify Linux and Windows

**Found in:** v1.0 external workspaces.

**Problem.** The package acceptance test (`npm run test:acceptance`) was run on macOS (arm64) with Node 20.20, 22.19 and 24.8. The Linux run (`ACCEPTANCE_DOCKER=1`, Node 20 and 22 containers holding only the tarball) is scripted but was not run, because Docker was not running. Windows was not tested at all. The code avoids POSIX-only behaviour: `O_NOFOLLOW` is used where it exists, the browser is opened with `start` on Windows, and paths are built with `node:path`. Three things are unverified on Windows: symlink and permission behaviour, `fs.watch` recursion and `npx` shims. The acceptance script itself is bash.

**Done when:** the acceptance test passes in Linux containers and on a Windows machine, through a PowerShell port of `acceptance-workspace.sh` or Git Bash.

### Type declarations for NodeNext consumers

**Problem.** `dist/types` uses extensionless relative imports, so editors resolve them only with `moduleResolution: "Bundler"`. The scaffolded `tsconfig.json` sets that, but a workspace using `NodeNext` would see type errors. Runtime is unaffected.

**Done when:** the declarations resolve under both, e.g. with `.js` extensions in engine imports or a bundled `.d.ts`.

### Before publishing to npm

**Done when:**
- `"private": true` is removed;
- the quickstart and install instructions are switched from the tarball to the registry (`npx orchestration-studio init`): `README.md`, `docs/user-guide.md` ("Versions") and `templates/workspace/README.md` ("Upgrading");
- `package.json` has `repository`, `homepage` and `bugs`, and the README's documentation links are absolute links to the tagged release (`…/blob/v<version>/docs/…`), so they work on the npm page;
- `SECURITY.md` names a security contact;
- the repository's history is reviewed before it is made public: design plans were committed under `.claude/plans/` before 1.0.0 and remain in the history;
- the package name is checked for availability;
- the acceptance test is run against a registry install (e.g. a local registry such as Verdaccio) as well as the tarball.

