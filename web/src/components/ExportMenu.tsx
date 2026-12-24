import { ReactFlowProvider, type Viewport } from "@xyflow/react";
import { toJpeg, toSvg } from "html-to-image";
import { Download } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ExecutionOverlay } from "../lib/execution";
import {
  capturePixelRatio,
  dataUrlBytes,
  exportFileName,
  exportMode,
  exportPrefs,
  jpegSize,
  pdfFromJpeg,
  presentedFor,
  svgDataUrlText,
  type ExportFormat,
  type ExportOptions,
  type ExportScope,
} from "../lib/exportFile";
import type { WorkflowGraph as BaseGraph } from "../lib/graph";
import type { Subprocess } from "../lib/presentation";
import type { ViewState } from "../lib/viewState";
import { WorkflowGraph, type CaptureInfo } from "./WorkflowGraph";

/** What an export needs from the screen. Everything else is derived from the view state. */
export interface ExportContext {
  system: string;
  scenario: string | null;
  graph: BaseGraph;
  subprocesses: readonly Subprocess[];
  overlay: ExecutionOverlay | null;
  view: ViewState;
  hasPath: boolean;
  /** The diagram's viewport and size on screen, for "Current view". */
  screenView: () => { viewport: Viewport; width: number; height: number } | null;
}

const FORMAT_LABELS: Record<ExportFormat, string> = { pdf: "PDF", svg: "SVG", jpg: "JPG" };
const SCOPES: { id: ExportScope; label: string; hint: string }[] = [
  { id: "full", label: "Full workflow", hint: "Every step, with the executed path highlighted" },
  { id: "path", label: "Executed path only", hint: "Only the steps that ran" },
  { id: "view", label: "Current view", hint: "Exactly the area on screen, as it is zoomed" },
];

/**
 * The top-bar Export button and its options. An export renders the diagram again off
 * screen, in the light theme, with the chosen mode's view preferences, captures it, and
 * downloads the file. Nothing on screen changes, and nothing leaves the browser.
 */
export function ExportMenu({ context, disabledReason }: { context: ExportContext | null; disabledReason: string | null }) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<ExportOptions>({ format: "pdf", scope: "full", mode: "workspace" });
  const [job, setJob] = useState<ExportJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // The chosen look defaults to the mode on screen each time the menu opens.
  const openMenu = () => {
    if (context) setOptions((o) => ({ ...o, mode: context.view.mode, scope: o.scope === "path" && !context.hasPath ? "full" : o.scope }));
    setError(null);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapper.current && e.target instanceof Node && !wrapper.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !job && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, job]);

  const start = () => {
    if (!context) return;
    const mode = exportMode(options, context.view.mode);
    const prefs = exportPrefs(context.view, options);
    const screen = options.scope === "view" ? context.screenView() : null;
    if (options.scope === "view" && !screen) return setError("The diagram is not on screen.");
    setError(null);
    setJob({
      options,
      fileName: exportFileName(context.system, context.scenario, options, context.view.mode),
      prefs,
      presenter: mode === "presenter",
      presented: presentedFor(context.graph, context.subprocesses, prefs, mode === "presenter"),
      context,
      screen,
    });
  };
  const finish = (failure: unknown) => {
    setJob(null);
    if (failure) setError(`Export failed: ${failure instanceof Error ? failure.message : String(failure)}`);
    else setOpen(false);
  };

  const viewScope = options.scope === "view";
  const disabled = !context || !!disabledReason;
  return (
    <div className="export-menu" ref={wrapper}>
      <button
        className={`button button--small button--icon export-menu__button ${open ? "is-active" : ""}`}
        onClick={() => (open ? setOpen(false) : openMenu())}
        disabled={disabled}
        aria-label="Export diagram"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-tooltip={disabledReason ?? "Export the diagram as PDF, SVG or JPG"}
      >
        <Download size={16} strokeWidth={2} aria-hidden />
      </button>
      {open && context && (
        <div className="export-popover" role="dialog" aria-labelledby={titleId}>
          <div className="export-popover__title" id={titleId}>
            Export diagram
          </div>

          <fieldset className="export-field">
            <legend>Format</legend>
            <div className="segmented" role="radiogroup" aria-label="Format">
              {(["pdf", "svg", "jpg"] as const).map((f) => (
                <button key={f} role="radio" aria-checked={options.format === f} className={options.format === f ? "is-active" : ""} onClick={() => setOptions({ ...options, format: f })}>
                  {FORMAT_LABELS[f]}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="export-field">
            <legend>Contents</legend>
            {SCOPES.map((s) => {
              const unavailable = s.id === "path" && !context.hasPath;
              return (
                <label key={s.id} className={`export-choice ${unavailable ? "is-disabled" : ""}`}>
                  <input type="radio" name="export-scope" checked={options.scope === s.id} disabled={unavailable} onChange={() => setOptions({ ...options, scope: s.id })} />
                  <span>
                    {s.label}
                    <span className="export-choice__hint">{unavailable ? "Available once a run has a path" : s.hint}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          <fieldset className="export-field" disabled={viewScope}>
            <legend>Look</legend>
            <div className="segmented" role="radiogroup" aria-label="Look">
              {(["workspace", "presenter"] as const).map((m) => {
                const on = (viewScope ? context.view.mode : options.mode) === m;
                return (
                  <button key={m} role="radio" aria-checked={on} className={on ? "is-active" : ""} onClick={() => setOptions({ ...options, mode: m })}>
                    {m === "workspace" ? "Workspace" : "Presenter"}
                  </button>
                );
              })}
            </div>
            <p className="export-field__hint">{viewScope ? "Current view uses the mode on screen." : "Uses that mode's layout, arrows, subprocesses and labels. Exports are always light."}</p>
          </fieldset>

          {error && (
            <p className="export-popover__error" role="alert">
              {error}
            </p>
          )}
          <div className="export-popover__actions">
            <button className="button button--small" onClick={() => setOpen(false)} disabled={!!job}>
              Cancel
            </button>
            <button className="button button--small button--primary" onClick={start} disabled={!!job} aria-busy={!!job}>
              {job ? "Exporting…" : `Export ${FORMAT_LABELS[options.format]}`}
            </button>
          </div>
        </div>
      )}
      {job && <ExportStage job={job} onDone={finish} />}
    </div>
  );
}

interface ExportJob {
  options: ExportOptions;
  fileName: string;
  prefs: ReturnType<typeof exportPrefs>;
  presenter: boolean;
  presented: ReturnType<typeof presentedFor>;
  context: ExportContext;
  screen: { viewport: Viewport; width: number; height: number } | null;
}

/** How long to wait for React Flow to measure and draw every node and edge. */
const RENDER_TIMEOUT_MS = 5000;

/**
 * Renders the diagram off screen in the light theme, waits until every node and edge is
 * drawn, captures it, and downloads the file.
 */
function ExportStage({ job, onDone }: { job: ExportJob; onDone: (failure: unknown) => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<CaptureInfo | null>(null);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    if (!info) return;
    let cancelled = false;
    (async () => {
      const el = stage.current;
      if (!el) throw new Error("export stage missing");
      await until(() => el.querySelectorAll(".react-flow__node").length >= info.nodes && el.querySelectorAll(".react-flow__edge").length >= info.edges, RENDER_TIMEOUT_MS);
      await frames(2); // let the last measurements and edge labels settle
      if (cancelled) return;
      const flow = el.querySelector<HTMLElement>(".react-flow");
      if (!flow) throw new Error("diagram not rendered");
      const blob = await capture(flow, job.options.format, info.width, info.height, getComputedStyle(el).backgroundColor);
      if (!cancelled) download(blob, job.fileName);
    })().then(
      () => !cancelled && done.current(null),
      (e: unknown) => !cancelled && done.current(e),
    );
    return () => {
      cancelled = true;
    };
  }, [info, job]);

  const size = info ?? job.screen ?? { width: 2000, height: 2000 };
  const { prefs, presenter, presented, context } = job;
  return createPortal(
    <div ref={stage} className="export-stage" data-theme="light" aria-hidden="true" style={{ width: size.width, height: size.height }}>
      <ReactFlowProvider>
        <WorkflowGraph
          graph={presented}
          baseGraph={context.graph}
          overlay={context.overlay}
          direction={prefs.direction}
          edgeStyle={prefs.edgeStyle}
          layout={prefs.layout}
          pathOnly={prefs.pathOnly}
          presenter={presenter}
          details={prefs.details}
          selectedNodeId={null}
          onSelectNode={noop}
          onToggleSubprocess={noop}
          fitKey="export"
          stale={false}
          minimap={false}
          onToggleMinimap={noop}
          capture={{ viewport: job.screen?.viewport, onReady: setInfo }}
        />
      </ReactFlowProvider>
    </div>,
    document.body,
  );
}

const noop = () => {};

async function capture(el: HTMLElement, format: ExportFormat, width: number, height: number, backgroundColor: string): Promise<Blob> {
  const base = { width, height, backgroundColor, skipFonts: true, cacheBust: false };
  if (format === "svg") {
    const svg = svgDataUrlText(await toSvg(el, base));
    return new Blob([svg], { type: "image/svg+xml" });
  }
  const jpeg = dataUrlBytes(await toJpeg(el, { ...base, quality: 0.92, pixelRatio: capturePixelRatio(width, height) }));
  if (format === "jpg") return new Blob([jpeg], { type: "image/jpeg" });
  const { width: pw, height: ph } = jpegSize(jpeg);
  return new Blob([pdfFromJpeg(jpeg, pw, ph, width, height)], { type: "application/pdf" });
}

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const frames = (n: number) => new Promise<void>((resolve) => {
  const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
  step(n);
});

async function until(ready: () => boolean, timeoutMs: number): Promise<void> {
  const start = performance.now();
  while (!ready()) {
    if (performance.now() - start > timeoutMs) throw new Error("the diagram took too long to draw");
    await frames(1);
  }
}

