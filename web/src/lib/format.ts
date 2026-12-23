/** Display helpers shared by components. Presentation only. */
import type { NodeType } from "../../../engine/types";

export const NODE_TYPE_META: Record<NodeType, { label: string; glyph: string }> = {
  trigger: { label: "Trigger", glyph: "▶" },
  service: { label: "Service call", glyph: "⇄" },
  decision: { label: "Decision", glyph: "◆" },
  action: { label: "Action", glyph: "ƒ" },
  stateUpdate: { label: "State update", glyph: "≔" },
  outcome: { label: "Outcome", glyph: "■" },
};

export const NODE_TYPES_IN_ORDER: NodeType[] = ["trigger", "service", "decision", "action", "stateUpdate", "outcome"];

/** Number of colours in the component palette (see --component-N in styles.css). */
export const COMPONENT_PALETTE_SIZE = 8;

export function componentColor(index: number): string {
  return `var(--component-${index % COMPONENT_PALETTE_SIZE})`;
}

/** JSON-ish rendering that keeps null, strings and missing values distinguishable. */
export function formatValue(value: unknown): string {
  if (value === undefined) return "(missing)";
  return JSON.stringify(value);
}
