import { describe, expect, it } from "vitest";
import { validatePresentation } from "./presentation";
import { referencePresentation, referenceRaw, sameTargetSystem, validated } from "./test-fixtures";

const reference = validated(referenceRaw());

/** Validate the reference presentation after applying a change to it. */
function check(change: (p: any) => void) {
  const p = referencePresentation();
  change(p);
  return validatePresentation(reference, p);
}
const messages = (r: ReturnType<typeof check>) => r.problems.map((p) => `${p.path}: ${p.message}`);

describe("validatePresentation", () => {
  it("accepts valid metadata and works out each entry and owner", () => {
    const r = validatePresentation(reference, referencePresentation());
    expect(r.problems).toEqual([]);
    expect(r.subprocesses.map((s) => [s.id, s.entry, s.component])).toEqual([
      ["validate", "check-amount", "transaction-service"],
      ["funds", "get-balance", "transaction-service"],
      ["compliance", "screen-compliance", "transaction-service"],
      ["settle", "reserve-funds", "transaction-service"],
    ]);
  });

  it("treats a missing file as no subprocesses", () => {
    expect(validatePresentation(reference, undefined)).toEqual({ subprocesses: [], problems: [] });
  });

  it("F1: rejects unknown keys, wrong shapes and reserved keys for the whole file", () => {
    expect(messages(validatePresentation(reference, { subprocess: [] }))[0]).toMatch(/subprocess/);
    const typo = check((p) => (p.subprocesses[0].nodez = []));
    expect(typo.subprocesses).toEqual([]);
    expect(messages(typo).join()).toMatch(/subprocesses\[0\]/);
    expect(validatePresentation(reference, JSON.parse('{"__proto__": {}, "subprocesses": []}')).problems[0]!.message).toMatch(/reserved/);
  });

  it("S1: rejects duplicate ids and ids that equal a node id", () => {
    const dup = check((p) => (p.subprocesses[1].id = "validate"));
    expect(dup.subprocesses.map((s) => s.id)).toEqual(["compliance", "settle"]);
    expect(messages(dup)).toContain('subprocesses[1] (validate).id: duplicate subprocess id "validate"');
    const clash = check((p) => (p.subprocesses[1].id = "check-funds"));
    expect(messages(clash)).toEqual(['subprocesses[1] (check-funds).id: "check-funds" is already a node id; subprocess ids must differ from node ids']);
  });

  it("S2/S3: requires a label, at least two distinct nodes, all existing", () => {
    expect(messages(check((p) => (p.subprocesses[0].label = " ")))[0]).toMatch(/label: must not be empty/);
    expect(messages(check((p) => (p.subprocesses[1].nodes = ["get-balance"])))[0]).toMatch(/at least 2 nodes/);
    expect(messages(check((p) => p.subprocesses[1].nodes.push("get-balance")))).toContain('subprocesses[1] (funds).nodes[4]: node "get-balance" is listed twice');
    const stale = check((p) => (p.subprocesses[1].nodes[1] = "record-balanse"));
    expect(messages(stale)).toEqual(['subprocesses[1] (funds).nodes[1]: unknown node "record-balanse" (not in system.json)']);
    expect(stale.subprocesses.map((s) => s.id)).toEqual(["validate", "compliance", "settle"]);
  });

  it("S4: rejects trigger and outcome members", () => {
    expect(messages(check((p) => p.subprocesses[0].nodes.unshift("receive-transaction")))[0]).toMatch(/"receive-transaction" is a trigger node/);
    expect(messages(check((p) => p.subprocesses[3].nodes.push("accepted")))[0]).toMatch(/"accepted" is an outcome node/);
  });

  it("S5: disables BOTH overlapping subprocesses", () => {
    const r = check((p) => p.subprocesses[1].nodes.push("check-currency"));
    expect(r.subprocesses.map((s) => s.id)).toEqual(["compliance", "settle"]);
    expect(messages(r)).toContain('subprocesses[0] (validate).nodes[1]: node "check-currency" also belongs to subprocess "funds"; subprocesses must not overlap');
    expect(messages(r)).toContain('subprocesses[1] (funds).nodes[4]: node "check-currency" also belongs to subprocess "validate"; subprocesses must not overlap');
  });

  it("S6: rejects members with different owning components", () => {
    const raw = sameTargetSystem();
    raw.components.push({ id: "other", label: "Other" });
    raw.nodes[1].component = "svc";
    raw.nodes[2].component = "other";
    const r = validatePresentation(validated(raw), { subprocesses: [{ id: "g", label: "G", nodes: ["call", "check"] }] });
    expect(r.problems[0]!.message).toMatch(/different components \(svc, other\)/);
  });

  it("S7: rejects an ambiguous entry, naming every entry and its sources", () => {
    // check-currency is entered from check-amount, and reject-invalid-amount also from check-amount.
    const r = check((p) => (p.subprocesses[0].nodes = ["check-currency", "reject-invalid-amount"]));
    expect(messages(r)[0]).toBe(
      'subprocesses[0] (validate).nodes: ambiguous entry: the flow enters at "check-currency" (from "check-amount") and "reject-invalid-amount" (from "check-amount"); a subprocess must have a single entry node',
    );
  });

  it("S7: rejects a subprocess that nothing enters", () => {
    const raw = referenceRaw();
    raw.nodes.push(
      { id: "orphan-a", type: "stateUpdate", label: "A", component: "transaction-service", set: { status: { value: "x" } }, next: "orphan-b" },
      { id: "orphan-b", type: "stateUpdate", label: "B", component: "transaction-service", set: { status: { value: "y" } }, next: "rejected" },
    );
    const r = validatePresentation(validated(raw), { subprocesses: [{ id: "g", label: "G", nodes: ["orphan-a", "orphan-b"] }] });
    expect(r.problems[0]!.message).toMatch(/no transition from outside the subprocess enters it/);
  });

  it("S8: rejects members that cannot be reached from the entry inside the group", () => {
    // An (unreachable) loop of two nodes that nothing outside enters, grouped with get-balance.
    const raw = referenceRaw();
    raw.nodes.push(
      { id: "orphan-a", type: "stateUpdate", label: "A", component: "transaction-service", set: { status: { value: "x" } }, next: "orphan-b" },
      { id: "orphan-b", type: "stateUpdate", label: "B", component: "transaction-service", set: { status: { value: "y" } }, next: "orphan-a" },
    );
    const r = validatePresentation(validated(raw), { subprocesses: [{ id: "g", label: "G", nodes: ["get-balance", "record-balance", "orphan-a", "orphan-b"] }] });
    expect(r.problems.map((p) => p.message)).toEqual([
      'not connected: "orphan-a", "orphan-b" cannot be reached from the entry "get-balance" within the subprocess',
    ]);
  });

  it("allows internal cycles", () => {
    const raw = sameTargetSystem();
    raw.nodes[2].component = "svc";
    raw.nodes[2].onFalse = "call"; // check → call loops back
    const loop = validatePresentation(validated(raw), { subprocesses: [{ id: "g", label: "G", nodes: ["call", "check"] }] });
    expect(loop.problems).toEqual([]);
  });

  it("S9: rejects a subprocess that can never be left", () => {
    const raw = sameTargetSystem();
    raw.nodes[2].component = "svc";
    raw.nodes[2].onTrue = "call";
    raw.nodes[2].onFalse = "call";
    raw.nodes.push({ id: "end", type: "outcome", label: "End", result: "end" });
    const r = validatePresentation(validated(raw), { subprocesses: [{ id: "g", label: "G", nodes: ["call", "check"] }] });
    expect(r.problems.map((p) => p.message)).toContain("no transition leaves the subprocess");
  });

  it("S10: exit labels must name a real exit target, once", () => {
    expect(messages(check((p) => (p.subprocesses[0].exits = [{ to: "accepted", label: "x" }])))).toEqual([
      'subprocesses[0] (validate).exits[0].to: no member transitions to "accepted", so there is no such exit',
    ]);
    expect(messages(check((p) => (p.subprocesses[0].exits = [{ to: "check-currency", label: "x" }])))[0]).toMatch(/inside the subprocess/);
    expect(messages(check((p) => (p.subprocesses[0].exits = [{ to: "nope", label: "x" }])))[0]).toMatch(/unknown node "nope"/);
    expect(messages(check((p) => p.subprocesses[0].exits.push({ to: "rejected", label: "again" })))[0]).toMatch(/labelled more than once/);
    expect(messages(check((p) => (p.subprocesses[0].exits = [{ to: "get-balance", label: "Valid" }])))).toEqual([]);
  });

  it("never mutates the definition or the raw metadata", () => {
    const raw = referencePresentation();
    const before = JSON.stringify([reference, raw]);
    validatePresentation(reference, raw);
    expect(JSON.stringify([reference, raw])).toBe(before);
  });
});
