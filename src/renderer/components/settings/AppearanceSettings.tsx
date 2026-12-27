import {
  FONT_HEAVINESS_HINTS,
  FONT_HEAVINESS_MIN,
  FONT_HEAVINESS_MAX,
  toFontHeaviness,
  type FontHeaviness,
} from "../../lib/fontHeaviness.js";
import type { JSX } from "react";
import { ACCENT_OPTIONS, type AccentId } from "../../lib/accent.js";
import {
  ACTIVITY_MARK_OPTIONS,
  SESSION_UNDERLINE_OPTIONS,
  setActivityMark,
  setSessionUnderline,
  useActivityMark,
  useSessionUnderline,
} from "../../lib/activityMark.js";
import {
  ACTIVITY_ICON_COLOR_MODE_OPTIONS,
  isActivityIconColorMode,
  setActivityIconColorMode,
  useActivityIconColorMode,
} from "../../lib/activityIconColorMode.js";
import {
  CHAT_WIDTH_HINTS,
  CHAT_WIDTH_MAX,
  CHAT_WIDTH_MIN,
  type ChatWidth,
} from "../../lib/chatWidth.js";
import {
  FONT_OPTIONS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  fontSizeBasePx,
  toFontSize,
  type FontFamilyId,
  type FontSize,
} from "../../lib/fonts.js";
import {
  INK_STRENGTH_HINTS,
  INK_STRENGTH_MAX,
  INK_STRENGTH_MIN,
  toInkStrength,
  type InkStrength,
} from "../../lib/inkStrength.js";
import {
  backgroundIntensityHint,
  DEFAULT_BACKGROUND_INTENSITY,
  BACKGROUND_INTENSITY_MAX,
  BACKGROUND_INTENSITY_MIN,
  toBackgroundIntensity,
  type BackgroundIntensity,
} from "../../lib/backgroundIntensity.js";
import {
  sidebarIntensityHint,
  DEFAULT_SIDEBAR_INTENSITY,
  SIDEBAR_INTENSITY_MAX,
  SIDEBAR_INTENSITY_MIN,
  toSidebarIntensity,
  type SidebarIntensity,
} from "../../lib/sidebarIntensity.js";
import {
  contrastHint,
  DEFAULT_CONTRAST,
  CONTRAST_MAX,
  CONTRAST_MIN,
  toContrast,
  type Contrast,
} from "../../lib/contrast.js";
import { setSidebarChatsNested, useSidebarChatNesting } from "../../lib/sidebarChatNesting.js";
import { setForkBarVisible, useForkBarVisible } from "../../lib/forkBarVisibility.js";
import { setMascotVisible, useMascotVisible } from "../../lib/mascotVisibility.js";
import { toScaleLevel } from "../../lib/scaleLevel.js";
import type { ReviewPanelSide } from "../../lib/reviewPanelSide.js";
import { resolveTheme, THEME_OPTIONS, type ThemeMode } from "../../lib/theme.js";
import { isUserBubbleTint, type UserBubbleTint } from "../../lib/userBubbleTint.js";
import { WINDOW_TRANSLUCENCY_MAX, WINDOW_TRANSLUCENCY_MIN } from "../../lib/windowTranslucency.js";
import {
  AccentPicker,
  ActivityMarkPicker,
  FontFamilyPicker,
  SegmentedControl,
  SettingGroup,
  SessionUnderlinePicker,
  SettingRow,
  Slider,
  ThemePicker,
  Toggle,
} from "./settingsPrimitives.js";

export function AppearanceSettings({
  fontFamily,
  onFontFamilyChange,
  themeMode,
  onThemeModeChange,
  browserThemeMode,
  onBrowserThemeModeChange,
  accentId,
  onAccentChange,
  userBubbleTint,
  onUserBubbleTintChange,
  sidebarClaudeArtifactsVisible = false,
  onSidebarClaudeArtifactsVisibleChange,
  sidebarArcsVisible,
  onSidebarArcsVisibleChange,
  sidebarArchivedVisible,
  onSidebarArchivedVisibleChange,
  sidebarPriorityVisible,
  sidebarTimestampsVisible,
  onSidebarPriorityVisibleChange,
  onSidebarTimestampsVisibleChange,
  windowTranslucent,
  onWindowTranslucentChange,
  windowTranslucency,
  onWindowTranslucencyChange,
  workspaceCardVisible,
  onWorkspaceCardVisibleChange,
  contextIndicatorEnabled,
  onContextIndicatorEnabledChange,
  prMilestoneCelebrationEnabled,
  onPrMilestoneCelebrationEnabledChange,
  chatWidth,
  onChatWidthChange,
  reviewPanelSide,
  onReviewPanelSideChange,
  fontSize,
  onFontSizeChange,
  chatFontSize,
  onChatFontSizeChange,
  fontHeaviness,
  onFontHeavinessChange,
  inkStrength,
  onInkStrengthChange,
  backgroundIntensity,
  onBackgroundIntensityChange,
  sidebarIntensity,
  onSidebarIntensityChange,
  contrast,
  onContrastChange,
}: {
  fontFamily: FontFamilyId;
  onFontFamilyChange: (id: FontFamilyId) => void;
  fontSize: FontSize;
  onFontSizeChange: (size: FontSize) => void;
  chatFontSize: FontSize;
  onChatFontSizeChange: (size: FontSize) => void;
  fontHeaviness: FontHeaviness;
  onFontHeavinessChange: (heaviness: FontHeaviness) => void;
  inkStrength: InkStrength;
  onInkStrengthChange: (strength: InkStrength) => void;
  backgroundIntensity: BackgroundIntensity;
  onBackgroundIntensityChange: (intensity: BackgroundIntensity) => void;
  sidebarIntensity: SidebarIntensity;
  onSidebarIntensityChange: (intensity: SidebarIntensity) => void;
  contrast: Contrast;
  onContrastChange: (contrast: Contrast) => void;
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
  browserThemeMode: ThemeMode;
  onBrowserThemeModeChange: (mode: ThemeMode) => void;
  accentId: AccentId;
  onAccentChange: (accentId: AccentId) => void;
  userBubbleTint: UserBubbleTint;
  onUserBubbleTintChange: (tint: UserBubbleTint) => void;
  sidebarClaudeArtifactsVisible?: boolean;
  onSidebarClaudeArtifactsVisibleChange?: (v: boolean) => void;
  sidebarArcsVisible: boolean;
  onSidebarArcsVisibleChange: (v: boolean) => void;
  sidebarArchivedVisible: boolean;
  onSidebarArchivedVisibleChange: (v: boolean) => void;
  sidebarPriorityVisible: boolean;
  sidebarTimestampsVisible: boolean;
  onSidebarPriorityVisibleChange: (v: boolean) => void;
  onSidebarTimestampsVisibleChange: (v: boolean) => void;
  windowTranslucent: boolean;
  onWindowTranslucentChange: (v: boolean) => void;
  windowTranslucency: number;
  onWindowTranslucencyChange: (v: number) => void;
  workspaceCardVisible: boolean;
  onWorkspaceCardVisibleChange: (v: boolean) => void;
  contextIndicatorEnabled: boolean;
  onContextIndicatorEnabledChange: (v: boolean) => void;
  prMilestoneCelebrationEnabled: boolean;
  onPrMilestoneCelebrationEnabledChange: (v: boolean) => void;
  chatWidth: ChatWidth;
  onChatWidthChange: (width: ChatWidth) => void;
  reviewPanelSide: ReviewPanelSide;
  onReviewPanelSideChange: (side: ReviewPanelSide) => void;
}): JSX.Element {
  // Chat width rides a 1–5 slider: 1 narrowest, 3 default, 5 widest.
  const pickChatWidth = (raw: number): void => {
    const width = toScaleLevel(raw);
    if (width) onChatWidthChange(width);
  };
  // Font sizes ride a 1–10 slider: each level is 1px of body text, 10px at 1
  // through 19px at 10, with 15px app and 17px agent-window defaults.
  const pickFontSize = (raw: number, apply: (size: FontSize) => void): void => {
    const size = toFontSize(String(raw));
    if (size) apply(size);
  };
  // Ink rides a 1–10 slider: 7 is the shipped ink, below it text fades toward
  // the page, above it toward black on paper and white on charcoal.
  const pickInkStrength = (raw: number): void => {
    const strength = toInkStrength(raw);
    if (strength) onInkStrengthChange(strength);
  };
  const pickBackgroundIntensity = (raw: number): void => {
    const intensity = toBackgroundIntensity(raw);
    if (intensity !== null) onBackgroundIntensityChange(intensity);
  };
  const pickSidebarIntensity = (raw: number): void => {
    const intensity = toSidebarIntensity(raw);
    if (intensity !== null) onSidebarIntensityChange(intensity);
  };
  const pickContrast = (raw: number): void => {
    const next = toContrast(raw);
    if (next !== null) onContrastChange(next);
  };
  const fontStack = FONT_OPTIONS.find((option) => option.id === fontFamily)?.stack;
  // Straight from the store rather than through props: every running mark in
  // the app subscribes to it, and a second copy in App state would be a second
  // source of truth. See lib/activityMark.ts.
  const activityMark = useActivityMark();
  const sessionUnderline = useSessionUnderline();
  const activityIconColorMode = useActivityIconColorMode();
  // Same reason as the activity mark: the fox renders from three unrelated
  // places, so it reads its own store rather than a prop. See lib/mascotVisibility.ts.
  const mascotVisible = useMascotVisible();
  const forkBarVisible = useForkBarVisible();
  const theme = resolveTheme(themeMode);
  const chatNesting = useSidebarChatNesting();

  return (
    <>
      <SettingGroup id="settings-theme" label="Theme">
        <SettingRow
          label="Theme"
          description={THEME_OPTIONS.find((option) => option.id === themeMode)?.hint}
          control={<ThemePicker value={themeMode} onChange={onThemeModeChange} />}
        />
        <SettingRow
          label="Browser theme"
          description="Controls websites independently of the Argmax interface. System follows macOS."
          control={
            <ThemePicker
              ariaLabel="Browser theme"
              name="browser-theme-mode"
              value={browserThemeMode}
              onChange={onBrowserThemeModeChange}
            />
          }
        />
        <SettingRow
          label="Background intensity"
          description={`Page and surface colors. ${backgroundIntensityHint(backgroundIntensity, theme)}`}
          control={
            <Slider
              ariaLabel="Background intensity"
              min={BACKGROUND_INTENSITY_MIN}
              max={BACKGROUND_INTENSITY_MAX}
              value={backgroundIntensity}
              valueLabel={String(backgroundIntensity)}
              onChange={pickBackgroundIntensity}
            />
          }
        />
        <SettingRow
          label="Sidebar intensity"
          description={`Side panel colors. ${sidebarIntensityHint(sidebarIntensity, theme)}`}
          control={
            <Slider
              ariaLabel="Sidebar intensity"
              min={SIDEBAR_INTENSITY_MIN}
              max={SIDEBAR_INTENSITY_MAX}
              value={sidebarIntensity}
              valueLabel={String(sidebarIntensity)}
              onChange={pickSidebarIntensity}
            />
          }
        />
        <SettingRow
          label="Contrast"
          description={`Borders and dividers between surfaces. ${contrastHint(contrast, theme)}`}
          control={
            <Slider
              ariaLabel="Contrast"
              min={CONTRAST_MIN}
              max={CONTRAST_MAX}
              value={contrast}
              valueLabel={String(contrast)}
              onChange={pickContrast}
            />
          }
        />
        <SettingRow
          label="Reset theme levels"
          description={`Restore background, sidebar and contrast defaults for ${theme} mode.`}
          control={
            <button
              type="button"
              className="settings-button settings-button-quiet"
              aria-label={`Reset ${theme} theme levels`}
              onClick={() => {
                onBackgroundIntensityChange(DEFAULT_BACKGROUND_INTENSITY[theme]);
                onSidebarIntensityChange(DEFAULT_SIDEBAR_INTENSITY[theme]);
                onContrastChange(DEFAULT_CONTRAST[theme]);
              }}
            >
              Reset
            </button>
          }
        />
        <SettingRow
          label="Accent"
          description={ACCENT_OPTIONS.find((option) => option.id === accentId)?.hint}
          control={<AccentPicker value={accentId} onChange={onAccentChange} />}
        />
        <SettingRow
          label="Activity icons"
          description={
            ACTIVITY_ICON_COLOR_MODE_OPTIONS.find((option) => option.id === activityIconColorMode)
              ?.hint
          }
          control={
            <SegmentedControl
              ariaLabel="Activity icons"
              name="activity-icon-color"
              value={activityIconColorMode}
              onChange={(value) => {
                if (isActivityIconColorMode(value)) setActivityIconColorMode(value);
              }}
              options={ACTIVITY_ICON_COLOR_MODE_OPTIONS.map((option) => ({
                value: option.id,
                label: option.label,
              }))}
            />
          }
        />
        <SettingRow
          label="Activity mark"
          description={ACTIVITY_MARK_OPTIONS.find((option) => option.id === activityMark)?.hint}
          htmlFor="settings-activity-mark"
          control={
            <ActivityMarkPicker
              inputId="settings-activity-mark"
              value={activityMark}
              onChange={setActivityMark}
            />
          }
        />
        <SettingRow
          label="Running row underline"
          description={
            SESSION_UNDERLINE_OPTIONS.find((option) => option.id === sessionUnderline)?.hint
          }
          htmlFor="settings-session-underline"
          control={
            <SessionUnderlinePicker
              inputId="settings-session-underline"
              value={sessionUnderline}
              onChange={setSessionUnderline}
            />
          }
        />
        <SettingRow
          label="Your message bubbles"
          description="Fill your own messages with the accent, or a quiet gray. The agent's replies stay unfilled either way."
          control={
            <SegmentedControl
              ariaLabel="Your message bubbles"
              name="user-bubble-tint"
              value={userBubbleTint}
              onChange={(v) => {
                if (isUserBubbleTint(v)) onUserBubbleTintChange(v);
              }}
              options={[
                { value: "accent", label: "Accent" },
                { value: "neutral", label: "Neutral" },
              ]}
            />
          }
        />
      </SettingGroup>

      <SettingGroup id="settings-typography" label="Typography">
        <SettingRow
          label="Font family"
          description="Interface and code."
          htmlFor="settings-font-family"
          control={
            <FontFamilyPicker
              inputId="settings-font-family"
              value={fontFamily}
              onChange={onFontFamilyChange}
            />
          }
        />
        {/* The one preview worth keeping: a name cannot show what a face looks like. */}
        <p className="settings-font-specimen" aria-hidden="true" style={{ fontFamily: fontStack }}>
          const argmax = (∑) ⇒ argmax · 0123456789
        </p>
        <SettingRow
          label="App font size"
          description={`Sidebar, titlebar, settings, and search. Body text at ${fontSizeBasePx(fontSize)}px.`}
          control={
            <Slider
              ariaLabel="App font size"
              min={FONT_SIZE_MIN}
              max={FONT_SIZE_MAX}
              value={fontSize}
              valueLabel={`${fontSizeBasePx(fontSize)}px`}
              onChange={(v) => pickFontSize(v, onFontSizeChange)}
            />
          }
        />
        <SettingRow
          label="Agent window font size"
          description={`Conversations, composers, and agent activity panes. Body text at ${fontSizeBasePx(chatFontSize)}px.`}
          control={
            <Slider
              ariaLabel="Agent window font size"
              min={FONT_SIZE_MIN}
              max={FONT_SIZE_MAX}
              value={chatFontSize}
              valueLabel={`${fontSizeBasePx(chatFontSize)}px`}
              onChange={(v) => pickFontSize(v, onChatFontSizeChange)}
            />
          }
        />
        <SettingRow
          label="Font heaviness"
          description={`Lighter or heavier text throughout the app. ${FONT_HEAVINESS_HINTS[fontHeaviness]} Some fonts change in larger steps.`}
          control={
            <Slider
              ariaLabel="Font heaviness"
              min={FONT_HEAVINESS_MIN}
              max={FONT_HEAVINESS_MAX}
              value={fontHeaviness}
              valueLabel={String(fontHeaviness)}
              onChange={(raw) => {
                const heaviness = toFontHeaviness(raw);
                if (heaviness) onFontHeavinessChange(heaviness);
              }}
            />
          }
        />
        <SettingRow
          label="Ink strength"
          description={`How hard text sits against the page, everywhere in the app. ${INK_STRENGTH_HINTS[inkStrength]}`}
          control={
            <Slider
              ariaLabel="Ink strength"
              min={INK_STRENGTH_MIN}
              max={INK_STRENGTH_MAX}
              value={inkStrength}
              valueLabel={String(inkStrength)}
              onChange={pickInkStrength}
            />
          }
        />
      </SettingGroup>

      <SettingGroup id="settings-layout" label="Layout">
        <SettingRow
          label="Chat width"
          description={`How wide a conversation runs before it stops growing. ${CHAT_WIDTH_HINTS[chatWidth]}`}
          control={
            <Slider
              ariaLabel="Chat width"
              min={CHAT_WIDTH_MIN}
              max={CHAT_WIDTH_MAX}
              value={chatWidth}
              valueLabel={String(chatWidth)}
              onChange={pickChatWidth}
            />
          }
        />
        <SettingRow
          label="Files panel side"
          description={
            reviewPanelSide === "left"
              ? "IDE order: changes and files on the left, the conversation on the right."
              : "Changes and files dock to the right of the conversation — how Argmax ships."
          }
          control={
            <SegmentedControl
              ariaLabel="Files panel side"
              name="review-panel-side"
              value={reviewPanelSide}
              onChange={(v) => onReviewPanelSideChange(v === "left" ? "left" : "right")}
              options={[
                { value: "left", label: "Left" },
                { value: "right", label: "Right" },
              ]}
            />
          }
        />
        <SettingRow
          label="Launched chats"
          description="Show chats beneath the chat that launched them."
          control={
            <SegmentedControl
              ariaLabel="Launched chats"
              name="sidebar-chat-nesting"
              value={chatNesting.nested ? "nested" : "separate"}
              onChange={(value) => setSidebarChatsNested(value === "nested")}
              options={[
                { value: "nested", label: "Nested" },
                { value: "separate", label: "Separate" },
              ]}
            />
          }
        />
        <SettingRow
          label="Show arcs"
          description="Show New arc and the Arcs section in the sidebar."
          control={
            <Toggle
              ariaLabel="Show arcs"
              checked={sidebarArcsVisible}
              onChange={onSidebarArcsVisibleChange}
            />
          }
        />
        <SettingRow
          label="Show archived chats"
          description="Show a collapsed Archived section at the bottom of the chat sidebar."
          control={
            <Toggle
              ariaLabel="Show archived chats"
              checked={sidebarArchivedVisible}
              onChange={onSidebarArchivedVisibleChange}
            />
          }
        />
        <SettingRow
          label="Show sidebar timestamps"
          description="Show time since the last activity beside each chat."
          control={
            <Toggle
              ariaLabel="Show sidebar timestamps"
              checked={sidebarTimestampsVisible}
              onChange={onSidebarTimestampsVisibleChange}
            />
          }
        />
        <SettingRow
          label="Priority section in sidebar"
          description="Float chats that need approval, are blocked, failed, or are ready for review to the top. Right-click a row to mark it done."
          control={
            <Toggle
              ariaLabel="Priority section in sidebar"
              checked={sidebarPriorityVisible}
              onChange={onSidebarPriorityVisibleChange}
            />
          }
        />
        {onSidebarClaudeArtifactsVisibleChange ? (
          <SettingRow
            label="Claude artifacts"
            description="Show Artifacts in the sidebar and review panel. Opens Claude artifacts in Argmax's browser."
            control={
              <Toggle
                ariaLabel="Claude artifacts"
                checked={sidebarClaudeArtifactsVisible}
                onChange={onSidebarClaudeArtifactsVisibleChange}
              />
            }
          />
        ) : null}
        <SettingRow
          label="Translucent window"
          description="Let the desktop show through the app's background, blurred the way Finder's sidebar is. Cards, panels and the composer stay solid."
          control={
            <Toggle
              ariaLabel="Translucent window"
              checked={windowTranslucent}
              onChange={onWindowTranslucentChange}
            />
          }
        />
        <SettingRow
          label="Window translucency"
          description="How much of the desktop shows through when the translucent window is on."
          control={
            <Slider
              ariaLabel="Window translucency"
              min={WINDOW_TRANSLUCENCY_MIN}
              max={WINDOW_TRANSLUCENCY_MAX}
              value={windowTranslucency}
              valueLabel={`${windowTranslucency}%`}
              disabled={!windowTranslucent}
              onChange={onWindowTranslucencyChange}
            />
          }
        />
        <SettingRow
          label="Workspace card in agent view"
          description="Branch, changed lines, and one click into changes, files, terminal, and the pull request. Needs a pane wide enough to sit beside the conversation."
          control={
            <Toggle
              ariaLabel="Workspace card in agent view"
              checked={workspaceCardVisible}
              onChange={onWorkspaceCardVisibleChange}
            />
          }
        />
        <SettingRow
          label="Fork bar in forked chats"
          description="Name the chat a fork came from, with a link back to it and Bring findings back."
          control={
            <Toggle
              ariaLabel="Fork bar in forked chats"
              checked={forkBarVisible}
              onChange={setForkBarVisible}
            />
          }
        />
        <SettingRow
          label="Fox mascot"
          description="Draw the fox on the launch screen, the empty state, and the mobile new-chat screen."
          control={
            <Toggle ariaLabel="Fox mascot" checked={mascotVisible} onChange={setMascotVisible} />
          }
        />
        <SettingRow
          label="Context indicator in composer"
          description="Show the session's context-window usage beside the model in active chats."
          control={
            <Toggle
              ariaLabel="Context indicator in composer"
              checked={contextIndicatorEnabled}
              onChange={onContextIndicatorEnabledChange}
            />
          }
        />
        <SettingRow
          label="Celebrate PR milestones"
          description="Play a pixel sweep when GitHub confirms a new pull request or merge."
          control={
            <Toggle
              ariaLabel="Celebrate PR milestones"
              checked={prMilestoneCelebrationEnabled}
              onChange={onPrMilestoneCelebrationEnabledChange}
            />
          }
        />
      </SettingGroup>
    </>
  );
}
