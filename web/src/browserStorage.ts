import type { ThemeStorage } from "./lib/theme";

/** This browser's localStorage, or undefined when it is disabled or blocked. */
export function browserStorage(): ThemeStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
