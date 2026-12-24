/**
 * Workspace side-panel widths: a display preference, never simulation state. A width of
 * null means "not resized": the stylesheet's default (which depends on the window size)
 * applies. Dragging or the keyboard sets an explicit width, clamped so the panel stays
 * usable and the diagram keeps room; double-clicking the handle resets it to null.
 */
export type PanelSide = "left" | "right";

export interface PanelLimits {
  min: number;
  max: number;
}

export const PANEL_LIMITS: Record<PanelSide, PanelLimits> = {
  left: { min: 240, max: 600 },
  right: { min: 300, max: 760 },
};

/** The diagram never gets narrower than this because of a resize. */
export const MIN_CANVAS_WIDTH = 420;

/** Keyboard steps for the resize handle (Shift for the larger step). */
export const KEY_STEP = 16;
export const KEY_STEP_LARGE = 64;

export type PanelWidths = Record<PanelSide, number | null>;

export const DEFAULT_PANEL_WIDTHS: PanelWidths = { left: null, right: null };

/**
 * The largest width one panel may take: its own limit, and what leaves the diagram
 * MIN_CANVAS_WIDTH next to the other panel (0 when that panel is closed).
 */
export function maxPanelWidth(side: PanelSide, viewportWidth: number, otherPanelWidth: number): number {
  const room = viewportWidth - otherPanelWidth - MIN_CANVAS_WIDTH;
  return Math.max(PANEL_LIMITS[side].min, Math.min(PANEL_LIMITS[side].max, room));
}

export function clampPanelWidth(side: PanelSide, width: number, viewportWidth: number, otherPanelWidth: number): number {
  const max = maxPanelWidth(side, viewportWidth, otherPanelWidth);
  return Math.round(Math.min(max, Math.max(PANEL_LIMITS[side].min, width)));
}

/**
 * The width while dragging: the left panel grows as the pointer moves right, the right
 * panel as it moves left.
 */
export function dragWidth(side: PanelSide, startWidth: number, startX: number, currentX: number): number {
  const dx = currentX - startX;
  return side === "left" ? startWidth + dx : startWidth - dx;
}

/**
 * The width after a key press on the handle, or null when the key does nothing. Arrow
 * keys move the handle in their direction (so ArrowRight widens the left panel and
 * narrows the right one); Home and End go to the minimum and maximum.
 */
export function keyboardWidth(side: PanelSide, current: number, key: string, large: boolean, max: number): number | null {
  const step = large ? KEY_STEP_LARGE : KEY_STEP;
  const toward = side === "left" ? 1 : -1;
  switch (key) {
    case "ArrowRight":
      return current + step * toward;
    case "ArrowLeft":
      return current - step * toward;
    case "Home":
      return PANEL_LIMITS[side].min;
    case "End":
      return max;
    default:
      return null;
  }
}
