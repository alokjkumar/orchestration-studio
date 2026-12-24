import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import type { JsonObject, ScenarioDefinition } from "../../../engine/types";
import {
  configFromScenario,
  contractForm,
  contractProblems,
  isInputOverridden,
  isModified,
  isMockOverridden,
  overrideFromDefault,
  setFieldPresent,
  setResponseStatus,
  toEngineScenario,
  type MockDraft,
  type MockField,
  type ResponseDraft,
  type RunConfig,
} from "./runConfig";
import { modellingConstructsRaw, referenceRaw, validated } from "./test-fixtures";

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
      events: [],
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

// ---------------------------------------------------------------------------
// Response sequences
// ---------------------------------------------------------------------------

import {
  appendSequenceCall,
  fixedFromSequence,
  mockSummary,
  moveSequenceCall,
  removeSequenceCall,
  replaceSequenceCall,
  toSequence,
} from "./runConfig";
import { serviceInteractionsRaw } from "./test-fixtures";

describe("response sequences", () => {
  const si = validated(serviceInteractionsRaw());
  const submitDefault = si.operations.find((o) => o.id === "submit")!.default as any;
  const seqScenario = (mocks: Record<string, any>) => ({ name: "s", input: {}, mocks, expect: { outcome: { result: "completed" } } }) as ScenarioDefinition;
  const engine = (config: RunConfig) => {
    const r = toEngineScenario(si, config);
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    return r.scenario;
  };

  it("round-trips a sequence, keeping it distinct from a fixed response", () => {
    const sequence = [{ status: "timeout" }, { status: "accepted", receiptId: "r-2" }];
    expect(engine(configFromScenario(si, seqScenario({ submit: sequence }))).mocks).toEqual({ submit: sequence });
    expect(engine(configFromScenario(si, seqScenario({ submit: [{ status: "timeout" }] }))).mocks).toEqual({ submit: [{ status: "timeout" }] });
    expect(engine(configFromScenario(si, seqScenario({ submit: { status: "timeout" } }))).mocks).toEqual({ submit: { status: "timeout" } });
  });

  it("shows 'missing' rows per call for default fields a response leaves out", () => {
    const config = configFromScenario(si, seqScenario({ submit: [{ status: "timeout" }] }));
    const draft = config.mocks.submit!;
    expect(draft.mode === "sequence" && draft.responses[0]).toEqual({
      mode: "fields",
      fields: [
        { key: "status", draft: { kind: "string", text: "timeout" } },
        { key: "receiptId", draft: { kind: "missing" } },
      ],
    });
  });

  it("reports problems per call", () => {
    const config = configFromScenario(si, seqScenario({ submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r" }] }));
    const draft = config.mocks.submit!;
    config.mocks.submit = replaceSequenceCall(draft, 1, { mode: "json", text: "{nope" });
    const result = toEngineScenario(si, config);
    expect(result.ok === false && result.problems).toEqual([{ where: "mock.submit[1]", message: "Submit request, call 2: not valid JSON" }]);
  });

  it("converts fixed → sequence with the current response as call 1", () => {
    expect(toSequence({ mode: "default" }, submitDefault)).toEqual({ mode: "sequence", responses: [overrideFromDefault(submitDefault)] });
    const fixed = configFromScenario(si, seqScenario({ submit: { status: "timeout" } })).mocks.submit!;
    expect(toSequence(fixed, submitDefault)).toEqual({ mode: "sequence", responses: [fixed] });
  });

  it("converts sequence → fixed using exactly the chosen call's response", () => {
    const seq = configFromScenario(si, seqScenario({ submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r-2" }] })).mocks.submit!;
    const config = configFromScenario(si, null);
    config.mocks.submit = fixedFromSequence(seq, 1);
    expect(engine(config).mocks).toEqual({ submit: { status: "accepted", receiptId: "r-2" } });
    config.mocks.submit = fixedFromSequence(seq, 0);
    expect(engine(config).mocks).toEqual({ submit: { status: "timeout" } });
  });

  it("adds, removes and reorders calls; never removes the last one", () => {
    let seq = toSequence({ mode: "default" }, submitDefault);
    seq = appendSequenceCall(seq, submitDefault);
    expect(seq.mode === "sequence" && seq.responses).toHaveLength(2);
    seq = replaceSequenceCall(seq, 0, { mode: "fields", fields: [{ key: "status", draft: { kind: "string", text: "timeout" } }] });
    seq = moveSequenceCall(seq, 0, 1);
    const config = configFromScenario(si, null);
    config.mocks.submit = seq;
    expect(engine(config).mocks.submit).toEqual([submitDefault, { status: "timeout" }]);
    expect(moveSequenceCall(seq, 0, -1)).toBe(seq);
    const single = removeSequenceCall(seq, 0);
    expect(single.mode === "sequence" && single.responses).toHaveLength(1);
    expect(removeSequenceCall(single, 0)).toBe(single);
  });

  it("summarises default, fixed, 1-entry and multi-entry mocks distinctly", () => {
    const one = toSequence({ mode: "default" }, submitDefault);
    expect([
      mockSummary({ mode: "default" }),
      mockSummary(overrideFromDefault(submitDefault)),
      mockSummary(one),
      mockSummary(appendSequenceCall(appendSequenceCall(one, submitDefault), submitDefault)),
    ]).toEqual(["default response", "fixed response", "sequence of 1", "sequence of 3"]);
  });

  it("treats a sequence edit as an override, and reset restores the scenario", () => {
    const baseline = configFromScenario(si, seqScenario({ submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r" }] }));
    const edited = structuredClone(baseline);
    edited.mocks.submit = removeSequenceCall(edited.mocks.submit!, 1);
    expect(isMockOverridden(edited, baseline, "submit")).toBe(true);
    expect(isModified(baseline, configFromScenario(si, seqScenario({ submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r" }] })))).toBe(false);
  });
});

describe("contract-driven response editing", () => {
  // eslint-disable-next-line @typescript-eslint/no-shadow
  const system = validated(modellingConstructsRaw());
  const checkStock = system.operations.find((o) => o.id === "checkStock")!;
  const chargeCard = system.operations.find((o) => o.id === "chargeCard")!;
  const fieldsOf = (d: ResponseDraft) => (d.mode === "fields" ? d.fields : []);
  const valueOf = (fields: MockField[]) => {
    const scenario = toEngineScenario(system, { ...configFromScenario(system, null), mocks: { chargeCard: { mode: "fields", fields } } });
    return scenario.ok ? scenario.scenario.mocks.chargeCard : scenario.problems;
  };

  it("shows the declared statuses with their labels and the fields of the current status", () => {
    const form = contractForm(checkStock, fieldsOf(overrideFromDefault(checkStock.default as JsonObject)));
    expect(form.statuses).toEqual([
      { value: "in_stock", label: "In stock" },
      { value: "out_of_stock", label: "Out of stock" },
      { value: "unavailable", label: "Inventory unavailable" },
      { value: "timeout", label: "Timed out" },
    ]);
    expect(form.status).toBe("in_stock");
    expect(form.rows.map((r) => [r.key, r.spec.optional ?? false, r.draft])).toEqual([
      ["available", false, { kind: "number", text: "10" }],
      ["warehouse", true, { kind: "string", text: "north" }],
    ]);
    expect(form.undeclared).toEqual([]);
  });

  it("replaces the visible fields when the status changes", () => {
    const start = fieldsOf(overrideFromDefault(chargeCard.default as JsonObject));
    const declined = setResponseStatus(chargeCard, start, "declined");
    const form = contractForm(chargeCard, declined);
    expect(form.status).toBe("declined");
    // chargeId belongs to "charged" only: dropped. declineReason is required: a placeholder from its values.
    expect(form.rows).toEqual([{ key: "declineReason", spec: expect.objectContaining({ values: ["insufficient_funds", "card_expired"] }), draft: { kind: "string", text: "insufficient_funds" }, placeholder: true }]);
    expect(valueOf(declined)).toEqual({ status: "declined", declineReason: "insufficient_funds" });
    expect(contractProblems(chargeCard, { mode: "fields", fields: declined })).toEqual([]);
    // Back to "charged": its required field comes from the default response.
    expect(valueOf(setResponseStatus(chargeCard, declined, "charged"))).toEqual({ status: "charged", chargeId: "ch-001" });
  });

  it("starts an optional field absent unless the default has it, and toggles it", () => {
    const outOfStock = setResponseStatus(checkStock, fieldsOf(overrideFromDefault(checkStock.default as JsonObject)), "out_of_stock");
    const inStock = setResponseStatus(checkStock, outOfStock, "in_stock");
    // The default response is in_stock, so its values are used.
    expect(contractForm(checkStock, inStock).rows.map((r) => [r.key, r.draft])).toEqual([
      ["available", { kind: "number", text: "10" }],
      ["warehouse", { kind: "string", text: "north" }],
    ]);
    const absent = setFieldPresent(checkStock, inStock, "warehouse", false);
    expect(contractForm(checkStock, absent).rows[1]!.draft).toEqual({ kind: "missing" });
    expect(contractProblems(checkStock, { mode: "fields", fields: absent })).toEqual([]);
    expect(contractForm(checkStock, setFieldPresent(checkStock, absent, "warehouse", true)).rows[1]!.draft).toEqual({ kind: "string", text: "north" });
  });

  it("reports contract problems without blocking the run (the engine rejects it)", () => {
    const fields: MockField[] = [
      { key: "status", draft: { kind: "string", text: "in_stock" } },
      { key: "available", draft: { kind: "string", text: "85" } },
      { key: "colour", draft: { kind: "string", text: "red" } },
    ];
    const draft: ResponseDraft = { mode: "fields", fields };
    expect(contractProblems(checkStock, draft).map((p) => p.message)).toEqual([
      'Check stock: colour: field "colour" is not declared in the contract of "checkStock"',
      'Check stock: available: expected integer (a safe integer), got "85"',
    ]);
    expect(contractForm(checkStock, fields).undeclared.map((f) => f.key)).toEqual(["colour"]);
    const scenario = toEngineScenario(system, { ...configFromScenario(system, null), mocks: { checkStock: draft } });
    expect(scenario.ok).toBe(true);
    expect(simulate(system, scenario.ok ? scenario.scenario : {}).status === "error").toBe(true);
  });

  it("names sequence calls and keeps JSON drafts reportable", () => {
    const draft: MockDraft = { mode: "sequence", responses: [{ mode: "json", text: '{"status":"timeout"}' }, { mode: "json", text: '{"status":"lost"}' }] };
    expect(contractProblems(checkStock, draft)).toEqual([
      { where: "contract.checkStock[1].status", message: 'Check stock, call 2: status: "lost" is not a declared status; expected one of: in_stock, out_of_stock, unavailable, timeout' },
    ]);
    expect(contractProblems(checkStock, { mode: "json", text: "{ not json" })).toEqual([]); // a syntax problem, reported elsewhere
  });

  it("marks an undeclared status in the form", () => {
    expect(contractForm(checkStock, [{ key: "status", draft: { kind: "string", text: "lost" } }])).toMatchObject({ status: null, rows: [] });
  });
});
