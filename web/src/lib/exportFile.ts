/**
 * Diagram export: what to draw and how to package it. Display only, like the view state:
 * an export never changes the simulation, the definition or the view on screen.
 *
 * The capture itself (DOM to image) happens in the browser (components/ExportDialog);
 * this module holds the pure rules: which view preferences an export uses, file names,
 * the capture resolution, and a minimal one-page PDF around a JPEG.
 */
import { presentGraph, type PresentedGraph } from "./collapse";
import type { WorkflowGraph } from "./graph";
import { mergeOutcomes } from "./outcomes";
import type { Subprocess } from "./presentation";
import { collapsedSet, type Mode, type ViewPrefs, type ViewState } from "./viewState";

export type ExportFormat = "pdf" | "svg" | "jpg";
/** The whole workflow, only the executed path, or exactly the area on screen. */
export type ExportScope = "full" | "path" | "view";

export interface ExportOptions {
  format: ExportFormat;
  scope: ExportScope;
  /** Which mode's look to export. "view" always uses the mode on screen. */
  mode: Mode;
}

export const EXPORT_FORMATS: readonly ExportFormat[] = ["pdf", "svg", "jpg"];

/** The mode an export is drawn in: the chosen one, except "view", which is what is on screen. */
export function exportMode(options: ExportOptions, screenMode: Mode): Mode {
  return options.scope === "view" ? screenMode : options.mode;
}

/**
 * The view preferences an export is drawn with: that mode's own preferences (layout,
 * direction, arrows, subprocesses, details, grouped outcomes), with the scope deciding
 * whether only the executed path is shown. "view" keeps the screen's choice.
 */
export function exportPrefs(view: ViewState, options: ExportOptions): ViewPrefs {
  const mode = exportMode(options, view.mode);
  const prefs = view.prefs[mode];
  if (options.scope === "view") return prefs;
  return { ...prefs, pathOnly: options.scope === "path" };
}

/** The presented graph for a mode's preferences: the same steps the screen applies. */
export function presentedFor(graph: WorkflowGraph, subprocesses: readonly Subprocess[], prefs: ViewPrefs, presenter: boolean): PresentedGraph {
  const collapsed = collapsedSet(
    prefs.collapse,
    subprocesses.map((s) => s.id),
  );
  const presented = presentGraph(graph, subprocesses, collapsed);
  return presenter && prefs.mergeOutcomes ? mergeOutcomes(presented) : presented;
}

/** A safe file-name segment: lower-case letters, digits and hyphens. */
function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "export"
  );
}

const SCOPE_NAMES: Record<ExportScope, string> = { full: "full-workflow", path: "executed-path", view: "current-view" };

/** e.g. "transaction-processing-successful-transaction-executed-path-presenter.pdf". */
export function exportFileName(system: string, scenario: string | null, options: ExportOptions, screenMode: Mode): string {
  const parts = [slug(system), ...(scenario ? [slug(scenario)] : []), SCOPE_NAMES[options.scope], exportMode(options, screenMode)];
  return `${parts.join("-")}.${options.format}`;
}

/** Browser canvas limits: every browser allows at least this per side and in total. */
export const MAX_CANVAS_SIDE = 16384;
export const MAX_CANVAS_AREA = 100_000_000;

/**
 * The pixel ratio for a raster capture: the preferred sharpness (2 = retina), reduced so
 * a large diagram stays within the canvas limits. Never below 0.25.
 */
export function capturePixelRatio(width: number, height: number, preferred = 2): number {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const bySide = MAX_CANVAS_SIDE / Math.max(w, h);
  const byArea = Math.sqrt(MAX_CANVAS_AREA / (w * h));
  return Math.max(0.25, Math.min(preferred, bySide, byArea));
}

/** CSS pixels to PDF points (1 px = 0.75 pt at 96 dpi). */
const PT_PER_PX = 0.75;

/**
 * A one-page PDF showing a JPEG at the given CSS size. The page is the size of the image,
 * so nothing is scaled or cropped. The JPEG is embedded as is (DCTDecode); `pixelWidth`
 * and `pixelHeight` are the JPEG's own dimensions.
 */
export function pdfFromJpeg(jpeg: Uint8Array, pixelWidth: number, pixelHeight: number, cssWidth: number, cssHeight: number): Uint8Array<ArrayBuffer> {
  const w = round2(cssWidth * PT_PER_PX);
  const h = round2(cssHeight * PT_PER_PX);
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
  const ascii = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? ascii.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: () => void) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    body();
    push("\nendobj\n");
  };

  // Header, then a comment of bytes above 127 that marks the file as binary (PDF 1.4, 7.5.2).
  push("%PDF-1.4\n%");
  push(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3]));
  push("\n");

  object(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  object(2, () => push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"));
  object(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`));
  object(4, () => {
    push(`<< /Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    push(jpeg);
    push("\nendstream");
  });
  object(5, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  object(6, () => push("<< /Producer (Orchestration Studio) >>"));

  const xref = length;
  push(`xref\n0 7\n0000000000 65535 f \n`);
  for (let n = 1; n <= 6; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return concat(chunks);
}

const round2 = (v: number) => Math.round(v * 100) / 100;

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The bytes of a base64 data URL ("data:image/jpeg;base64,…"). */
export function dataUrlBytes(dataUrl: string): Uint8Array<ArrayBuffer> {
  const comma = dataUrl.indexOf(",");
  if (comma < 0 || !dataUrl.slice(0, comma).endsWith(";base64")) throw new Error("Expected a base64 data URL");
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The text of an SVG data URL as html-to-image returns it ("data:image/svg+xml;charset=utf-8,<percent-encoded>"). */
export function svgDataUrlText(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  if (comma < 0 || !dataUrl.startsWith("data:image/svg+xml")) throw new Error("Expected an SVG data URL");
  const header = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  return header.endsWith(";base64") ? new TextDecoder().decode(dataUrlBytes(dataUrl)) : decodeURIComponent(body);
}

/** The width and height stored in a baseline or progressive JPEG's SOF marker. */
export function jpegSize(jpeg: Uint8Array): { width: number; height: number } {
  let i = 2; // after SOI
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = jpeg[i + 1]!;
    const segment = (jpeg[i + 2]! << 8) | jpeg[i + 3]!;
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (jpeg[i + 5]! << 8) | jpeg[i + 6]!, width: (jpeg[i + 7]! << 8) | jpeg[i + 8]! };
    }
    i += 2 + segment;
  }
  throw new Error("Not a JPEG: no frame header found");
}
