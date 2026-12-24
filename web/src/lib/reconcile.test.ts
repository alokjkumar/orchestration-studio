import { describe, expect, it } from "vitest";
import type { ScenarioDefinition, SystemDefinition } from "../../../engine/types";
import { reconcile } from "./reconcile";
import { configFromScenario, overrideFromDefault, toEngineScenario, type RunConfig } from "./runConfig";
import { referenceRaw, validated } from "./test-fixtures";

function scenario(input: Record<string, unknown>, mocks: Record<string, any> = {}): ScenarioDefinition {
  return { name: "s", input, mocks, expect: { outcome: { result: "accepted" } } } as ScenarioDefinition;
}

function start(system: SystemDefinition, s: ScenarioDefinition | null, edit?: (c: RunConfig) => RunConfig) {
  const baseline = configFromScenario(system, s);
  return { system, baseline, config: edit ? edit(structuredClone(baseline)) : baseline };
}

const v1 = validated(referenceRaw());

/** v1 plus a new input, a new component, a new operation and a service node using it. */
function v2(mutate?: (raw: any) => void): SystemDefinition {
  const raw = referenceRaw();
  raw.input.channel = { type: "string", label: "Channel", default: "web" };
  raw.components.push({ id: "fraud", label: "Fraud Scoring" });
  raw.operations.push({ id: "scoreRisk", component: "fraud", label: "Score risk", response: { fields: { score: { type: "integer" } } }, default: { score: 10 } });
  mutate?.(raw);
  return validated(raw);
}

describe("reconcile", () => {
  it("reloads an unmodified scenario's new values", () => {
    const prev = start(v1, scenario({ amount: 100 }));
    const next = reconcile(prev, { system: v1, scenario: scenario({ amount: 900 }) });
    expect(next.config.inputs.amount).toEqual({ mode: "value", text: "900" });
    expect(next.config).toEqual(next.baseline);
    expect(next.notices).toEqual([{ kind: "info", message: "Reloaded from scenario file: Amount (minor units)." }]);
  });

  it("produces no notices when nothing relevant changed", () => {
    const prev = start(v1, scenario({ amount: 100 }));
    expect(reconcile(prev, { system: v1, scenario: scenario({ amount: 100 }) }).notices).toEqual([]);
  });

  it("adds new inputs and operations and announces them", () => {
    const prev = start(v1, scenario({ amount: 100 }));
    const next = reconcile(prev, { system: v2(), scenario: scenario({ amount: 100, channel: "app" }) });
    expect(next.config.inputs.channel).toEqual({ mode: "value", text: "app" });
    expect(next.config.mocks.scoreRisk).toEqual({ mode: "default" });
    expect(next.notices.map((n) => n.message)).toEqual(['New input "Channel".', 'New service operation "Score risk".']);
  });

  it("keeps compatible overrides when the definition changes", () => {
    const prev = start(v1, scenario({ amount: 100 }), (c) => ({
      ...c,
      inputs: { ...c.inputs, amount: { mode: "value", text: "777" } },
      mocks: { ...c.mocks, getBalance: overrideFromDefault({ availableBalance: 5 }) },
    }));
    const next = reconcile(prev, { system: v2(), scenario: scenario({ amount: 100 }) });
    expect(next.config.inputs.amount).toEqual({ mode: "value", text: "777" });
    expect(next.config.mocks.getBalance).toEqual(prev.config.mocks.getBalance);
    expect(next.notices.every((n) => n.kind === "info")).toBe(true);
  });

  it("keeps an override even when the scenario value behind it changes", () => {
    const prev = start(v1, scenario({ amount: 100 }), (c) => ({ ...c, inputs: { ...c.inputs, amount: { mode: "value", text: "777" } } }));
    const next = reconcile(prev, { system: v1, scenario: scenario({ amount: 900 }) });
    expect(next.config.inputs.amount).toEqual({ mode: "value", text: "777" });
    expect(next.baseline.inputs.amount).toEqual({ mode: "value", text: "900" });
  });

  it("discards an override whose input changed to an incompatible type", () => {
    const prev = start(v1, scenario({}), (c) => ({ ...c, inputs: { ...c.inputs, currency: { mode: "value", text: "EUR" } } }));
    const next = reconcile(prev, { system: v2((raw) => (raw.input.currency = { type: "integer", label: "Currency" })), scenario: scenario({}) });
    expect(next.config.inputs.currency).toEqual({ mode: "omitted" });
    expect(next.notices).toContainEqual({
      kind: "discarded",
      message: 'Your value for "Currency" was discarded: the input is now of type integer (was string).',
    });
  });

  it("keeps an override across a type change when the value still fits", () => {
    const prev = start(v1, scenario({}), (c) => ({ ...c, inputs: { ...c.inputs, currency: { mode: "value", text: "42" } } }));
    const next = reconcile(prev, { system: v2((raw) => (raw.input.currency = { type: "integer", label: "Currency" })), scenario: scenario({}) });
    expect(next.config.inputs.currency).toEqual({ mode: "value", text: "42" });
    expect(next.notices.some((n) => n.kind === "discarded")).toBe(false);
  });

  it("drops removed inputs and operations, announcing discarded overrides", () => {
    const prev = start(v2(), scenario({}), (c) => ({
      ...c,
      inputs: { ...c.inputs, channel: { mode: "value", text: "sms" } },
      mocks: { ...c.mocks, scoreRisk: overrideFromDefault({ score: 99 }) },
    }));
    const next = reconcile(prev, { system: v1, scenario: scenario({}) });
    expect(Object.keys(next.config.inputs)).not.toContain("channel");
    expect(Object.keys(next.config.mocks)).not.toContain("scoreRisk");
    expect(next.notices).toEqual([
      { kind: "discarded", message: 'Input "Channel" was removed from the system; your value was discarded.' },
      { kind: "discarded", message: 'Service operation "Score risk" was removed; your mocked response was discarded.' },
    ]);
  });

  it("announces removals without overrides as info", () => {
    const next = reconcile(start(v2(), scenario({})), { system: v1, scenario: scenario({}) });
    expect(next.notices.map((n) => n.kind)).toEqual(["info", "info"]);
  });

  it("refreshes 'missing' rows when an operation's default response changes", () => {
    const prev = start(v1, scenario({}, { reserveFunds: { status: "failed" } }));
    const edited = { ...prev, config: { ...prev.config, mocks: { ...prev.config.mocks, reserveFunds: { mode: "fields" as const, fields: [{ key: "status", draft: { kind: "string" as const, text: "timeout" } }, { key: "reservationId", draft: { kind: "missing" as const } }] } } } };
    const next = reconcile(edited, {
      system: v2((raw) => {
        const op = raw.operations.find((o: any) => o.id === "reserveFunds");
        op.response = { status: { reserved: { fields: { ledgerRef: { type: "string" } } }, failed: {}, timeout: {} } };
        op.default = { status: "reserved", ledgerRef: "L1" };
      }),
      scenario: scenario({}, { reserveFunds: { status: "failed" } }),
    });
    const draft = next.config.mocks.reserveFunds;
    expect(draft.mode === "fields" && draft.fields.map((f) => [f.key, f.draft.kind])).toEqual([
      ["status", "string"],
      ["ledgerRef", "missing"],
    ]);
  });

  it("discards everything when asked (e.g. the scenario was removed)", () => {
    const prev = start(v1, scenario({ amount: 100 }), (c) => ({ ...c, inputs: { ...c.inputs, amount: { mode: "value", text: "1" } } }));
    const next = reconcile(prev, { system: v1, scenario: null }, { discardOverrides: true });
    expect(next.config).toEqual(next.baseline);
    expect(next.config.inputs.amount).toEqual({ mode: "omitted" });
  });

  it("always yields a configuration that converts for the new system", () => {
    const prev = start(v2(), scenario({ amount: 5, channel: "x" }));
    const next = reconcile(prev, { system: v1, scenario: scenario({ amount: 5 }) });
    const converted = toEngineScenario(v1, next.config);
    expect(converted.ok && converted.scenario.input).toEqual({ amount: 5 });
  });
});

describe("reconcile with response sequences", () => {
  // Uses the reference flow's getBalance operation (default { availableBalance }).
  const seq = (mocks: Record<string, any>) => scenario({ amount: 100 }, mocks);

  it("reloads a changed sequence from the scenario file when the user has not edited it", () => {
    const prev = start(v1, seq({ getBalance: [{ availableBalance: 1 }] }));
    const next = reconcile(prev, { system: v1, scenario: seq({ getBalance: [{ availableBalance: 1 }, { availableBalance: 2 }] }) });
    const r = toEngineScenario(v1, next.config);
    expect(r.ok && r.scenario.mocks.getBalance).toEqual([{ availableBalance: 1 }, { availableBalance: 2 }]);
    expect(next.notices[0]?.message).toContain("Get available balance");
  });

  it("keeps an edited sequence and refreshes each call's missing rows from the new default", () => {
    const prev = start(v1, seq({ getBalance: [{ availableBalance: 1 }, { availableBalance: 2 }] }), (c) => {
      const d = c.mocks.getBalance!;
      if (d.mode === "sequence") d.responses = [d.responses[0]!];
      return c;
    });
    const v1WithCurrency = v2((raw) => {
      const op = raw.operations.find((o: any) => o.id === "getBalance");
      op.response.fields.currency = { type: "string" };
      op.default.currency = "GBP";
    });
    const next = reconcile(prev, { system: v1WithCurrency, scenario: seq({ getBalance: [{ availableBalance: 1 }, { availableBalance: 2 }] }) });
    const draft = next.config.mocks.getBalance!;
    expect(draft.mode).toBe("sequence");
    expect(draft.mode === "sequence" && draft.responses).toHaveLength(1);
    expect(draft.mode === "sequence" && draft.responses[0]!.mode === "fields" && draft.responses[0]!.fields.map((f) => [f.key, f.draft.kind])).toEqual([
      ["availableBalance", "number"],
      ["currency", "missing"],
    ]);
  });
});
