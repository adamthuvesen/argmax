import { readStoredTheme, resolveTheme, type ResolvedTheme } from "./theme.js";
import { APPEARANCE_LEVEL_PATTERN, readAppearanceLevel } from "./appearanceLevel.js";

/**
 * How strongly the app background follows the active theme, a whole number
 * from 0 to 100. Dark mode runs from a lifted charcoal at 0 through the shipped
 * palette at 70 to a deep near-black at 100; light mode runs from soft gray at 0
 * through warm paper at 10 to pure white at 100. The arithmetic lives in
 * styles/background-intensity.css.
 */
export type BackgroundIntensity = number;

export const BACKGROUND_INTENSITY_MIN = 0;
export const BACKGROUND_INTENSITY_MAX = 100;
export const DEFAULT_BACKGROUND_INTENSITY = { dark: 75, light: 90 } as const;
export const BACKGROUND_INTENSITY_STORAGE_KEY = "argmax.background.level";
/** The former 1–10 scale. Level n carried over as n × 10, so a saved 7 remains 70. */
export const LEGACY_BACKGROUND_INTENSITY_STORAGE_KEY = "argmax.background.intensity";
export const LEGACY_BACKGROUND_INTENSITY_PATTERN = /^(?:[1-9]|10)$/;

/** Named stops offered in the command palette. */
export const BACKGROUND_INTENSITY_PRESETS: readonly BackgroundIntensity[] = [
  0, 25, 50, 70, 85, 100,
];

export function backgroundIntensityHint(
  intensity: BackgroundIntensity,
  theme: ResolvedTheme,
): string {
  const standard = DEFAULT_BACKGROUND_INTENSITY[theme];
  if (intensity === standard) return "Default.";
  if (intensity === BACKGROUND_INTENSITY_MIN)
    return "Lightest: light gray in dark mode, soft gray in light mode.";
  if (intensity === BACKGROUND_INTENSITY_MAX)
    return "Deepest near-black in dark mode, pure white in light mode.";
  return intensity < standard ? "Softer than default." : "Stronger than default.";
}

export function toBackgroundIntensity(
  raw: string | number | null | undefined,
): BackgroundIntensity | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) &&
      raw >= BACKGROUND_INTENSITY_MIN &&
      raw <= BACKGROUND_INTENSITY_MAX
      ? raw
      : null;
  }
  if (typeof raw !== "string" || !APPEARANCE_LEVEL_PATTERN.test(raw)) return null;
  return Number(raw);
}

export function readStoredBackgroundIntensity(
  theme: ResolvedTheme = resolveTheme(readStoredTheme()),
): BackgroundIntensity {
  const stored = readAppearanceLevel(BACKGROUND_INTENSITY_STORAGE_KEY, theme);
  if (stored !== null) return stored;
  if (typeof window === "undefined") return DEFAULT_BACKGROUND_INTENSITY[theme];
  const legacy = window.localStorage.getItem(LEGACY_BACKGROUND_INTENSITY_STORAGE_KEY);
  return LEGACY_BACKGROUND_INTENSITY_PATTERN.test(legacy ?? "")
    ? Number(legacy) * 10
    : DEFAULT_BACKGROUND_INTENSITY[theme];
}

export function applyBackgroundIntensityToDocument(intensity: BackgroundIntensity): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-background-intensity", String(intensity));
  root.style.setProperty("--background-intensity", String(intensity));
}
