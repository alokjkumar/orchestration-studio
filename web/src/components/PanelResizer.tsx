import { useRef, useState } from "react";
import { clampPanelWidth, dragWidth, keyboardWidth, maxPanelWidth, PANEL_LIMITS, type PanelSide } from "../lib/panelSizes";

const OTHER: Record<PanelSide, PanelSide> = { left: "right", right: "left" };

/** The panel's width on screen (0 when closed or absent). */
function renderedWidth(side: PanelSide): number {
  const panel = document.querySelector<HTMLElement>(`.panel--${side}`);
  return panel && panel.offsetParent !== null ? panel.getBoundingClientRect().width : 0;
}

/**
 * A drag handle on a side panel's inner edge. Drag to resize, arrow keys (Shift for larger
 * steps), Home/End for the limits, and double-click to return to the default width.
 */
export function PanelResizer({ side, label, width, onChange }: { side: PanelSide; label: string; width: number | null; onChange: (width: number | null) => void }) {
  const drag = useRef<{ startX: number; startWidth: number; other: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  // A resized width is known; the default comes from the stylesheet, so read it.
  const current = width ?? (typeof document === "undefined" ? 0 : Math.round(renderedWidth(side)));
  const max = typeof window === "undefined" ? PANEL_LIMITS[side].max : maxPanelWidth(side, window.innerWidth, renderedWidth(OTHER[side]));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startWidth: renderedWidth(side), other: renderedWidth(OTHER[side]) };
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    onChange(clampPanelWidth(side, dragWidth(side, d.startWidth, d.startX, e.clientX), window.innerWidth, d.other));
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const next = keyboardWidth(side, renderedWidth(side), e.key, e.shiftKey, max);
    if (next === null) return;
    e.preventDefault();
    onChange(clampPanelWidth(side, next, window.innerWidth, renderedWidth(OTHER[side])));
  };

  return (
    <div
      className={`resizer resizer--${side} ${dragging ? "is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={PANEL_LIMITS[side].min}
      aria-valuemax={Math.round(max)}
      aria-valuenow={current}
      tabIndex={0}
      title={`${label}: drag, or use the arrow keys. Double-click to reset.`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onChange(null)}
      onKeyDown={onKeyDown}
    />
  );
}
