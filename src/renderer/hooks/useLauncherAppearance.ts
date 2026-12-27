import {
  applyFontHeavinessToDocument,
  FONT_HEAVINESS_STORAGE_KEY,
  readStoredFontHeaviness,
  type FontHeaviness,
} from "../lib/fontHeaviness.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  applyFontSizeToDocument,
  applyFontToDocument,
  CHAT_FONT_SIZE_STORAGE_KEY,
  FONT_SIZE_STORAGE_KEY,
  FONT_STORAGE_KEY,
  loadFontAssets,
  readStoredChatFontSize,
  readStoredFontSize,
  readStoredFont,
  type FontSize,
  type FontFamilyId,
} from "../lib/fonts.js";
import {
  applyInkStrengthToDocument,
  INK_STRENGTH_STORAGE_KEY,
  readStoredInkStrength,
  type InkStrength,
} from "../lib/inkStrength.js";
import {
  applyBackgroundIntensityToDocument,
  BACKGROUND_INTENSITY_STORAGE_KEY,
  readStoredBackgroundIntensity,
  type BackgroundIntensity,
} from "../lib/backgroundIntensity.js";
import {
  applySidebarIntensityToDocument,
  SIDEBAR_INTENSITY_STORAGE_KEY,
  readStoredSidebarIntensity,
  type SidebarIntensity,
} from "../lib/sidebarIntensity.js";
import {
  applyContrastToDocument,
  CONTRAST_STORAGE_KEY,
  readStoredContrast,
  type Contrast,
} from "../lib/contrast.js";
import {
  applyAccentToDocument,
  readStoredAccent,
  writeStoredAccent,
  type AccentId,
} from "../lib/accent.js";
import {
  applyUserBubbleTintToDocument,
  readStoredUserBubbleTint,
  writeStoredUserBubbleTint,
  type UserBubbleTint,
} from "../lib/userBubbleTint.js";
import { DEFAULT_IDE_KEY, NO_DEFAULT_IDE, readStoredDefaultIde } from "../lib/ide.js";
import type { DetectedIde, IdeId } from "../../shared/types.js";
import { errorMessage } from "../../shared/error.js";
import { logger } from "../../shared/logger.js";
import type { ResolvedTheme, ThemeMode } from "../lib/theme.js";
import {
  animateThemeChange,
  applyThemeToDocument,
  prefersDarkSystem,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
} from "../lib/theme.js";
import { readStoredBrowserTheme, writeStoredBrowserTheme } from "../lib/browserTheme.js";

function useResolvedTheme(mode: ThemeMode): ResolvedTheme {
  const [systemDark, setSystemDark] = useState(prefersDarkSystem);
  useLayoutEffect(() => {
    if (mode !== "system" || !window.matchMedia) return;
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    // The OS may have changed while an explicit theme was selected.
    setSystemDark(mql.matches);
    const onChange = (): void => {
      animateThemeChange();
      setSystemDark(mql.matches);
    };
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, [mode]);
  return resolveTheme(mode, systemDark);
}

function useThemeLevel(
  theme: ResolvedTheme,
  key: string,
  read: (theme: ResolvedTheme) => number,
): [number, (value: number) => void] {
  const [values, setValues] = useState(() => ({ light: read("light"), dark: read("dark") }));
  const change = useCallback(
    (value: number) => {
      setValues((previous) => ({ ...previous, [theme]: value }));
      window.localStorage.setItem(`${key}.${theme}`, String(value));
    },
    [key, theme],
  );
  return [values[theme], change];
}

// The inline script in index.html restores some of these keys before React
// mounts. A new persisted key must be mirrored there or listed as React-only
// in lib/prePaintScript.test.ts, which fails until one of the two happens.
export function useLauncherAppearance(): {
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  browserThemeMode: ThemeMode;
  setBrowserThemeMode: (mode: ThemeMode) => void;
  accentId: AccentId;
  setAccentId: (accentId: AccentId) => void;
  userBubbleTint: UserBubbleTint;
  setUserBubbleTint: (tint: UserBubbleTint) => void;
  fontFamily: FontFamilyId;
  setFontFamily: (font: FontFamilyId) => void;
  fontSize: FontSize;
  setFontSize: (fontSize: FontSize) => void;
  chatFontSize: FontSize;
  setChatFontSize: (fontSize: FontSize) => void;
  fontHeaviness: FontHeaviness;
  setFontHeaviness: (heaviness: FontHeaviness) => void;
  inkStrength: InkStrength;
  setInkStrength: (strength: InkStrength) => void;
  backgroundIntensity: BackgroundIntensity;
  setBackgroundIntensity: (intensity: BackgroundIntensity) => void;
  sidebarIntensity: SidebarIntensity;
  setSidebarIntensity: (intensity: SidebarIntensity) => void;
  contrast: Contrast;
  setContrast: (contrast: Contrast) => void;
  defaultIde: IdeId | null;
  setDefaultIde: (ide: IdeId | null) => void;
  detectedIdes: DetectedIde[];
} {
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readStoredTheme());
  const [browserThemeMode, setBrowserThemeMode] = useState<ThemeMode>(() =>
    readStoredBrowserTheme(),
  );
  const [accentId, setAccentId] = useState<AccentId>(() => readStoredAccent());
  const [userBubbleTint, setUserBubbleTint] = useState<UserBubbleTint>(() =>
    readStoredUserBubbleTint(),
  );
  const [fontFamily, setFontFamily] = useState<FontFamilyId>(() => readStoredFont());
  const [fontSize, setFontSize] = useState<FontSize>(() => readStoredFontSize());
  const [chatFontSize, setChatFontSize] = useState<FontSize>(() => readStoredChatFontSize());
  const [fontHeaviness, setFontHeaviness] = useState<FontHeaviness>(readStoredFontHeaviness);
  const [inkStrength, setInkStrength] = useState<InkStrength>(() => readStoredInkStrength());
  const theme = useResolvedTheme(themeMode);
  const [backgroundIntensity, setBackgroundIntensity] = useThemeLevel(
    theme,
    BACKGROUND_INTENSITY_STORAGE_KEY,
    readStoredBackgroundIntensity,
  );
  const [sidebarIntensity, setSidebarIntensity] = useThemeLevel(
    theme,
    SIDEBAR_INTENSITY_STORAGE_KEY,
    readStoredSidebarIntensity,
  );
  const [contrast, setContrast] = useThemeLevel(theme, CONTRAST_STORAGE_KEY, readStoredContrast);
  const [defaultIde, setDefaultIde] = useState<IdeId | null>(() => readStoredDefaultIde());
  const [detectedIdes, setDetectedIdes] = useState<DetectedIde[]>([]);
  const ideListLoadedRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(FONT_STORAGE_KEY, fontFamily);
    applyFontToDocument(fontFamily);
    void loadFontAssets(fontFamily);
  }, [fontFamily]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(fontSize));
    applyFontSizeToDocument(fontSize);
  }, [fontSize]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(CHAT_FONT_SIZE_STORAGE_KEY, String(chatFontSize));
  }, [chatFontSize]);

  useEffect(() => {
    window.localStorage.setItem(FONT_HEAVINESS_STORAGE_KEY, String(fontHeaviness));
    applyFontHeavinessToDocument(fontHeaviness);
  }, [fontHeaviness]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(INK_STRENGTH_STORAGE_KEY, String(inkStrength));
    applyInkStrengthToDocument(inkStrength);
  }, [inkStrength]);

  useLayoutEffect(() => {
    applyThemeToDocument(theme);
    applyBackgroundIntensityToDocument(backgroundIntensity);
    applySidebarIntensityToDocument(sidebarIntensity);
    applyContrastToDocument(contrast);
  }, [theme, backgroundIntensity, sidebarIntensity, contrast]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    writeStoredAccent(accentId);
    applyAccentToDocument(accentId);
  }, [accentId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    writeStoredUserBubbleTint(userBubbleTint);
    applyUserBubbleTintToDocument(userBubbleTint);
  }, [userBubbleTint]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    writeStoredTheme(themeMode);
    if (window.argmax) void window.argmax.system.setTheme(themeMode);
  }, [themeMode, theme]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    writeStoredBrowserTheme(browserThemeMode);
    if (window.argmax?.browser) {
      void window.argmax.browser.setTheme(browserThemeMode).catch((error: unknown) => {
        logger.warn("renderer.launcher", "browser theme update failed", {
          error: errorMessage(error),
        });
      });
    }
  }, [browserThemeMode]);

  useEffect(() => {
    if (ideListLoadedRef.current) return;
    if (!window.argmax) return;
    ideListLoadedRef.current = true;
    void window.argmax.system
      .listDetectedIdes()
      .then((list) => setDetectedIdes(list))
      .catch((error: unknown) => {
        // Detection failure leaves detectedIdes empty and the button disables;
        // log a breadcrumb so the empty list isn't a silent fallback.
        logger.warn("renderer.launcher", "IDE detection failed", {
          error: errorMessage(error),
        });
      });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // "Ask each time" persists as a sentinel: a removed key would fall back
    // to the factory default (Cursor) on the next launch.
    window.localStorage.setItem(DEFAULT_IDE_KEY, defaultIde ?? NO_DEFAULT_IDE);
  }, [defaultIde]);

  return {
    themeMode,
    setThemeMode,
    browserThemeMode,
    setBrowserThemeMode,
    accentId,
    setAccentId,
    userBubbleTint,
    setUserBubbleTint,
    fontFamily,
    setFontFamily,
    fontSize,
    setFontSize,
    chatFontSize,
    setChatFontSize,
    fontHeaviness,
    setFontHeaviness,
    inkStrength,
    setInkStrength,
    backgroundIntensity,
    setBackgroundIntensity,
    sidebarIntensity,
    setSidebarIntensity,
    contrast,
    setContrast,
    defaultIde,
    setDefaultIde,
    detectedIdes,
  };
}
