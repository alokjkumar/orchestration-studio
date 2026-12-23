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
- README "Known limitations (Phase 3, milestone 2)" is updated.
