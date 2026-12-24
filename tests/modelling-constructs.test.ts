/**
 * FRAMEWORK TESTS against the frozen modelling-constructs fixture: contracts, decision
 * forms, retry, computed values and outcome set working together in one realistic flow.
 * The fixture is frozen: these tests pin its exact paths and values.
 */
import { describe, expect, it } from "vitest";
import { validateSystem } from "../engine/schema";
import { simulate } from "../engine/simulator";
import type { SimulationResult, TraceEntry } from "../engine/types";
import { loadModellingConstructsSystem } from "./helpers";

const definition = loadModellingConstructsSystem();
const run = (scenario: object = {}) => simulate(definition, scenario);
const path = (r: SimulationResult) => r.trace.map((e) => e.nodeId);
const outcome = (r: SimulationResult) => (r.status === "completed" ? [r.outcome.nodeId, r.outcome.result, r.outcome.reason] : [r.status]);
const entry = <T extends TraceEntry["nodeType"]>(r: SimulationResult, id: string) => r.trace.find((e) => e.nodeId === id) as Extract<TraceEntry, { nodeType: T }>;

describe("modelling-constructs fixture", () => {
  it("is a valid definition with no warnings", () => {
    const v = validateSystem(definition);
    expect(v.ok ? [] : v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
  });

  it("fulfils a standard order: computed request, computed state, outcome set", () => {
    const r = run();
    expect(outcome(r)).toEqual(["fulfilled", "fulfilled", null]);
    expect(path(r)).toEqual(["receive-order", "validate-order", "check-stock", "route-stock", "check-available", "route-warehouse", "reserve-stock", "charge-card", "route-charge", "fulfilled"]);
    expect(r.finalState).toEqual({ reserved: 2, charged: 4500, stockLeft: 8 });
    expect(entry<"service">(r, "charge-card").request).toEqual({ amount: { fn: "add", args: [{ ref: "input.total", value: 4000 }, { ref: "input.shippingFee", value: 500 }], value: 4500 } });
    expect(entry<"stateUpdate">(r, "reserve-stock").values).toEqual({
      reserved: { ref: "input.quantity", value: 2 },
      stockLeft: { fn: "subtract", args: [{ ref: "responses.checkStock.available", value: 10 }, { ref: "input.quantity", value: 2 }], value: 8 },
    });
    expect(entry<"outcome">(r, "fulfilled")).toMatchObject({ values: { charged: { value: 4500 } }, stateChanges: [{ key: "charged", before: 0, after: 4500 }] });
  });

  describe("rules with nested all / any / not", () => {
    it.each([
      [{ quantity: 0 }, "rejected-invalid-quantity", [{ index: 0, result: true }]],
      [{ quantity: 51 }, "review-large-order", [{ index: 0, result: false }, { index: 1, result: true }]],
      [{ quantity: 21, express: true }, "review-large-order", [{ index: 0, result: false }, { index: 1, result: true }]],
      [{ quantity: 20, express: true }, "fulfilled", [{ index: 0, result: false }, { index: 1, result: false }]],
      [{ quantity: 21, express: false }, "fulfilled", [{ index: 0, result: false }, { index: 1, result: false }]],
    ])("routes %j to %s", (input, outcomeId, rules) => {
      const r = run({ input, mocks: { checkStock: { status: "in_stock", available: 100, warehouse: "south" } } });
      expect(outcome(r)[0]).toBe(outcomeId);
      expect(entry<"decision">(r, "validate-order")).toMatchObject({ form: "rules", rules });
    });

    it("records the evaluated tree, with the parts short-circuiting skipped", () => {
      const r = run({ input: { quantity: 21, express: false } });
      const rule = entry<"decision">(r, "validate-order");
      expect(rule.form === "rules" && rule.rules[1]!.condition).toEqual({
        evaluated: true,
        result: false,
        any: [
          { evaluated: true, left: { ref: "input.quantity", value: 21 }, op: "gt", right: { value: 50 }, result: false },
          {
            evaluated: true,
            result: false,
            all: [
              { evaluated: true, left: { ref: "input.express", value: false }, op: "eq", right: { value: true }, result: false },
              { evaluated: false, condition: { not: { left: { ref: "input.quantity" }, op: "lte", right: { value: 20 } } } },
            ],
          },
        ],
      });
    });
  });

  describe("stock check with retry and match", () => {
    it("retries the inventory and continues when it answers", () => {
      const r = run({ mocks: { checkStock: [{ status: "timeout" }, { status: "in_stock", available: 5, warehouse: "north" }] } });
      expect(outcome(r)[0]).toBe("fulfilled");
      expect(r.trace.filter((e) => e.nodeId === "check-stock").map((e) => (e as Extract<TraceEntry, { nodeType: "service" }>).retry)).toEqual([
        { attempt: 1, maxAttempts: 3, exhausted: false },
        { attempt: 2, maxAttempts: 3, exhausted: false },
      ]);
    });

    it("routes an exhausted retry by the last status", () => {
      const r = run({ mocks: { checkStock: [{ status: "timeout" }, { status: "unavailable" }, { status: "timeout" }, { status: "in_stock", available: 5 }] } });
      expect(outcome(r)).toEqual(["failed-inventory-unavailable", "failed", "inventory_unavailable"]);
      expect(entry<"decision">(r, "route-stock")).toMatchObject({ form: "match", value: { value: "timeout" }, matched: 2, transition: { via: "case", index: 2, to: "failed-inventory-unavailable" } });
      expect(r.finalState).toEqual({ reserved: 0, charged: 0, stockLeft: 0 });
    });

    it("rejects when out of stock or not enough is available", () => {
      expect(outcome(run({ mocks: { checkStock: { status: "out_of_stock" } } }))).toEqual(["rejected-out-of-stock", "rejected", "out_of_stock"]);
      expect(outcome(run({ mocks: { checkStock: { status: "in_stock", available: 1 } } }))).toEqual(["rejected-out-of-stock", "rejected", "out_of_stock"]);
    });

    it("sends an order with no warehouse to review (the missing case of an optional field)", () => {
      const r = run({ mocks: { checkStock: { status: "in_stock", available: 5 } } });
      expect(outcome(r)).toEqual(["review-no-warehouse", "review", "no_warehouse"]);
      expect(entry<"decision">(r, "route-warehouse")).toMatchObject({ value: { ref: "responses.checkStock.warehouse", value: null, missing: true }, matched: 1 });
    });

    it("rejects a mock that breaks the contract before running", () => {
      const r = run({ mocks: { checkStock: { status: "in_stock", available: -1 } } });
      expect(r.status === "error" && r.error.code).toBe("INVALID_SCENARIO");
    });
  });

  describe("payment", () => {
    it.each([
      ["insufficient_funds", "rejected-insufficient-funds"],
      ["card_expired", "rejected-card-expired"],
    ])("routes a decline for %s on the status-specific field", (declineReason, outcomeId) => {
      const r = run({ mocks: { chargeCard: { status: "declined", declineReason } } });
      expect(outcome(r)[0]).toBe(outcomeId);
      // Stock was reserved before the charge; the outcome set did not run.
      expect(r.finalState).toEqual({ reserved: 2, charged: 0, stockLeft: 8 });
    });

    it("fails on a payment timeout, without retrying (no policy on this call)", () => {
      const r = run({ mocks: { chargeCard: { status: "timeout" } } });
      expect(outcome(r)).toEqual(["failed-payment-timeout", "failed", "payment_timeout"]);
      expect(r.trace.filter((e) => e.nodeId === "charge-card")).toHaveLength(1);
    });

    it("rejects a request that breaks the contract at call time", () => {
      // total 0 + shippingFee 0 = 0, below the request minimum of 1.
      const r = run({ input: { total: 0, shippingFee: 0 } });
      expect(r.status === "error" && r.error).toMatchObject({ code: "CONTRACT_VIOLATION", nodeId: "charge-card" });
    });
  });
});
