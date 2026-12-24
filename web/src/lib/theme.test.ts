import { describe, expect, it } from "vitest";
import { applyThemePreference, parseThemePreference, readThemePreference, themeAttribute, THEME_STORAGE_KEY, writeThemePreference, type ThemeStorage } from "./theme";

function memoryStorage(initial: Record<string, string> = {}): ThemeStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (Object.hasOwn(data, k) ? data[k]! : null),
    setItem: (k, v) => void (data[k] = v),
    removeItem: (k) => void delete data[k],
  };
}

const throwing: ThemeStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

describe("theme preference", () => {
  it("defaults to the system setting for anything but an explicit light or dark", () => {
    for (const v of [null, undefined, "", "System", "blue", 1, {}]) expect(parseThemePreference(v)).toBe("system");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
  });

  it("sets data-theme only for an explicit choice", () => {
    expect(themeAttribute("system")).toBeNull();
    expect(themeAttribute("light")).toBe("light");
    expect(themeAttribute("dark")).toBe("dark");
  });

  it("remembers an explicit choice and forgets it when reverting to system", () => {
    const storage = memoryStorage();
    expect(readThemePreference(storage)).toBe("system");
    writeThemePreference(storage, "dark");
    expect(storage.data[THEME_STORAGE_KEY]).toBe("dark");
    expect(readThemePreference(storage)).toBe("dark");
    writeThemePreference(storage, "system");
    expect(Object.hasOwn(storage.data, THEME_STORAGE_KEY)).toBe(false);
    expect(readThemePreference(storage)).toBe("system");
  });

  it("falls back to system when storage is missing, blocked or holds junk", () => {
    expect(readThemePreference(undefined)).toBe("system");
    expect(readThemePreference(throwing)).toBe("system");
    expect(readThemePreference(memoryStorage({ [THEME_STORAGE_KEY]: "neon" }))).toBe("system");
    expect(() => writeThemePreference(throwing, "dark")).not.toThrow();
    expect(() => writeThemePreference(undefined, "light")).not.toThrow();
  });

  it("applies and removes the attribute on the root", () => {
    const attrs = new Map<string, string>();
    const root = { setAttribute: (n: string, v: string) => void attrs.set(n, v), removeAttribute: (n: string) => void attrs.delete(n) };
    applyThemePreference(root, "dark");
    expect(attrs.get("data-theme")).toBe("dark");
    applyThemePreference(root, "light");
    expect(attrs.get("data-theme")).toBe("light");
    applyThemePreference(root, "system");
    expect(attrs.has("data-theme")).toBe(false);
  });
});
