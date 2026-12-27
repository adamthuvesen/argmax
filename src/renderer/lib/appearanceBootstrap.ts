import { APPEARANCE_LEVEL_PATTERN } from "./appearanceLevel.js";
import {
  BACKGROUND_INTENSITY_STORAGE_KEY,
  DEFAULT_BACKGROUND_INTENSITY,
  LEGACY_BACKGROUND_INTENSITY_PATTERN,
  LEGACY_BACKGROUND_INTENSITY_STORAGE_KEY,
} from "./backgroundIntensity.js";
import { CONTRAST_STORAGE_KEY, DEFAULT_CONTRAST } from "./contrast.js";
import { DEFAULT_SIDEBAR_INTENSITY, SIDEBAR_INTENSITY_STORAGE_KEY } from "./sidebarIntensity.js";
import { THEME_OPTIONS, THEME_STORAGE_KEY } from "./theme.js";

const quoted = JSON.stringify;

function resolvedTheme(defaultMode: "system" | "dark"): string {
  return `var raw = localStorage.getItem(${quoted(THEME_STORAGE_KEY)});
var mode = ${THEME_OPTIONS.map((option) => `raw === ${quoted(option.id)}`).join(" || ")} ? raw : ${quoted(defaultMode)};
var resolved = mode === "system"
  ? window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  : mode;
root.setAttribute("data-theme", resolved);`;
}

function desktopBody(): string {
  return `try {
${resolvedTheme("system")}
var levelPattern = ${APPEARANCE_LEVEL_PATTERN.toString()};
function level(key, shared, defaults) {
  var saved = localStorage.getItem(key + "." + resolved);
  if (levelPattern.test(saved || "")) return saved;
  return levelPattern.test(shared || "") ? shared : String(defaults[resolved]);
}
var legacy = localStorage.getItem(${quoted(LEGACY_BACKGROUND_INTENSITY_STORAGE_KEY)});
var shared = localStorage.getItem(${quoted(BACKGROUND_INTENSITY_STORAGE_KEY)});
if (!levelPattern.test(shared || "") && ${LEGACY_BACKGROUND_INTENSITY_PATTERN.toString()}.test(legacy || "")) {
  shared = String(Number(legacy) * 10);
}
var intensity = level(${quoted(BACKGROUND_INTENSITY_STORAGE_KEY)}, shared, ${quoted(DEFAULT_BACKGROUND_INTENSITY)});
root.setAttribute("data-background-intensity", intensity);
root.style.setProperty("--background-intensity", intensity);
var contrast = level(${quoted(CONTRAST_STORAGE_KEY)}, localStorage.getItem(${quoted(CONTRAST_STORAGE_KEY)}), ${quoted(DEFAULT_CONTRAST)});
root.setAttribute("data-contrast", contrast);
root.style.setProperty("--contrast", contrast);
var sidebar = level(${quoted(SIDEBAR_INTENSITY_STORAGE_KEY)}, localStorage.getItem(${quoted(SIDEBAR_INTENSITY_STORAGE_KEY)}), ${quoted(DEFAULT_SIDEBAR_INTENSITY)});
root.setAttribute("data-sidebar-intensity", sidebar);
root.style.setProperty("--sidebar-intensity", sidebar);
} catch (e) {
root.setAttribute("data-theme", window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}`;
}

/**
 * The inline script that paints the saved appearance before React mounts, so a
 * cold start has no flash. It runs before any module loads and cannot import, so
 * `scripts/build-appearance-bootstrap.mjs` writes this text into index.html,
 * using the keys and rules of the modules that own them.
 */
export function appearanceBootstrapScript(): string {
  return `(function () {
var root = document.documentElement;
${desktopBody()}
})();`;
}
