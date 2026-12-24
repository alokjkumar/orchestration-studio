import { describe, expect, it } from "vitest";
import { isSubprocess } from "./collapse";
import { buildGraph } from "./graph";
import {
  capturePixelRatio,
  dataUrlBytes,
  exportFileName,
  exportMode,
  exportPrefs,
  jpegSize,
  MAX_CANVAS_AREA,
  MAX_CANVAS_SIDE,
  pdfFromJpeg,
  presentedFor,
  svgDataUrlText,
  type ExportOptions,
} from "./exportFile";
import { validatePresentation } from "./presentation";
import { referencePresentation, referenceRaw, validated } from "./test-fixtures";
import { initialViewState, viewReducer, type ViewAction, type ViewState } from "./viewState";

const run = (state: ViewState, ...actions: ViewAction[]) => actions.reduce(viewReducer, state);
const opts = (o: Partial<ExportOptions>): ExportOptions => ({ format: "pdf", scope: "full", mode: "workspace", ...o });

describe("export view preferences", () => {
  // Workspace: swimlanes, executed path only. Presenter: horizontal.
  const view = run(
    initialViewState(),
    { type: "setLayout", layout: "swimlanes" },
    { type: "setPathOnly", pathOnly: true },
    { type: "setMode", mode: "presenter" },
    { type: "setDirection", direction: "LR" },
    { type: "setMode", mode: "workspace" },
  );

  it("uses the chosen mode's own preferences, whatever is on screen", () => {
    expect(exportPrefs(view, opts({ mode: "presenter" }))).toMatchObject({ layout: "flow", direction: "LR", details: false, mergeOutcomes: true });
    expect(exportPrefs(view, opts({ mode: "workspace" }))).toMatchObject({ layout: "swimlanes", direction: "TB", details: true });
  });

  it("lets the scope decide between the full workflow and the executed path", () => {
    expect(exportPrefs(view, opts({ scope: "full" })).pathOnly).toBe(false);
    expect(exportPrefs(view, opts({ scope: "path", mode: "presenter" })).pathOnly).toBe(true);
  });

  it("exports the current view exactly as on screen, in the screen's mode", () => {
    expect(exportMode(opts({ scope: "view", mode: "presenter" }), "workspace")).toBe("workspace");
    expect(exportPrefs(view, opts({ scope: "view", mode: "presenter" }))).toBe(view.prefs.workspace);
  });

  it("presents the graph the way that mode does (collapsed subprocesses, grouped outcomes)", () => {
    const def = validated(referenceRaw());
    const graph = buildGraph(def);
    const { subprocesses } = validatePresentation(def, referencePresentation());
    const presenter = presentedFor(graph, subprocesses, view.prefs.presenter, true);
    const workspace = presentedFor(graph, subprocesses, view.prefs.workspace, false);
    expect(presenter.nodes.some(isSubprocess)).toBe(true); // Presenter starts collapsed
    expect(workspace.nodes.some(isSubprocess)).toBe(false); // Workspace starts expanded
    expect(presenter.nodes.length).toBeLessThan(workspace.nodes.length);
  });
});

describe("export file names", () => {
  it("names the system, scenario, scope and mode", () => {
    expect(exportFileName("transaction-processing", "successful-transaction", opts({ scope: "path", mode: "presenter" }), "workspace")).toBe(
      "transaction-processing-successful-transaction-executed-path-presenter.pdf",
    );
    expect(exportFileName("onboarding", null, opts({ format: "svg" }), "workspace")).toBe("onboarding-full-workflow-workspace.svg");
  });

  it("uses the screen's mode for the current view, and keeps only safe characters", () => {
    expect(exportFileName("My System!", "Rejected: <bad>/path", opts({ format: "jpg", scope: "view", mode: "presenter" }), "workspace")).toBe(
      "my-system-rejected-bad-path-current-view-workspace.jpg",
    );
  });
});

describe("capture pixel ratio", () => {
  it("captures at 2x when the diagram is small enough", () => {
    expect(capturePixelRatio(1200, 2400)).toBe(2);
  });

  it("reduces the ratio to stay within the canvas side and area limits", () => {
    const tall = capturePixelRatio(1000, 12000);
    expect(12000 * tall).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    const big = capturePixelRatio(8000, 8000);
    expect(8000 * big * 8000 * big).toBeLessThanOrEqual(MAX_CANVAS_AREA + 1);
    expect(capturePixelRatio(1e7, 1e7)).toBe(0.25);
  });
});

describe("pdfFromJpeg", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pdf = pdfFromJpeg(jpeg, 2400, 1600, 1200, 800);
  const text = new TextDecoder("latin1").decode(pdf);

  it("is a one-page PDF the size of the image, in points", () => {
    expect(text.startsWith("%PDF-1.4\n%")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 900 600]");
    expect(text).toContain("/Count 1");
    expect(text).toContain("/Width 2400 /Height 1600");
    expect(text).toContain("/Filter /DCTDecode /Length 7");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("embeds the JPEG bytes unchanged", () => {
    const start = text.indexOf("stream\n", text.indexOf("/DCTDecode")) + "stream\n".length;
    expect([...pdf.slice(start, start + jpeg.length)]).toEqual([...jpeg]);
  });

  it("has a cross-reference table whose offsets point at each object", () => {
    const startxref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(startxref, startxref + 4)).toBe("xref");
    const entries = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(entries).toHaveLength(6);
    entries.forEach((offset, i) => expect(text.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });

  it("gives the page content stream its exact length", () => {
    const m = /<< \/Length (\d+) >>\nstream\n([^\n]*)\nendstream/.exec(text)!;
    expect(Number(m[1])).toBe(m[2]!.length);
  });
});

describe("data URLs and JPEG headers", () => {
  it("decodes base64 and SVG data URLs", () => {
    expect([...dataUrlBytes("data:image/jpeg;base64,AQID")]).toEqual([1, 2, 3]);
    expect(svgDataUrlText("data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E")).toBe("<svg></svg>");
    expect(() => dataUrlBytes("data:image/png,abc")).toThrow();
    expect(() => svgDataUrlText("data:text/plain,abc")).toThrow();
  });

  it("reads a JPEG's size from its frame header", () => {
    // SOI, an APP0 segment of length 4, then SOF0 with height 300 and width 500.
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0xf4, 0x03]);
    expect(jpegSize(bytes)).toEqual({ width: 500, height: 300 });
    expect(() => jpegSize(new Uint8Array([0xff, 0xd8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toThrow();
  });
});
