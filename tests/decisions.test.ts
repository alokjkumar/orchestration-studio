/**
 * FRAMEWORK TESTS. Decision forms: compound conditions (all / any / not), match (route on
 * one value, exhaustive against declared values) and rules (first true rule wins).
 * Inline systems only (never systems/).
 */
import { describe, expect, it } from "vitest";
import { validateSystem } from "../engine/schema";
import { simulate } from "../engine/simulator";
import type { SimulationResult, TraceEntry } from "../engine/types";

function expectError(result: SimulationResult, code: string) {
  expect(result.status === "error" && result.error.code).toBe(code);
  if (result.status !== "error") throw new Error(`expected ${code}, got ${result.status}`);
  return result.error;
}

/**
 * A customer check: getCustomer answers "active" (with a limit and an optional tier),
 * "blocked", or "unavailable". The decision under test is "route"; every target is an
 * outcome named after it.
 */
function system(route: Record<string, unknown>, targets: string[] = ["a", "b", "c", "d"]): any {
  return {
    id: "decisions",
    name: "Decisions",
    components: [{ id: "svc", label: "Service" }],
    operations: [
      {
        id: "getCustomer",
        component: "svc",
        label: "Get customer",
        response: {
          status: {
            active: { fields: { limit: { type: "integer" }, tier: { type: "string", values: ["gold", "silver"], optional: true } } },
            blocked: {},
            unavailable: {},
          },
        },
        default: { status: "active", limit: 1000 },
      },
    ],
    input: {
      amount: { type: "integer", label: "Amount", default: 100 },
      channel: { type: "string", label: "Channel", default: "web" },
      vip: { type: "boolean", label: "VIP", default: false },
    },
    initialState: { note: null },
    nodes: [
      { id: "start", type: "trigger", label: "Start", next: "get" },
      { id: "get", type: "service", label: "Get customer", target: "svc", operation: "getCustomer", next: "route" },
      { id: "route", type: "decision", label: "Route", ...route },
      ...targets.map((id) => ({ id, type: "outcome", label: id.toUpperCase(), result: id })),
    ],
  };
}

const cmp = (ref: string, op: string, value: unknown) => ({ left: { ref }, op, right: { value } });
const status = (value: string) => cmp("responses.getCustomer.status", "eq", value);
const outcomeOf = (r: SimulationResult) => (r.status === "completed" ? r.outcome.result : r.status === "error" ? `error:${r.error.code}` : "suspended");
const routeEntry = (r: SimulationResult) => r.trace.find((e) => e.nodeId === "route") as Extract<TraceEntry, { nodeType: "decision" }>;
const errorsFor = (def: unknown) => {
  const v = validateSystem(def);
  return v.ok ? [] : v.errors.map((e) => `${e.path}: ${e.message}`);
};

describe("compound conditions", () => {
  // "Eligible if the customer is active AND the amount is within their limit."
  const eligible = {
    condition: { all: [status("active"), { left: { ref: "input.amount" }, op: "lte", right: { ref: "responses.getCustomer.limit" } }] },
    onTrue: "a",
    onFalse: "b",
  };

  it("routes on all of several conditions (and)", () => {
    expect(outcomeOf(simulate(system(eligible), { input: { amount: 1000 } }))).toBe("a");
    expect(outcomeOf(simulate(system(eligible), { input: { amount: 1001 } }))).toBe("b");
    expect(outcomeOf(simulate(system(eligible), { mocks: { getCustomer: { status: "blocked" } } }))).toBe("b");
  });

  it("short-circuits left to right, so a later part may rely on an earlier one", () => {
    // limit exists only for "active": the second part is never read for "blocked".
    const result = simulate(system(eligible), { mocks: { getCustomer: { status: "blocked" } } });
    expect(routeEntry(result)).toMatchObject({
      form: "binary",
      result: false,
      condition: {
        evaluated: true,
        result: false,
        all: [
          { evaluated: true, left: { ref: "responses.getCustomer.status", value: "blocked" }, op: "eq", right: { value: "active" }, result: false },
          { evaluated: false, condition: { left: { ref: "input.amount" }, op: "lte", right: { ref: "responses.getCustomer.limit" } } },
        ],
      },
      transition: { via: "onFalse", to: "b" },
    });
  });

  it("supports any (or) and not, nested", () => {
    const route = {
      condition: { any: [cmp("input.vip", "eq", true), { not: { any: [status("blocked"), status("unavailable")] } }] },
      onTrue: "a",
      onFalse: "b",
    };
    expect(outcomeOf(simulate(system(route), {}))).toBe("a");
    expect(outcomeOf(simulate(system(route), { mocks: { getCustomer: { status: "blocked" } } }))).toBe("b");
    expect(outcomeOf(simulate(system(route), { input: { vip: true }, mocks: { getCustomer: { status: "blocked" } } }))).toBe("a");
    const trace = routeEntry(simulate(system(route), { input: { vip: true } }));
    expect(trace.form === "binary" && trace.condition).toMatchObject({ any: [{ result: true }, { evaluated: false }], result: true });
  });

  it("reports a mistake deep inside a combination at its own location", () => {
    const route = { condition: { all: [status("active"), { not: cmp("input.amount", "about", 1) }] }, onTrue: "a", onFalse: "b" };
    expect(errorsFor(system(route))).toEqual([expect.stringMatching(/^nodes\[2\]\.condition\.all\[1\]\.not\.op: unsupported operator "about"/)]);
  });

  it("rejects empty, mixed and too-small combinations", () => {
    expect(errorsFor(system({ condition: {}, onTrue: "a", onFalse: "b" })).join()).toContain("empty condition");
    expect(errorsFor(system({ condition: { all: [status("active")], any: [status("x"), status("y")] }, onTrue: "a", onFalse: "b" })).join()).toContain("mixes several forms");
    expect(errorsFor(system({ condition: { all: [status("active")] }, onTrue: "a", onFalse: "b" })).join()).toContain('"all" needs at least two conditions');
  });

  it("limits nesting depth and the number of comparisons", () => {
    const deep = { not: { not: { not: { not: status("active") } } } };
    expect(errorsFor(system({ condition: deep, onTrue: "a", onFalse: "b" }))).toEqual([
      'nodes[2] (route).condition: nests "all", "any" and "not" more than 3 levels deep; split it into several decisions',
    ]);
    const wide = { any: Array.from({ length: 11 }, () => status("active")) };
    expect(errorsFor(system({ condition: wide, onTrue: "a", onFalse: "b" }))).toEqual([
      "nodes[2] (route).condition: has 11 comparisons; at most 10 are allowed in one condition",
    ]);
  });

  it("validates references anywhere inside a combination", () => {
    const route = { condition: { any: [status("active"), cmp("input.nope", "eq", 1)] }, onTrue: "a", onFalse: "b" };
    expect(errorsFor(system(route))).toEqual(['nodes[2] (route).condition.any[1].left: input field "nope" is not declared']);
  });
});

describe("match decisions", () => {
  const byStatus = {
    match: { ref: "responses.getCustomer.status" },
    cases: [
      { is: "active", to: "a", label: "Active" },
      { is: ["blocked", "unavailable"], to: "b" },
    ],
  };

  it("routes on one value, recording the value and the case taken", () => {
    expect(outcomeOf(simulate(system(byStatus), {}))).toBe("a");
    const result = simulate(system(byStatus), { mocks: { getCustomer: { status: "unavailable" } } });
    expect(outcomeOf(result)).toBe("b");
    expect(routeEntry(result)).toMatchObject({
      form: "match",
      value: { ref: "responses.getCustomer.status", value: "unavailable" },
      matched: 1,
      transition: { via: "case", index: 1, to: "b" },
    });
  });

  it("requires a case for every declared value when there is no otherwise", () => {
    const partial = { match: { ref: "responses.getCustomer.status" }, cases: [{ is: "active", to: "a" }] };
    expect(errorsFor(system(partial))).toEqual([
      'nodes[2] (route).cases: do not handle "blocked", "unavailable" of "responses.getCustomer.status"; add a case for each, or "otherwise"',
    ]);
    expect(validateSystem(system({ ...partial, otherwise: { to: "b" } })).ok).toBe(true);
  });

  it("names every decision that stops being exhaustive when the contract gains a value", () => {
    const def = system(byStatus);
    def.operations[0].response.status.suspended = {};
    expect(errorsFor(def)).toEqual([
      'nodes[2] (route).cases: do not handle "suspended" of "responses.getCustomer.status"; add a case for it, or "otherwise"',
    ]);
  });

  it("treats a boolean as exactly true and false", () => {
    const route = { match: { ref: "input.vip" }, cases: [{ is: true, to: "a" }, { is: false, to: "b" }] };
    expect(validateSystem(system(route)).ok).toBe(true);
    expect(errorsFor(system({ ...route, cases: [{ is: true, to: "a" }] })).join()).toContain("do not handle false");
  });

  it("requires otherwise for a value without declared values", () => {
    const route = { match: { ref: "input.channel" }, cases: [{ is: "web", to: "a" }] };
    expect(errorsFor(system(route))).toEqual([
      'nodes[2] (route).otherwise: is required: "input.channel" has no declared set of values, so the cases cannot cover every value',
    ]);
    const withOtherwise = system({ ...route, otherwise: { to: "b", label: "Other channels" } });
    expect(outcomeOf(simulate(withOtherwise, { input: { channel: "app" } }))).toBe("b");
    expect(routeEntry(simulate(withOtherwise, { input: { channel: "app" } }))).toMatchObject({ matched: "otherwise", transition: { via: "otherwise", to: "b" } });
  });

  it("rejects undeclared values, wrong types and values handled twice", () => {
    const route = {
      match: { ref: "responses.getCustomer.status" },
      cases: [{ is: "ACTIVE", to: "a" }, { is: ["active", "blocked"], to: "b" }, { is: "blocked", to: "c" }],
      otherwise: { to: "d" },
    };
    expect(errorsFor(system(route))).toEqual([
      'nodes[2] (route).cases[0].is: "ACTIVE" is not a declared value of "responses.getCustomer.status"; expected one of: "active", "blocked", "unavailable"',
      'nodes[2] (route).cases[2].is: "blocked" is already handled by cases[1]',
    ]);
    const typed = { match: { ref: "input.amount" }, cases: [{ is: "100", to: "a" }], otherwise: { to: "b" } };
    expect(errorsFor(system(typed))).toEqual(['nodes[2] (route).cases[0].is: "100" is not a integer, the type of "input.amount"']);
  });

  describe("optional fields (absent is never a value)", () => {
    // tier is optional and only part of an "active" response.
    const byTier = (extra: object = {}) => ({
      match: { ref: "responses.getCustomer.tier" },
      cases: [
        { is: "gold", to: "a" },
        { is: "silver", to: "b" },
      ],
      ...extra,
    });

    it("is not exhaustive by its values alone", () => {
      expect(errorsFor(system(byTier()))).toEqual([
        'nodes[2] (route).cases: do not handle an absent "responses.getCustomer.tier" (the field is optional); add { "missing": true, "to": ... }, or "otherwise"',
      ]);
    });

    it("routes an absent value to the missing case, never to a value case", () => {
      const def = system(byTier({ cases: [{ is: "gold", to: "a" }, { is: "silver", to: "b" }, { missing: true, to: "c", label: "No tier" }] }));
      expect(validateSystem(def).ok).toBe(true);
      const absent = simulate(def, {});
      expect(outcomeOf(absent)).toBe("c");
      expect(routeEntry(absent)).toMatchObject({ value: { ref: "responses.getCustomer.tier", value: null, missing: true }, matched: 2 });
      expect(outcomeOf(simulate(def, { mocks: { getCustomer: { status: "active", limit: 1, tier: "silver" } } }))).toBe("b");
    });

    it("routes an absent value to otherwise when there is no missing case", () => {
      const def = system(byTier({ otherwise: { to: "d" } }));
      expect(outcomeOf(simulate(def, {}))).toBe("d");
    });

    it("rejects a missing case for a field that is always present", () => {
      const route = { match: { ref: "responses.getCustomer.status" }, cases: [...byStatus.cases, { missing: true, to: "c" }] };
      expect(errorsFor(system(route))).toEqual(['nodes[2] (route).cases[2].missing: "responses.getCustomer.status" is always present, so a "missing" case can never match']);
    });

    it("warns when otherwise can never be taken", () => {
      const def = system({ ...byStatus, otherwise: { to: "c" } });
      const v = validateSystem(def);
      expect(v.ok && v.warnings.filter((w) => w.code === "UNREACHABLE_BRANCH")).toEqual([
        {
          code: "UNREACHABLE_BRANCH",
          nodeId: "route",
          message: 'the "otherwise" of "route" can never be taken: the cases handle every value of "responses.getCustomer.status"',
        },
      ]);
    });
  });

  it("stops with INVALID_REFERENCE when a field is read under a status it does not belong to", () => {
    // limit is required, but only part of an "active" response: matching it after "blocked" is a modelling error.
    const route = { match: { ref: "responses.getCustomer.limit" }, cases: [{ is: 1000, to: "a" }], otherwise: { to: "b" } };
    const error = expectError(simulate(system(route), { mocks: { getCustomer: { status: "blocked" } } }), "INVALID_REFERENCE");
    expect(error.message).toContain('"limit" is only part of a "getCustomer" response with status "active"');
    expect(error.nodeId).toBe("route");
  });

  it("matches event payload values declared on the event", () => {
    const def = system(byStatus);
    def.events = [{ id: "verified", label: "Verified", payload: { outcome: { type: "string", label: "Outcome", values: ["verified", "expired"] } } }];
    def.nodes[1].next = "wait";
    def.nodes.push({ id: "wait", type: "wait", label: "Wait", event: "verified", next: "route" });
    def.nodes[2] = { id: "route", type: "decision", label: "Route", match: { ref: "events.verified.outcome" }, cases: [{ is: "verified", to: "a" }] };
    expect(errorsFor(def)).toEqual(['nodes[2] (route).cases: do not handle "expired" of "events.verified.outcome"; add a case for it, or "otherwise"']);
    def.nodes[2].cases.push({ is: "expired", to: "b" });
    const result = simulate(def, { events: [{ event: "verified", payload: { outcome: "expired" } }] });
    expect(outcomeOf(result)).toBe("b");
    // A payload value outside the declared values is rejected at delivery.
    const bad = simulate(def, { events: [{ event: "verified", payload: { outcome: "maybe" } }] });
    expect(bad.status === "error" && bad.error).toMatchObject({ code: "INVALID_EVENT", issues: [{ path: "payload.outcome" }] });
  });
});

describe("rules decisions", () => {
  const rules = {
    rules: [
      { when: { any: [status("blocked"), status("unavailable")] }, to: "a", label: "Cannot serve" },
      { when: cmp("input.amount", "gt", 500), to: "b", label: "Large amount" },
    ],
    otherwise: { to: "c", label: "Standard" },
  };

  it("takes the first rule whose condition holds, recording each rule tried", () => {
    const large = simulate(system(rules), { input: { amount: 900 } });
    expect(outcomeOf(large)).toBe("b");
    expect(routeEntry(large)).toMatchObject({
      form: "rules",
      rules: [
        { index: 0, result: false },
        { index: 1, result: true },
      ],
      matched: 1,
      transition: { via: "rule", index: 1, to: "b" },
    });
    // Order matters: a blocked customer with a large amount stops at the first rule.
    const blocked = simulate(system(rules), { input: { amount: 900 }, mocks: { getCustomer: { status: "blocked" } } });
    expect(outcomeOf(blocked)).toBe("a");
    expect(routeEntry(blocked)).toMatchObject({ rules: [{ index: 0, result: true }], matched: 0 });
  });

  it("falls back to otherwise when no rule holds", () => {
    const standard = simulate(system(rules), {});
    expect(outcomeOf(standard)).toBe("c");
    expect(routeEntry(standard)).toMatchObject({ matched: "otherwise", transition: { via: "otherwise", to: "c" } });
  });

  it("requires otherwise and at least one rule", () => {
    expect(errorsFor(system({ rules: rules.rules })).join()).toContain("nodes[2].otherwise: is required");
    expect(errorsFor(system({ rules: [], otherwise: { to: "c" } })).join()).toContain("must list at least one rule");
  });
});

describe("decision forms", () => {
  it("rejects a decision mixing forms or missing its branching", () => {
    expect(errorsFor(system({ condition: status("active"), onTrue: "a", onFalse: "b", otherwise: { to: "c" } })).join()).toContain(
      'a binary decision uses "onTrue" and "onFalse", not "otherwise"',
    );
    expect(errorsFor(system({ condition: status("active"), onTrue: "a", rules: [] })).join()).toContain("mixes several forms");
    expect(errorsFor(system({})).join()).toContain("missing its branching");
    expect(errorsFor(system({ condition: status("active"), onTrue: "a" })).join()).toContain("nodes[2].onFalse: is required");
  });

  it("checks every branch target", () => {
    const route = { match: { ref: "input.vip" }, cases: [{ is: true, to: "a" }, { is: false, to: "nowhere" }] };
    expect(errorsFor(system(route))).toEqual(['nodes[2] (route): transition to unknown node "nowhere"']);
  });
});
