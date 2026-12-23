import { describe, expect, it } from "vitest";
import { applyDisconnect, applySnapshot, isNewer, parseMessage, type WorkspaceMessage, type WorkspaceState } from "./workspaceSource";

const workspace = { name: "ws", root: "/tmp/ws", frameworkVersion: "1.0.0" };
const initial: WorkspaceState = { files: {}, unreadable: {}, workspace: null, status: "connecting", position: null };
const msg = (epoch: string, seq: number, files: Record<string, string> = {}, unreadable: Record<string, string> = {}): WorkspaceMessage => ({
  epoch,
  seq,
  files,
  unreadable,
  workspace,
});

describe("snapshot ordering", () => {
  it("accepts the first snapshot and goes live", () => {
    const next = applySnapshot(initial, msg("e1", 1, { "a/system.json": "{}" }));
    expect(next.status).toBe("live");
    expect(next.files).toEqual({ "a/system.json": "{}" });
    expect(next.workspace).toEqual(workspace);
  });

  it("never lets an older or equal snapshot replace a newer one", () => {
    const newer = applySnapshot(initial, msg("e1", 5, { "a/system.json": "new" }));
    for (const seq of [5, 4, 1]) {
      const after = applySnapshot(newer, msg("e1", seq, { "a/system.json": "old" }));
      expect(after.files).toEqual({ "a/system.json": "new" });
      expect(after.position).toEqual({ epoch: "e1", seq: 5 });
    }
  });

  it("treats a new epoch (restarted server) as the latest state", () => {
    const before = applySnapshot(initial, msg("e1", 9, { "a/system.json": "x" }));
    const after = applySnapshot(before, msg("e2", 1, {}));
    expect(after.files).toEqual({});
    expect(after.position).toEqual({ epoch: "e2", seq: 1 });
    expect(isNewer({ epoch: "e1", seq: 9 }, { epoch: "e2", seq: 1 })).toBe(true);
  });

  it("carries unreadable files through", () => {
    const next = applySnapshot(initial, msg("e1", 1, {}, { "a/system.json": "could not be read" }));
    expect(next.unreadable).toEqual({ "a/system.json": "could not be read" });
  });
});

describe("connection state", () => {
  it("marks loaded files as unconfirmed on disconnect, keeping them", () => {
    const live = applySnapshot(initial, msg("e1", 2, { "a/system.json": "{}" }));
    const down = applyDisconnect(live);
    expect(down.status).toBe("disconnected");
    expect(down.files).toBe(live.files);
  });

  it("stays 'connecting' when nothing was ever loaded", () => {
    expect(applyDisconnect(initial).status).toBe("connecting");
  });

  it("is confirmed again by a snapshot on the reconnected stream, even if unchanged", () => {
    const live = applySnapshot(initial, msg("e1", 2, { "a/system.json": "{}" }));
    const down = applyDisconnect(live);
    const back = applySnapshot(down, msg("e1", 2, { "a/system.json": "{}" }));
    expect(back.status).toBe("live");
    expect(back.files).toBe(live.files); // same files object: no spurious re-discovery
  });

  it("reconciles against the latest snapshot after reconnecting", () => {
    const down = applyDisconnect(applySnapshot(initial, msg("e1", 2, { "a/system.json": "v1" })));
    const back = applySnapshot(down, msg("e1", 7, { "a/system.json": "v2" }));
    expect(back.status).toBe("live");
    expect(back.files).toEqual({ "a/system.json": "v2" });
  });
});

describe("parseMessage", () => {
  it("accepts a well-formed message", () => {
    expect(parseMessage(JSON.stringify(msg("e", 1, { "a/system.json": "{}" })))).toEqual(msg("e", 1, { "a/system.json": "{}" }));
  });

  it.each([
    "not json",
    "null",
    "[]",
    JSON.stringify({ ...msg("e", 1), seq: "1" }),
    JSON.stringify({ ...msg("e", 1), seq: 1.5 }),
    JSON.stringify({ ...msg("e", 1), files: { a: 1 } }),
    JSON.stringify({ ...msg("e", 1), unreadable: null }),
    JSON.stringify({ ...msg("e", 1), workspace: { name: "x" } }),
  ])("rejects malformed data %#", (data) => {
    expect(parseMessage(data)).toBeNull();
  });
});
