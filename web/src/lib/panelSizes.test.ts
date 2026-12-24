import { describe, expect, it } from "vitest";
import { clampPanelWidth, dragWidth, keyboardWidth, KEY_STEP, KEY_STEP_LARGE, maxPanelWidth, MIN_CANVAS_WIDTH, PANEL_LIMITS } from "./panelSizes";

describe("panel sizes", () => {
  it("keeps a width within the panel's limits", () => {
    expect(clampPanelWidth("left", 100, 2000, 400)).toBe(PANEL_LIMITS.left.min);
    expect(clampPanelWidth("left", 5000, 4000, 400)).toBe(PANEL_LIMITS.left.max);
    expect(clampPanelWidth("right", 100, 2000, 330)).toBe(PANEL_LIMITS.right.min);
    expect(clampPanelWidth("right", 450.6, 2000, 330)).toBe(451);
  });

  it("leaves the diagram room next to the other panel", () => {
    // 1440 wide, right panel 400: the left panel may take 1440 - 400 - 420 = 620, capped at 600.
    expect(maxPanelWidth("left", 1440, 400)).toBe(600);
    // 1280 wide, right panel 500: 1280 - 500 - 420 = 360.
    expect(maxPanelWidth("left", 1280, 500)).toBe(360);
    expect(clampPanelWidth("left", 500, 1280, 500)).toBe(360);
    // A closed other panel (width 0) leaves more room.
    expect(maxPanelWidth("right", 1280, 0)).toBe(Math.min(PANEL_LIMITS.right.max, 1280 - MIN_CANVAS_WIDTH));
  });

  it("never goes below the minimum, even when the window is too narrow for both", () => {
    expect(maxPanelWidth("left", 1024, 700)).toBe(PANEL_LIMITS.left.min);
    expect(clampPanelWidth("left", 400, 1024, 700)).toBe(PANEL_LIMITS.left.min);
  });

  it("grows the left panel to the right and the right panel to the left", () => {
    expect(dragWidth("left", 330, 330, 400)).toBe(400);
    expect(dragWidth("left", 330, 330, 300)).toBe(300);
    expect(dragWidth("right", 400, 1000, 900)).toBe(500);
    expect(dragWidth("right", 400, 1000, 1100)).toBe(300);
  });

  it("moves the handle in the arrow's direction, with a larger step on Shift", () => {
    expect(keyboardWidth("left", 330, "ArrowRight", false, 600)).toBe(330 + KEY_STEP);
    expect(keyboardWidth("left", 330, "ArrowLeft", true, 600)).toBe(330 - KEY_STEP_LARGE);
    expect(keyboardWidth("right", 400, "ArrowLeft", false, 700)).toBe(400 + KEY_STEP);
    expect(keyboardWidth("right", 400, "ArrowRight", false, 700)).toBe(400 - KEY_STEP);
    expect(keyboardWidth("right", 400, "Home", false, 700)).toBe(PANEL_LIMITS.right.min);
    expect(keyboardWidth("right", 400, "End", false, 700)).toBe(700);
    expect(keyboardWidth("left", 330, "Enter", false, 600)).toBeNull();
  });
});
