import { describe, expect, it } from "vitest";
import type { ScenarioDefinition } from "../../../engine/types";
import {
  configFromScenario,
  isInputOverridden,
  isModified,
  isMockOverridden,
  overrideFromDefault,
  toEngineScenario,
  type RunConfig,
} from "./runConfig";
import { referenceRaw, validated } from "./test-fixtures";

const system = validated(referenceRaw());

function scenario(input: Record<string, unknown>, mocks: Record<string, any> = {}): ScenarioDefinition {
  return { name: "s", input, mocks, expect: { outcome: { result: "accepted" } } } as ScenarioDefinition;
}

function roundTrip(s: ScenarioDefinition) {
  const result = toEngineScenario(system, configFromScenario(system, s));
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.scenario;
}

describe("scenario → drafts → engine scenario", () => {
  it("round-trips typed values and omitted fields exactly", () => {
    expect(roundTrip(scenario({ amount: 2500, currency: "EUR" }))).toEqual({
      input: { amount: 2500, currency: "EUR" },
      mocks: {},
    });
  });

  it("keeps a wrong-typed input as raw JSON instead of coercing it", () => {
    const config = configFromScenario(system, scenario({ amount: "2500" }));
    expect(config.inputs.amount).toEqual({ mode: "json", text: '"2500"' });
    expect(roundTrip(scenario({ amount: "2500" })).input.amount).toBe("2500");
    expect(roundTrip(scenario({ amount: 25.5 })).input.amount).toBe(25.5);
  });

  it("keeps undeclared scenario inputs", () => {
    expect(roundTrip(scenario({ amount: 1, extra: { a: 1 } })).input).toEqual({ amount: 1, extra: { a: 1 } });
  });

  it("distinguishes null, missing, wrong-typed and nested mock values", () => {
    const mocks = {
      getBalance: { availableBalance: null },
      screenTransaction: { status: "85", extra: true },
      reserveFunds: { status: "reserved", meta: { nested: [1, 2] } },
    };
    const config = configFromScenario(system, scenario({}, mocks));
    const getBalance = config.mocks.getBalance;
    expect(getBalance).toEqual({ mode: "fields", fields: [{ key: "availableBalance", draft: { kind: "null" } }] });
    const reserve = config.mocks.reserveFunds;
    expect(reserve.mode === "fields" && reserve.fields.find((f) => f.key === "reservationId")?.draft).toEqual({ kind: "missing" });
    expect(roundTrip(scenario({}, mocks)).mocks).toEqual(mocks);
  });

  it("omits operations left on their default response", () => {
    const config = configFromScenario(system, scenario({}));
    expect(Object.values(config.mocks).every((m) => m.mode === "default")).toBe(true);
    expect(roundTrip(scenario({})).mocks).toEqual({});
  });

  it("starts an override from the default response", () => {
    const draft = overrideFromDefault({ status: "reserved", reservationId: "res-0001" });
    expect(draft).toEqual({
      mode: "fields",
      fields: [
        { key: "status", draft: { kind: "string", text: "reserved" } },
        { key: "reservationId", draft: { kind: "string", text: "res-0001" } },
      ],
    });
  });
});

describe("invalid drafts never produce a run", () => {
  const base = configFromScenario(system, scenario({ amount: 100 }));

  it("rejects non-numeric text in a number field", () => {
    const config: RunConfig = { ...base, inputs: { ...base.inputs, amount: { mode: "value", text: "12a" } } };
    const result = toEngineScenario(system, config);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatchObject({ where: "input.amount" });
  });

  it("rejects broken JSON in an input or mock", () => {
    expect(toEngineScenario(system, { ...base, inputs: { ...base.inputs, currency: { mode: "json", text: "{" } } }).ok).toBe(false);
    expect(toEngineScenario(system, { ...base, mocks: { ...base.mocks, getBalance: { mode: "json", text: "[1]" } } }).ok).toBe(false);
    expect(
      toEngineScenario(system, {
        ...base,
        mocks: { ...base.mocks, getBalance: { mode: "fields", fields: [{ key: "availableBalance", draft: { kind: "number", text: "lots" } }] } },
      }).ok,
    ).toBe(false);
  });

  it("rejects duplicate and unnamed mock fields", () => {
    const fields = [
      { key: "a", draft: { kind: "null" as const } },
      { key: "a", draft: { kind: "null" as const } },
      { key: " ", draft: { kind: "null" as const } },
    ];
    const result = toEngineScenario(system, { ...base, mocks: { ...base.mocks, getBalance: { mode: "fields", fields } } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems).toHaveLength(2);
  });
});

describe("modification tracking", () => {
  const baseline = configFromScenario(system, scenario({ amount: 100 }));

  it("detects overrides per input and per operation", () => {
    const config: RunConfig = {
      ...baseline,
      inputs: { ...baseline.inputs, amount: { mode: "value", text: "200" } },
      mocks: { ...baseline.mocks, getBalance: overrideFromDefault({ availableBalance: 1 }) },
    };
    expect(isModified(baseline, baseline)).toBe(false);
    expect(isModified(config, baseline)).toBe(true);
    expect(isInputOverridden(config, baseline, "amount")).toBe(true);
    expect(isInputOverridden(config, baseline, "currency")).toBe(false);
    expect(isMockOverridden(config, baseline, "getBalance")).toBe(true);
    expect(isMockOverridden(config, baseline, "reserveFunds")).toBe(false);
  });

  it("resetting to the scenario restores the baseline", () => {
    const reset = configFromScenario(system, scenario({ amount: 100 }));
    expect(isModified(reset, baseline)).toBe(false);
  });
});
