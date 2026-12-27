import type { ResolvedTheme } from "./theme.js";

/** A saved appearance level: a whole number from 0 to 100, as localStorage holds it. */
export const APPEARANCE_LEVEL_PATTERN = /^(?:100|[1-9]?\d)$/;

/** Older versions saved a shared value even on first launch. Keep it as a
 * fallback until the user edits or resets that slider for this theme. */
export function readAppearanceLevel(key: string, theme: ResolvedTheme): number | null {
  if (typeof window === "undefined") return null;
  for (const candidate of [`${key}.${theme}`, key]) {
    const value = window.localStorage.getItem(candidate);
    if (value !== null && APPEARANCE_LEVEL_PATTERN.test(value)) return Number(value);
  }
  return null;
}
