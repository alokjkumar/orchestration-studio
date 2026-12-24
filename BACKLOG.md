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

### Adding a system can switch the view away from the one in use

**Found in:** 1.0.0 release-candidate workspace acceptance (2026-12-24).

**Problem.** When the interface is opened without a `#/<system>/<scenario>` hash (the usual case after `open`), the selected system is not recorded, and the view shows whichever system sorts first. Adding a system whose directory sorts earlier (for example `init --template starter --system expenses` beside `transaction-processing`) switches the view to it, and the session (inputs, mocks, the selected scenario) is lost without a notice. The cause is in `web/src/App.tsx`: `selectedDir` stays `null` until a system is picked explicitly.

**Done when:** the system on screen stays selected when others are added or removed (only the disappearance of the selected system changes it, with its existing notice), and a test covers it.

## Packaging and workspaces (v1.0)

### Verify Linux and Windows

**Found in:** v1.0 external workspaces.

**Problem.** The package acceptance test is now plain Node.js (`scripts/acceptance.ts`, `scripts/acceptance-workspace.mjs`), and CI runs it on Linux, macOS and Windows with Node.js 22, 24 and 26 (`.github/workflows/ci.yml`). It has passed only on macOS so far, because CI can't run until the repository is on GitHub. On Windows, symlink (junction) handling, `fs.watch` recursion and `npx` shims are exercised for the first time there. Manual browser and user-experience checks on Linux and Windows are separate, and still to do.

**Done when:** the CI matrix passes on all three platforms, the README's "Compatibility" section lists them, and the manual checks are done.

### Opening the interface from a link on another site shows "Forbidden"

**Found in:** 1.0.0 release-candidate workspace acceptance (2026-12-24).

**Problem.** The local server rejects every request whose `Sec-Fetch-Site` is `cross-site`, including a top-level navigation to the interface. A user who clicks a `http://127.0.0.1:5173/` link on another page (for example the README rendered on GitHub or npmjs.com, or an internal wiki) gets a plain "Forbidden" page. Typing the URL, a bookmark, or the browser opened by `open` all work (`Sec-Fetch-Site: none`). The relevant code is `rejectRequest` in `cli/workspace/api.ts`, applied to static files in `server.ts`.

**Done when:** a cross-site top-level navigation (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`, GET) to the interface's HTML is served, while the API (`/api/*`) and other cross-site requests stay rejected. Serving the static page is safe: its content is public, a cross-site page cannot read the response, and `frame-ancestors 'none'` prevents framing. Server tests and the acceptance test cover both cases.

### Type declarations for NodeNext consumers

**Problem.** `dist/types` uses extensionless relative imports, so editors resolve them only with `moduleResolution: "Bundler"`. The scaffolded `tsconfig.json` sets that, but a workspace using `NodeNext` would see type errors. Runtime is unaffected.

**Done when:** the declarations resolve under both, e.g. with `.js` extensions in engine imports or a bundled `.d.ts`.

### Before publishing to npm

The remaining steps are in `RELEASING.md` ("The first release"): prepare and verify the filtered public history; create and configure the repository; make it public and pass the full CI matrix; remove `"private": true`; tag; publish manually (rechecking the package name); then set up trusted publishing.

**Also open:** a test against a registry install before the first publication (for example a local Verdaccio registry). Until then, the check after publishing in `RELEASING.md` covers it.

### A short demonstration in the README

**Problem.** The README describes the live diagram in words only. A short GIF (under 1 MB) after the introduction, showing a mocked fraud score edited from 95 to 20, the simulation rerunning, and a switch to Presenter, would show the value at a glance. Don't add a placeholder.

**Done when:** the GIF is in the repository and linked from the README at the release tag, and the package audit still passes (the README is shipped; the image is not).
