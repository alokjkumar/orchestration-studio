/**
 * Colour theme: a display preference, like the view state, and never simulation state.
 *
 * "system" (the default) follows the browser/OS setting through CSS alone: the stylesheet
 * declares `color-scheme: light dark` and every colour token is `light-dark(…)`. An explicit
 * choice sets `data-theme` on <html> (React Flow reads the same attribute) and is remembered
 * in this browser's localStorage. Choosing "system" again removes both, so the page reverts
 * to the browser default.
 */
export type ThemePreference = "system" | "light" | "dark";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];
export const THEME_STORAGE_KEY = "orchestration-studio:theme";

/** Anything unknown, missing or unreadable means "system". */
export function parseThemePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

/** The value for `data-theme` on <html>, or null to leave the browser default in charge. */
export function themeAttribute(preference: ThemePreference): "light" | "dark" | null {
  return preference === "system" ? null : preference;
}

/** The minimal storage interface used here (localStorage in the browser). */
export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readThemePreference(storage: ThemeStorage | undefined): ThemePreference {
  try {
    return parseThemePreference(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system"; // storage disabled or blocked
  }
}

export function writeThemePreference(storage: ThemeStorage | undefined, preference: ThemePreference): void {
  try {
    if (preference === "system") storage?.removeItem(THEME_STORAGE_KEY);
    else storage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Not remembered, but the choice still applies to this page.
  }
}

/** Applies a preference to the document root. */
export function applyThemePreference(root: { removeAttribute(name: string): void; setAttribute(name: string, value: string): void }, preference: ThemePreference): void {
  const attribute = themeAttribute(preference);
  if (attribute === null) root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", attribute);
}
