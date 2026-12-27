import { readStoredTheme, resolveTheme, type ResolvedTheme } from "./theme.js";
import { APPEARANCE_LEVEL_PATTERN, readAppearanceLevel } from "./appearanceLevel.js";

/** Independent side-panel colors, from softer tones to stronger theme colors. */
export type SidebarIntensity = number;

export const SIDEBAR_INTENSITY_MIN = 0;
export const SIDEBAR_INTENSITY_MAX = 100;
export const DEFAULT_SIDEBAR_INTENSITY = { dark: 91, light: 75 } as const;
export const SIDEBAR_INTENSITY_STORAGE_KEY = "argmax.sidebar.level";
export const SIDEBAR_INTENSITY_PRESETS: readonly SidebarIntensity[] = [0, 25, 50, 70, 85, 100];

export function sidebarIntensityHint(intensity: SidebarIntensity, theme: ResolvedTheme): string {
  const standard = DEFAULT_SIDEBAR_INTENSITY[theme];
  if (intensity === standard) return "Default.";
  if (intensity === SIDEBAR_INTENSITY_MIN)
    return "Light gray in dark mode, soft gray in light mode.";
  if (intensity === SIDEBAR_INTENSITY_MAX)
    return "Deep near-black in dark mode, pure white in light mode.";
  return intensity < standard ? "Softer than default." : "Stronger than default.";
}

export function toSidebarIntensity(
  raw: string | number | null | undefined,
): SidebarIntensity | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= SIDEBAR_INTENSITY_MIN && raw <= SIDEBAR_INTENSITY_MAX
      ? raw
      : null;
  }
  if (typeof raw !== "string" || !APPEARANCE_LEVEL_PATTERN.test(raw)) return null;
  return Number(raw);
}

export function readStoredSidebarIntensity(
  theme: ResolvedTheme = resolveTheme(readStoredTheme()),
): SidebarIntensity {
  const stored = readAppearanceLevel(SIDEBAR_INTENSITY_STORAGE_KEY, theme);
  return stored ?? DEFAULT_SIDEBAR_INTENSITY[theme];
}

export function applySidebarIntensityToDocument(intensity: SidebarIntensity): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-sidebar-intensity", String(intensity));
  root.style.setProperty("--sidebar-intensity", String(intensity));
}
