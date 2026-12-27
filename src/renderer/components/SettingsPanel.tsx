import type { FontHeaviness } from "../lib/fontHeaviness.js";
import { systemActions } from "../data/bridgeActions.js";
import { useBridgeQuery } from "../data/useBridgeQuery.js";
import type { ProviderId } from "../../shared/types.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from "react";
import type {
  DetectedIde,
  DiagnosticsReport,
  DiscoveredProvider,
  IdeId,
  ProjectSummary,
  RoutingSettings,
} from "../../shared/types.js";
import type { FontFamilyId, FontSize } from "../lib/fonts.js";
import type { InkStrength } from "../lib/inkStrength.js";
import type { BackgroundIntensity } from "../lib/backgroundIntensity.js";
import type { SidebarIntensity } from "../lib/sidebarIntensity.js";
import type { Contrast } from "../lib/contrast.js";
import type { ThemeMode } from "../lib/theme.js";
import type { AccentId } from "../lib/accent.js";
import type { UserBubbleTint } from "../lib/userBubbleTint.js";
import { useAgentToolsSettings } from "../hooks/useAgentToolsSettings.js";
import { showErrorToast } from "../state/toast.js";
import type { ReasoningEffort } from "../../shared/providerModels.js";
import type { ModelPickerSelection } from "../lib/models.js";
import type { NewSessionMode } from "../lib/newSessionMode.js";
import type { PermissionMode, ProviderPermissionModes } from "../lib/permissionMode.js";
import type { ChatWidth } from "../lib/chatWidth.js";
import type { ReviewPanelSide } from "../lib/reviewPanelSide.js";
import type { ChatVerbosity, FollowUpDelivery } from "../lib/uiPreferences.js";
import { AdvancedSettings } from "./settings/AdvancedSettings.js";
import { AgentsSettings } from "./settings/AgentsSettings.js";
import { AppearanceSettings } from "./settings/AppearanceSettings.js";
import { SessionSyncSettings } from "./settings/SessionSyncSettings.js";
import { GeneralSettings } from "./settings/GeneralSettings.js";
import { IntegrationsSettings } from "./settings/IntegrationsSettings.js";
import { type SettingsGroupId, settingsGroupById } from "./settings/settingsMeta.js";
import { ProjectsSettings } from "./settings/ProjectsSettings.js";
import { useInteractionShown } from "../lib/interactionTimings.js";

export type SettingsNavigationTarget = {
  group: SettingsGroupId;
  sectionId?: string;
  projectId?: string;
  requestId: number;
};

export function SettingsPanel({
  activeGroup,
  onGroupChange,
  defaultModel,
  defaultEffort,
  onDefaultEffortChange,
  onDefaultModelChange,
  routing,
  onRoutingChange,
  chatVerbosity,
  onChatVerbosityChange,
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
  developerToolsEnabled,
  onDeveloperToolsEnabledChange,
  contextIndicatorEnabled,
  onContextIndicatorEnabledChange,
  prMilestoneCelebrationEnabled,
  onPrMilestoneCelebrationEnabledChange,
  chatWidth,
  onChatWidthChange,
  reviewPanelSide,
  onReviewPanelSideChange,
  fastModeEnabled,
  turnChangesExpanded,
  onTurnChangesExpandedChange,
  goalEnabled,
  onGoalEnabledChange,
  goalMaxTurns,
  onGoalMaxTurnsChange,
  revertEnabled,
  onRevertEnabledChange,
  onFastModeEnabledChange,
  fontFamily,
  onFontFamilyChange,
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
  themeMode,
  onThemeModeChange,
  browserThemeMode,
  onBrowserThemeModeChange,
  accentId,
  onAccentChange,
  userBubbleTint,
  onUserBubbleTintChange,
  detectedIdes,
  defaultIde,
  onDefaultIdeChange,
  defaultAgentSaveError,
  isSavingDefaultAgent,
  onRetryDefaultAgentSave,
  permissionModes,
  onPermissionModeChange,
  newSessionMode,
  onNewSessionModeChange,
  followUpDelivery,
  onFollowUpDeliveryChange,
  randomSessionIconEnabled,
  onRandomSessionIconEnabledChange,
  desktopNotificationsEnabled,
  onDesktopNotificationsEnabledChange,
  keepAwakeEnabled,
  onKeepAwakeEnabledChange,
  projects,
  onProjectUpdated,
  navigationTarget,
  onOpenUsage,
}: {
  activeGroup: SettingsGroupId;
  onGroupChange: (group: SettingsGroupId) => void;
  defaultModel: ModelPickerSelection;
  defaultEffort: ReasoningEffort;
  onDefaultEffortChange: (effort: ReasoningEffort) => void;
  onDefaultModelChange: (model: ModelPickerSelection) => void;
  /** Null until the first read answers. */
  routing: RoutingSettings | null;
  onRoutingChange: (routing: RoutingSettings) => void;
  chatVerbosity: ChatVerbosity;
  onChatVerbosityChange: (verbosity: ChatVerbosity) => void;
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
  developerToolsEnabled: boolean;
  onDeveloperToolsEnabledChange: (v: boolean) => void;
  contextIndicatorEnabled: boolean;
  onContextIndicatorEnabledChange: (v: boolean) => void;
  prMilestoneCelebrationEnabled: boolean;
  onPrMilestoneCelebrationEnabledChange: (v: boolean) => void;
  chatWidth: ChatWidth;
  onChatWidthChange: (width: ChatWidth) => void;
  reviewPanelSide: ReviewPanelSide;
  onReviewPanelSideChange: (side: ReviewPanelSide) => void;
  fastModeEnabled: boolean;
  turnChangesExpanded: boolean;
  onTurnChangesExpandedChange: (v: boolean) => void;
  goalEnabled: boolean;
  onGoalEnabledChange: (v: boolean) => void;
  goalMaxTurns: number;
  onGoalMaxTurnsChange: (v: number) => void;
  revertEnabled: boolean;
  onRevertEnabledChange: (v: boolean) => void;
  onFastModeEnabledChange: (v: boolean) => void;
  fontFamily: FontFamilyId;
  onFontFamilyChange: (id: FontFamilyId) => void;
  fontSize: FontSize;
  onFontSizeChange: (id: FontSize) => void;
  chatFontSize: FontSize;
  onChatFontSizeChange: (id: FontSize) => void;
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
  detectedIdes: DetectedIde[];
  defaultIde: IdeId | null;
  onDefaultIdeChange: (ide: IdeId | null) => void;
  defaultAgentSaveError?: string | null;
  isSavingDefaultAgent?: boolean;
  onRetryDefaultAgentSave?: () => void;
  permissionModes: ProviderPermissionModes;
  onPermissionModeChange: (provider: ProviderId, mode: PermissionMode) => void;
  newSessionMode: NewSessionMode;
  onNewSessionModeChange: (mode: NewSessionMode) => void;
  followUpDelivery: FollowUpDelivery;
  onFollowUpDeliveryChange: (delivery: FollowUpDelivery) => void;
  randomSessionIconEnabled: boolean;
  onRandomSessionIconEnabledChange: (v: boolean) => void;
  desktopNotificationsEnabled: boolean;
  onDesktopNotificationsEnabledChange: (v: boolean) => void;
  keepAwakeEnabled: boolean;
  onKeepAwakeEnabledChange: (v: boolean) => void;
  projects: ProjectSummary[];
  onProjectUpdated: (updated: ProjectSummary) => void;
  navigationTarget?: SettingsNavigationTarget | null;
  /** Leaves settings for the Usage page. */
  onOpenUsage: () => void;
}): JSX.Element {
  // Owned here rather than in App: the launcher reads it from the database, so
  // nothing outside Settings needs it in React state.
  const { browserTools, setBrowserTools } = useAgentToolsSettings();
  // First load reuses the cached reports; every explicit "Refresh" (retry)
  // forces a re-probe so a provider installed after boot is actually detected.
  // The refresh decides that, because a kept reply means the first load may
  // never read at all.
  const forceDiscovery = useRef(false);
  const providersQuery = useBridgeQuery<DiscoveredProvider[]>({
    key: ["providers.discover"],
    read: (api) => api.providers.discover(forceDiscovery.current),
    // Discovery is cached in Rust until a forced refresh, and every forced
    // refresh lands here under the same key.
    retain: true,
  });
  const providers = providersQuery.data;
  const refreshingProviders = providersQuery.isLoading;
  const { refetch: refetchProviders } = providersQuery;
  const refreshProviders = useCallback(() => {
    forceDiscovery.current = true;
    return refetchProviders();
  }, [refetchProviders]);
  const providerLoadError = providersQuery.isAvailable
    ? refreshingProviders
      ? null
      : providersQuery.error
    : "Open Argmax on your Mac to detect providers.";

  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null);
  const [diagnosticsStatus, setDiagnosticsStatus] = useState<string | null>(null);

  // Only Advanced renders the report, and collecting it means nine `COUNT(*)`
  // scans over the whole database. Loading it from every group charged that to
  // opening Settings at all.
  useBridgeQuery({
    key: ["system.diagnostics"],
    enabled: activeGroup === "advanced",
    read: (api) => api.system.diagnostics(),
    onData: setDiagnostics,
    onError: (error) =>
      setDiagnosticsStatus(error instanceof Error ? error.message : "Could not load diagnostics."),
  });

  const copyDiagnostics = useCallback(async (): Promise<void> => {
    if (!diagnostics) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2));
      setDiagnosticsStatus("Diagnostics copied to clipboard.");
    } catch {
      showErrorToast("Clipboard unavailable. Copy from the visible fields below.");
    }
  }, [diagnostics]);

  const revealDatabase = useCallback(async (): Promise<void> => {
    const system = systemActions();
    if (!system || !diagnostics) return;
    try {
      await system.openPath({ path: diagnostics.databasePath });
    } catch (error) {
      showErrorToast(error instanceof Error ? error.message : "Could not reveal database file.");
    }
  }, [diagnostics]);

  const openArchiveRecovery = useCallback(async (): Promise<void> => {
    const system = systemActions();
    if (!system || !diagnostics) return;
    try {
      await system.openPath({ path: diagnostics.archiveRecoveryPath });
    } catch (error) {
      showErrorToast(
        error instanceof Error ? error.message : "Could not open archived workspaces.",
      );
    }
  }, [diagnostics]);

  const vacuumDatabase = useCallback(async (): Promise<void> => {
    const system = systemActions();
    if (!system) return;
    setDiagnosticsStatus("Compacting…");
    try {
      await system.vacuumDatabase();
      setDiagnosticsStatus("Storage compacted.");
    } catch (error) {
      setDiagnosticsStatus(null);
      showErrorToast(error instanceof Error ? error.message : "Could not compact storage.");
    }
  }, []);

  const surfaceRef = useRef<HTMLDivElement | null>(null);

  // The panel is lazy-mounted behind Suspense, so App's "scroll settings to top"
  // reset fires while only the skeleton is present and no-ops. Pin the scroll
  // container to the top once the real content is in the DOM, otherwise the
  // Suspense reveal can leave it mid-scroll with the first group under the bar.
  useLayoutEffect(() => {
    const scroller = surfaceRef.current?.closest(".settings-scroll");
    if (scroller instanceof HTMLElement) scroller.scrollTop = 0;
  }, []);

  const handledNavigationRequestRef = useRef<number | null>(null);
  const activeGroupMeta = settingsGroupById(activeGroup);
  const scrollSettings = useCallback((sectionId?: string): void => {
    window.requestAnimationFrame(() => {
      const scroller = surfaceRef.current?.closest(".settings-scroll");
      if (!(scroller instanceof HTMLElement)) return;
      if (!sectionId) {
        scroller.scrollTop = 0;
        return;
      }

      const section = document.getElementById(sectionId);
      if (!(section instanceof HTMLElement) || !scroller.contains(section)) return;
      // Keep the page title with its first group. Later sections use the CSS
      // scroll margin to clear the drag strip and the fade above the rows.
      if (section === scroller.querySelector(".settings-group")) {
        scroller.scrollTop = 0;
      } else {
        // scrollIntoView can move the outer workspace when the last section
        // is shorter than the viewport. Let only the panel clamp the offset.
        const margin = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
        const top = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scroller.scrollTop += top - margin;
      }
      // The search result has unmounted. Tab should enter the chosen section.
      section.querySelector<HTMLElement>("h2, h3")?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!navigationTarget) return;
    if (handledNavigationRequestRef.current === navigationTarget.requestId) return;
    if (activeGroup !== navigationTarget.group) return;
    handledNavigationRequestRef.current = navigationTarget.requestId;
    scrollSettings(navigationTarget.sectionId);
  }, [activeGroup, navigationTarget, scrollSettings]);

  useInteractionShown("settings.open", true, activeGroup);
  useInteractionShown("settings.section", true, activeGroup);

  return (
    <div className="settings-page" ref={surfaceRef}>
      {/* Empty drag strip. Content dissolves through the workspace edge fade
          rather than clipping against an opaque mask. The page title belongs
          to the column, so it scrolls away like any other heading. */}
      <div className="settings-topbar" data-window-drag />

      <div className="settings-main">
        <h1 className="settings-page-title">{activeGroupMeta.label}</h1>
        {activeGroup === "general" ? (
          <GeneralSettings
            newSessionMode={newSessionMode}
            onNewSessionModeChange={onNewSessionModeChange}
            followUpDelivery={followUpDelivery}
            onFollowUpDeliveryChange={onFollowUpDeliveryChange}
            randomSessionIconEnabled={randomSessionIconEnabled}
            onRandomSessionIconEnabledChange={onRandomSessionIconEnabledChange}
            desktopNotificationsEnabled={desktopNotificationsEnabled}
            onDesktopNotificationsEnabledChange={onDesktopNotificationsEnabledChange}
            keepAwakeEnabled={keepAwakeEnabled}
            onKeepAwakeEnabledChange={onKeepAwakeEnabledChange}
            detectedIdes={detectedIdes}
            defaultIde={defaultIde}
            onDefaultIdeChange={onDefaultIdeChange}
            onOpenProjects={() => onGroupChange("projects")}
          />
        ) : null}

        {activeGroup === "appearance" ? (
          <AppearanceSettings
            fontFamily={fontFamily}
            onFontFamilyChange={onFontFamilyChange}
            fontSize={fontSize}
            onFontSizeChange={onFontSizeChange}
            chatFontSize={chatFontSize}
            onChatFontSizeChange={onChatFontSizeChange}
            fontHeaviness={fontHeaviness}
            onFontHeavinessChange={onFontHeavinessChange}
            inkStrength={inkStrength}
            onInkStrengthChange={onInkStrengthChange}
            backgroundIntensity={backgroundIntensity}
            onBackgroundIntensityChange={onBackgroundIntensityChange}
            sidebarIntensity={sidebarIntensity}
            onSidebarIntensityChange={onSidebarIntensityChange}
            contrast={contrast}
            onContrastChange={onContrastChange}
            themeMode={themeMode}
            onThemeModeChange={onThemeModeChange}
            browserThemeMode={browserThemeMode}
            onBrowserThemeModeChange={onBrowserThemeModeChange}
            accentId={accentId}
            onAccentChange={onAccentChange}
            userBubbleTint={userBubbleTint}
            onUserBubbleTintChange={onUserBubbleTintChange}
            sidebarClaudeArtifactsVisible={sidebarClaudeArtifactsVisible}
            onSidebarClaudeArtifactsVisibleChange={onSidebarClaudeArtifactsVisibleChange}
            sidebarArcsVisible={sidebarArcsVisible}
            onSidebarArcsVisibleChange={onSidebarArcsVisibleChange}
            sidebarArchivedVisible={sidebarArchivedVisible}
            onSidebarArchivedVisibleChange={onSidebarArchivedVisibleChange}
            sidebarPriorityVisible={sidebarPriorityVisible}
            sidebarTimestampsVisible={sidebarTimestampsVisible}
            onSidebarPriorityVisibleChange={onSidebarPriorityVisibleChange}
            onSidebarTimestampsVisibleChange={onSidebarTimestampsVisibleChange}
            windowTranslucent={windowTranslucent}
            onWindowTranslucentChange={onWindowTranslucentChange}
            windowTranslucency={windowTranslucency}
            onWindowTranslucencyChange={onWindowTranslucencyChange}
            workspaceCardVisible={workspaceCardVisible}
            onWorkspaceCardVisibleChange={onWorkspaceCardVisibleChange}
            contextIndicatorEnabled={contextIndicatorEnabled}
            onContextIndicatorEnabledChange={onContextIndicatorEnabledChange}
            prMilestoneCelebrationEnabled={prMilestoneCelebrationEnabled}
            onPrMilestoneCelebrationEnabledChange={onPrMilestoneCelebrationEnabledChange}
            chatWidth={chatWidth}
            onChatWidthChange={onChatWidthChange}
            reviewPanelSide={reviewPanelSide}
            onReviewPanelSideChange={onReviewPanelSideChange}
          />
        ) : null}

        {activeGroup === "agents" ? (
          <>
            <AgentsSettings
              defaultModel={defaultModel}
              defaultEffort={defaultEffort}
              onDefaultEffortChange={onDefaultEffortChange}
              onDefaultModelChange={onDefaultModelChange}
              routing={routing}
              onRoutingChange={onRoutingChange}
              chatVerbosity={chatVerbosity}
              onChatVerbosityChange={onChatVerbosityChange}
              fastModeEnabled={fastModeEnabled}
              turnChangesExpanded={turnChangesExpanded}
              onTurnChangesExpandedChange={onTurnChangesExpandedChange}
              browserTools={browserTools}
              onBrowserToolsChange={setBrowserTools}
              goalEnabled={goalEnabled}
              onGoalEnabledChange={onGoalEnabledChange}
              goalMaxTurns={goalMaxTurns}
              onGoalMaxTurnsChange={onGoalMaxTurnsChange}
              revertEnabled={revertEnabled}
              onRevertEnabledChange={onRevertEnabledChange}
              onFastModeEnabledChange={onFastModeEnabledChange}
              defaultAgentSaveError={defaultAgentSaveError}
              isSavingDefaultAgent={isSavingDefaultAgent}
              onRetryDefaultAgentSave={onRetryDefaultAgentSave}
              permissionModes={permissionModes}
              onPermissionModeChange={onPermissionModeChange}
              providers={providers}
              providerLoadError={providerLoadError}
              refreshingProviders={refreshingProviders}
              refreshProviders={() => {
                void refreshProviders();
              }}
              onOpenUsage={onOpenUsage}
            />
            <SessionSyncSettings />
          </>
        ) : null}

        {activeGroup === "projects" ? (
          <ProjectsSettings
            projects={projects}
            initialProjectId={navigationTarget?.projectId}
            navigationRequestId={navigationTarget?.requestId}
            onProjectUpdated={onProjectUpdated}
          />
        ) : null}

        {activeGroup === "integrations" ? <IntegrationsSettings /> : null}

        {activeGroup === "advanced" ? (
          <AdvancedSettings
            projects={projects}
            diagnostics={diagnostics}
            diagnosticsStatus={diagnosticsStatus}
            setDiagnosticsStatus={setDiagnosticsStatus}
            copyDiagnostics={copyDiagnostics}
            revealDatabase={revealDatabase}
            openArchiveRecovery={openArchiveRecovery}
            vacuumDatabase={vacuumDatabase}
            developerToolsEnabled={developerToolsEnabled}
            onDeveloperToolsEnabledChange={onDeveloperToolsEnabledChange}
          />
        ) : null}
      </div>
    </div>
  );
}
