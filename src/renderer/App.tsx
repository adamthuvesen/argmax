import { PanelLeft } from "lucide-react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type JSX,
} from "react";
import type {
  AgentMode,
  ComposerAttachment,
  ForkSessionOptions,
  IdeId,
  ProjectSummary,
  RoutingSettings,
  SessionSummary,
  WorkspaceContentSearchResult,
  WorkspaceSummary,
} from "../shared/types.js";
import { SCRATCH_PROJECT_ID } from "../shared/types.js";
import { errorMessage } from "../shared/error.js";
import { logger } from "../shared/logger.js";
import {
  clearDraft,
  launcherDraftKey,
  writeDraftAttachments,
  writeDraftText,
} from "./lib/composerDrafts.js";
import type { NewSessionSeed } from "./components/SessionComposer.js";
import {
  effortForModel,
  PROVIDER_TITLE_MODEL,
  type ReasoningEffort,
} from "../shared/providerModels.js";
import type { MessageHit as PaletteMessageHit } from "./components/CommandPalette.js";
import { parseFtsSnippet, type PaletteSurfaceContext } from "./lib/paletteSearch.js";
import { usePersistedSetting } from "./hooks/usePersistedSetting.js";
import { useMotionPresence } from "./hooks/useMotionPresence.js";
import { EmptyState } from "./components/EmptyState.js";
import { KeyboardCheatSheet } from "./components/KeyboardCheatSheet.js";
import { LaunchSurface, type LaunchedChat } from "./components/LaunchSurface.js";
import type { LaunchCheckout } from "./lib/launchCheckout.js";
import type { ProjectTarget } from "./lib/projectTarget.js";
import { createProjectCheckout } from "./data/bridgeActions.js";
import { PerfOverlay } from "./components/PerfOverlay.js";
import { DetailsPopup } from "./components/DetailsPopup.js";
import { MIN_RESIZABLE_CELL_WIDTH_PX, SessionMultiGrid } from "./components/SessionMultiGrid.js";
import { SkeletonPane } from "./components/SkeletonPane.js";
import { Sidebar } from "./components/Sidebar.js";
import {
  BROWSER_PAGE_OWNER_ID,
  activateBrowserTab,
  createBrowserTab,
  getBrowserTabs,
} from "./lib/browserPanel.js";
import { SettingsRail } from "./components/settings/SettingsRail.js";
import { MAX_COLS, findSessionCell, focusedCell, terminalWorkspaceId } from "./lib/gridState.js";
import { findSharedCheckoutWorkspace } from "./lib/projectCheckoutWorkspace.js";
import { isEarlySessionStop } from "./lib/earlyStop.js";
import { startWindowSnapshotInbox } from "./lib/windowSnapshotInbox.js";
import { getWorkspaceTerminalState, requestTerminalVisible } from "./lib/terminalTabs.js";
import { noteChatVisited } from "./lib/chatCycle.js";
import { useAppGridSelection } from "./hooks/useAppGridSelection.js";
import { useAppDestinations } from "./hooks/useAppDestinations.js";
import { useAppMenuCommands } from "./hooks/useAppMenuCommands.js";
import { useWorkspaceActions } from "./hooks/useWorkspaceActions.js";
import { NewProjectDialog } from "./components/NewProjectDialog.js";
import { useProjectActions } from "./hooks/useProjectActions.js";
import { useDashboardSession } from "./hooks/useDashboardSession.js";
import { SessionTimelineProvider } from "./hooks/useSessionTimeline.js";
import { useSessionCommands } from "./hooks/useSessionCommands.js";
import {
  CommandPalette,
  ScheduledTasksPanel,
  SettingsPanel,
  ActivityPanel,
  ArcPage,
  BrowserPage,
  UsagePanel,
  useLazyOverlayPrefetch,
} from "./hooks/useLazyOverlayPrefetch.js";
import { useLedgerPrefetch } from "./hooks/useLedgerPrefetch.js";
import { useGlobalKeybindings } from "./hooks/useGlobalKeybindings.js";
import {
  DEFAULT_WORKSPACE_MIN_WIDTH_PX,
  SIDEBAR_MIN_WIDTH_PX,
  useSidebarResize,
} from "./hooks/useSidebarResize.js";
import { NewArcDialog, type ArcPromoteSource } from "./components/arcs/NewArcDialog.js";
import {
  hideCommandPalette,
  hideKeyboardCheatSheet,
  hidePromoteArcDialog,
  hideArcPage,
  hideStandalonePage,
  showArcPage,
  showCommandPalette,
  showSchedulePage,
  showSettings,
  showActivityPage,
  showUsagePage,
  useOverlayEscape,
  useOverlays,
} from "./state/overlays.js";
import {
  hideFullLauncher,
  requestLauncherReset,
  setLauncherSideChatMode,
  showFullLauncher,
  useLauncherSurface,
} from "./state/launcherSurface.js";
import {
  clearPaneGrid,
  closePane,
  focusPane,
  openWorkspacePane,
  revertPaneToLauncher,
  restorePaneGrid,
  setLauncherPaneProject,
  showOnlyPane,
} from "./state/paneGrid.js";
import { setSidebarPeek, toggleSidebarCollapsed, useSidebarChrome } from "./state/sidebarChrome.js";
import {
  dismissToast,
  showErrorToast,
  showInfoToast,
  showToast,
  toastSnapshot,
  useToast,
} from "./state/toast.js";
import { subscribeWorkspacePointerDrag } from "./state/workspaceDrag.js";
import { isBrowserPreview } from "./lib/env.js";
import { hostsBrowserSurface } from "./lib/tauriBridge.js";
import {
  closeCurrentWindow,
  initialSessionIdFromLocation,
  isSecondaryWindow,
} from "./lib/windowRole.js";
import { chatSessionFor } from "./lib/workspaceChat.js";
import { animateThemeChange, type ThemeMode } from "./lib/theme.js";
import type { AccentId } from "./lib/accent.js";
import { titleFromPrompt } from "./lib/projects.js";
import type { WorkspaceMode } from "./lib/workspaceMode.js";
import {
  persistDefaultEffort,
  persistLaunchModel,
  readStoredDefaultEffort,
  readStoredLaunchModel,
} from "./lib/launchModelPreference.js";
import { persistLaunchProjectId, useLaunchProjectId } from "./lib/launchProjectPreference.js";
import {
  autoTierSelection,
  factoryLaunchModel,
  isAutoTier,
  modelPickerSelectionFromSession,
  modelSupportsFastMode,
  type ModelPickerSelection,
} from "./lib/models.js";
import { listFilesFor } from "./lib/listFiles.js";
import {
  PROVIDER_PERMISSION_MODES_KEY,
  readStoredProviderPermissionModes,
  type ProviderPermissionModes,
} from "./lib/permissionMode.js";
import {
  NEW_SESSION_MODE_KEY,
  readStoredNewSessionMode,
  type NewSessionMode,
} from "./lib/newSessionMode.js";
import { CHAT_WIDTH_KEY, readStoredChatWidth, type ChatWidth } from "./lib/chatWidth.js";
import {
  REVIEW_PANEL_SIDE_KEY,
  readStoredReviewPanelSide,
  type ReviewPanelSide,
} from "./lib/reviewPanelSide.js";
import {
  BROWSER_PAGE_OPEN_KEY,
  TURN_REVERT_ENABLED_KEY,
  COMPOSER_CONTEXT_INDICATOR_KEY,
  DESKTOP_NOTIFICATIONS_KEY,
  FAST_MODE_KEY,
  GOAL_ENABLED_KEY,
  GOAL_MAX_TURNS_DEFAULT,
  GOAL_MAX_TURNS_KEY,
  GOAL_MAX_TURNS_MAX,
  GOAL_MAX_TURNS_MIN,
  KEEP_AWAKE_KEY,
  PR_MILESTONE_CELEBRATION_KEY,
  TURN_CHANGES_EXPANDED_KEY,
  RANDOM_SESSION_ICON_KEY,
  SIDEBAR_ARCS_KEY,
  SIDEBAR_CLAUDE_ARTIFACTS_KEY,
  SIDEBAR_ARCHIVED_KEY,
  SIDEBAR_TIMESTAMPS_KEY,
  SIDEBAR_PRIORITY_KEY,
  WORKSPACE_CARD_KEY,
  DEVELOPER_TOOLS_KEY,
  ClaudeArtifactsContext,
  DeveloperToolsContext,
  PrMilestoneCelebrationContext,
  resolveChatVerbosity,
  useBooleanUiPreference,
  useBoundedNumberPreference,
  useChatVerbosityPreference,
  useFollowUpDeliveryPreference,
} from "./lib/uiPreferences.js";
import {
  applyWindowTranslucencyToDocument,
  WINDOW_TRANSLUCENT_KEY,
  WINDOW_TRANSLUCENCY_DEFAULT,
  WINDOW_TRANSLUCENCY_KEY,
  WINDOW_TRANSLUCENCY_MAX,
  WINDOW_TRANSLUCENCY_MIN,
} from "./lib/windowTranslucency.js";
import { randomSessionIcon } from "./lib/sessionIcons.js";
import { isMultitaskSession, multitasksByParentSession } from "./lib/multitask.js";
import { loadDashboardSnapshot } from "./lib/loadDashboardSnapshot.js";
import { buildPaletteCommands, buildSessionLabelById } from "./lib/buildPaletteCommands.js";
import {
  chatDirectoryFromSnapshot,
  publishChatDirectory,
  registerChatOpener,
} from "./state/chatDirectory.js";
import { useLauncherAppearance } from "./hooks/useLauncherAppearance.js";
import { useStandaloneBrowserLinks } from "./hooks/useStandaloneBrowserLinks.js";
import {
  useAppNavigationHistory,
  type AppNavigationDestination,
} from "./hooks/useAppNavigationHistory.js";
import { markFirstContent, markFirstPaint } from "./lib/paintTimings.js";
import { mergeDashboardDelta, mergeProjectSummary } from "./lib/snapshot.js";
import { isTauriRuntime } from "./lib/tauriBridge.js";

const APP_MIN_HEIGHT_PX = 640;
const STATIC_APP_MIN_WIDTH_PX = 600;

const DEFAULT_AGENT_SAVE_ERROR =
  "Default settings could not be saved. Scheduled and automatic chats still use the previous settings. Retry in Settings → Agents.";

export function App(): JSX.Element {
  const [defaultEffort, setDefaultEffort] = useState<ReasoningEffort>(() =>
    readStoredDefaultEffort(),
  );
  const [storedLaunchModel, setLaunchModel] = useState<ModelPickerSelection>(
    () => readStoredLaunchModel() ?? factoryLaunchModel(readStoredDefaultEffort()),
  );
  // Auto routing is on exactly when a Jev key is saved. Null until the first
  // read answers, so a stored Auto pick isn't swapped out while it loads.
  const [routing, setRouting] = useState<RoutingSettings | null>(null);
  useEffect(() => {
    const api = window.argmax?.settings;
    if (!api?.routing) return;
    let cancelled = false;
    void api
      .routing()
      .then((settings) => {
        if (!cancelled) setRouting(settings);
      })
      .catch(() => {
        if (!cancelled) setRouting({ enabled: false, projectCheck: "off" });
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const autoRoutingEnabled = routing?.enabled === true;
  // A stored Auto pick without a saved key would fail every launch, so the
  // launcher falls back to the normal default until a key is back.
  const launchModel = useMemo(
    () =>
      storedLaunchModel.autoTier && routing?.enabled === false
        ? factoryLaunchModel(defaultEffort)
        : storedLaunchModel,
    [defaultEffort, routing, storedLaunchModel],
  );
  const {
    standalonePage,
    settingsGroup,
    settingsNavigation,
    selectedArcId,
    promoteArcSessionId,
    paletteOpen,
    paletteScope,
    cheatSheetOpen,
  } = useOverlays();
  useOverlayEscape();
  const isSettingsOpen = standalonePage === "settings";
  const isScheduledTasksOpen = standalonePage === "schedule";
  const isUsageOpen = standalonePage === "usage";
  const isActivityOpen = standalonePage === "activity";
  const isArcPageOpen = selectedArcId !== null;
  // Usage and Activity are the two views of Hacking; both stay mounted so
  // the switch between them is instant.
  const isLedgerOpen = isUsageOpen || isActivityOpen;
  const standalonePageOpen = standalonePage !== null;
  // Only Settings replaces the app sidebar with its own rail. Schedule and
  // Hacking are pages in the workspace, so the chats stay a click away.
  const settingsRailOpen = isSettingsOpen;
  const toast = useToast();
  const paletteMotion = useMotionPresence(paletteOpen);
  const toastMotion = useMotionPresence(toast !== null);
  const retainedToastRef = useRef(toast);
  if (toast !== null) retainedToastRef.current = toast;
  const paintedToast = toast ?? retainedToastRef.current;
  const [bridgeMissing] = useState<boolean>(() => typeof window !== "undefined" && !window.argmax);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const workspaceDropOverlayRef = useRef<HTMLDivElement | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [chatVerbosity, setChatVerbosity] = useChatVerbosityPreference();
  const [followUpDelivery, setFollowUpDelivery] = useFollowUpDeliveryPreference();
  const { toolCallsDisplay, toolCallGroupsExpanded, thinkingDisplay } = useMemo(
    () => resolveChatVerbosity(chatVerbosity),
    [chatVerbosity],
  );
  const [sidebarClaudeArtifactsVisible, setSidebarClaudeArtifactsVisible] = useBooleanUiPreference(
    SIDEBAR_CLAUDE_ARTIFACTS_KEY,
    false,
  );
  const [sidebarArcsVisible, setSidebarArcsVisible] = useBooleanUiPreference(
    SIDEBAR_ARCS_KEY,
    false,
  );
  const [sidebarArchivedVisible, setSidebarArchivedVisible] = useBooleanUiPreference(
    SIDEBAR_ARCHIVED_KEY,
    true,
  );
  const [sidebarTimestampsVisible, setSidebarTimestampsVisible] = useBooleanUiPreference(
    SIDEBAR_TIMESTAMPS_KEY,
    false,
  );
  const [sidebarPriorityVisible, setSidebarPriorityVisible] = useBooleanUiPreference(
    SIDEBAR_PRIORITY_KEY,
    true,
  );
  const [windowTranslucent, setWindowTranslucent] = useBooleanUiPreference(
    WINDOW_TRANSLUCENT_KEY,
    false,
  );
  const [windowTranslucency, setWindowTranslucency] = useBoundedNumberPreference(
    WINDOW_TRANSLUCENCY_KEY,
    {
      min: WINDOW_TRANSLUCENCY_MIN,
      max: WINDOW_TRANSLUCENCY_MAX,
      fallback: WINDOW_TRANSLUCENCY_DEFAULT,
    },
  );
  useEffect(() => {
    applyWindowTranslucencyToDocument(windowTranslucent, windowTranslucency);
  }, [windowTranslucent, windowTranslucency]);
  const { collapsed: sidebarCollapsed, peeking: sidebarPeek } = useSidebarChrome();
  const [browserPageOpenPreference, setIsBrowserPageOpen] = useBooleanUiPreference(
    BROWSER_PAGE_OPEN_KEY,
    false,
  );
  // The preference is shared across windows through localStorage, but the
  // Browser page can only live where the native tabs do (docs/browser.md):
  // a torn-off window that read "open" at boot must not mount it.
  const isBrowserPageOpen = browserPageOpenPreference && hostsBrowserSurface();
  useEffect(() => {
    if (selectedArcId !== null) setIsBrowserPageOpen(false);
  }, [selectedArcId, setIsBrowserPageOpen]);
  const closeWorkspacePages = useCallback((): void => {
    setIsBrowserPageOpen(false);
    hideArcPage();
  }, [setIsBrowserPageOpen]);
  const [workspaceCardVisible, setWorkspaceCardVisible] = useBooleanUiPreference(
    WORKSPACE_CARD_KEY,
    true,
  );
  // A dev build starts with the diagnostic surfaces on; a packaged build does
  // not, until the user turns them on in Settings → Advanced.
  const [developerToolsEnabled, setDeveloperToolsEnabled] = useBooleanUiPreference(
    DEVELOPER_TOOLS_KEY,
    import.meta.env.DEV,
  );
  const [fastModeEnabled, setFastModeEnabled] = useBooleanUiPreference(FAST_MODE_KEY, false);
  const [turnChangesExpanded, setTurnChangesExpanded] = useBooleanUiPreference(
    TURN_CHANGES_EXPANDED_KEY,
    false,
  );
  const [goalEnabled, setGoalEnabled] = useBooleanUiPreference(GOAL_ENABLED_KEY, true);
  const [revertEnabled, setRevertEnabled] = useBooleanUiPreference(TURN_REVERT_ENABLED_KEY, true);
  const [goalMaxTurns, setGoalMaxTurns] = useBoundedNumberPreference(GOAL_MAX_TURNS_KEY, {
    min: GOAL_MAX_TURNS_MIN,
    max: GOAL_MAX_TURNS_MAX,
    fallback: GOAL_MAX_TURNS_DEFAULT,
  });
  const [contextIndicatorEnabled, setContextIndicatorEnabled] = useBooleanUiPreference(
    COMPOSER_CONTEXT_INDICATOR_KEY,
    false,
  );
  const [prMilestoneCelebrationEnabled, setPrMilestoneCelebrationEnabled] = useBooleanUiPreference(
    PR_MILESTONE_CELEBRATION_KEY,
    false,
  );
  const [randomSessionIconEnabled, setRandomSessionIconEnabled] = useBooleanUiPreference(
    RANDOM_SESSION_ICON_KEY,
    false,
  );
  const [desktopNotificationsEnabled, setDesktopNotificationsEnabled] = useBooleanUiPreference(
    DESKTOP_NOTIFICATIONS_KEY,
    true,
  );
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useBooleanUiPreference(KEEP_AWAKE_KEY, false);

  useEffect(() => {
    if (window.argmax?.system?.setNotificationsEnabled) {
      void window.argmax.system.setNotificationsEnabled(desktopNotificationsEnabled);
    }
  }, [desktopNotificationsEnabled]);
  // Mirror the keep-awake preference to the backend, which holds the actual
  // sleep assertion while sessions are active. The remote bridge doesn't
  // carry this channel, and a failed mirror only means sleep falls back to
  // macOS defaults.
  useEffect(() => {
    if (!window.argmax?.system?.setKeepAwake) return;
    void window.argmax.system.setKeepAwake(keepAwakeEnabled);
  }, [keepAwakeEnabled]);
  const handleLaunchModelChange = useCallback((model: ModelPickerSelection): void => {
    setLaunchModel(model);
    persistLaunchModel(model);
    setDefaultEffort(readStoredDefaultEffort());
  }, []);
  // Changing the app-wide default effort re-resolves the launcher model: the
  // level rides along when the model offers it, and falls back when it doesn't.
  const handleDefaultEffortChange = useCallback((effort: ReasoningEffort): void => {
    persistDefaultEffort(effort);
    setDefaultEffort(effort);
    setLaunchModel((current) => {
      if (current.autoTier) return current;
      const resolved = effortForModel(current.provider, current.modelId, effort);
      if (!current.reasoningEffort || !resolved || resolved === current.reasoningEffort)
        return current;
      return { ...current, reasoningEffort: resolved };
    });
  }, []);
  const {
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
  } = useLauncherAppearance();
  // Theme and accent swaps crossfade for one frame; the Settings panel and the
  // command palette both go through these so neither path forgets the fade.
  const handleThemeModeChange = useCallback(
    (mode: ThemeMode): void => {
      animateThemeChange();
      setThemeMode(mode);
    },
    [setThemeMode],
  );
  const handleAccentChange = useCallback(
    (id: AccentId): void => {
      animateThemeChange();
      setAccentId(id);
    },
    [setAccentId],
  );
  const [permissionModes, setPermissionModes] = useState<ProviderPermissionModes>(
    readStoredProviderPermissionModes,
  );
  const [defaultAgentSaveError, setDefaultAgentSaveError] = useState<string | null>(null);
  const [isSavingDefaultAgent, setIsSavingDefaultAgent] = useState(false);
  const [defaultAgentSaveAttempt, setDefaultAgentSaveAttempt] = useState(0);
  const defaultAgentSaveQueue = useRef<Promise<void>>(Promise.resolve());
  // Autonomous chats (check-failure follow-ups, routines) launch unrouted, so a
  // Router pick in the launcher must not become their model. They keep the last
  // pinned launcher model; when this run hasn't seen one, the file on disk
  // already holds it, and only a permission change is worth a write.
  const lastPinnedLaunchModel = useRef<ModelPickerSelection | null>(null);
  const initialPermissionModes = useRef(permissionModes);
  // Serialize saves so a slow earlier write cannot replace the latest choice.
  useEffect(() => {
    if (!window.argmax?.system?.setDefaultAgent) return;
    if (!launchModel.autoTier) lastPinnedLaunchModel.current = launchModel;
    const pinnedModel = lastPinnedLaunchModel.current;
    const permissionsChanged = permissionModes !== initialPermissionModes.current;
    // A Router pick must not become the model routines launch on. With no
    // pinned model seen this run, a permission change updates only the modes
    // and leaves the model already written to disk.
    if (!pinnedModel && !permissionsChanged) return;
    const api = window.argmax.system;
    let cancelled = false;
    setIsSavingDefaultAgent(true);
    setDefaultAgentSaveError(null);
    defaultAgentSaveQueue.current = defaultAgentSaveQueue.current.then(async () => {
      if (cancelled) return;
      try {
        await api.setDefaultAgent({
          ...(pinnedModel
            ? {
                provider: pinnedModel.provider,
                modelLabel: pinnedModel.label,
                modelId: pinnedModel.modelId,
                reasoningEffort: pinnedModel.reasoningEffort ?? null,
              }
            : {}),
          permissionModes,
        });
        if (!cancelled && toastSnapshot()?.message === DEFAULT_AGENT_SAVE_ERROR) dismissToast();
      } catch {
        if (!cancelled) {
          setDefaultAgentSaveError(DEFAULT_AGENT_SAVE_ERROR);
          showErrorToast(DEFAULT_AGENT_SAVE_ERROR);
        }
      } finally {
        if (!cancelled) setIsSavingDefaultAgent(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [launchModel, permissionModes, defaultAgentSaveAttempt]);
  const [newSessionMode, setNewSessionMode] = useState<NewSessionMode>(() =>
    readStoredNewSessionMode(),
  );
  const [chatWidth, setChatWidth] = useState<ChatWidth>(() => readStoredChatWidth());
  const [reviewPanelSide, setReviewPanelSide] = useState<ReviewPanelSide>(() =>
    readStoredReviewPanelSide(),
  );
  const {
    fullLauncherOpen: isFullLauncherOpen,
    sideChatMode: launcherSideChatMode,
    resetSignal: launcherResetSignal,
  } = useLauncherSurface();
  const [isWorkspaceDropPreviewVisible, setIsWorkspaceDropPreviewVisible] = useState(false);
  const [rightPanelToggleSignal, setRightPanelToggleSignal] = useState(0);
  const [debugLogToggleSignal, setDebugLogToggleSignal] = useState(0);
  const [sessionGridRequiredWorkspaceMinWidth, setSessionGridRequiredWorkspaceMinWidth] =
    useState(0);
  // The active surface (focused SessionPane, or the LaunchSurface when no
  // session is open) registers its file source + pick handler here so the
  // command palette can surface Files for that surface's scope.
  // ⌘K and ⌘P open the same palette; only the pre-selected filter differs.
  const [paletteFileContext, setPaletteFileContext] = useState<PaletteSurfaceContext | null>(null);

  useLayoutEffect(() => {
    const node = workspaceRef.current;
    if (!node) return undefined;
    const updateWidth = (): void => {
      setWorkspaceWidth(node.getBoundingClientRect().width);
    };
    updateWidth();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateWidth);
      return () => window.removeEventListener("resize", updateWidth);
    }
    const observer = new ResizeObserver(updateWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const maxGridColumnsPerRow = useMemo(() => {
    if (workspaceWidth <= 0) return MAX_COLS;
    return Math.max(
      1,
      Math.min(MAX_COLS, Math.floor(workspaceWidth / MIN_RESIZABLE_CELL_WIDTH_PX)),
    );
  }, [workspaceWidth]);

  // Paint timing — first useLayoutEffect of <App /> marks "first-paint";
  // the loadState effect below marks "first-content" once the launcher /
  // session / settings surface is about to render for the first time.
  useLayoutEffect(() => {
    markFirstPaint();
  }, []);

  useLazyOverlayPrefetch();

  const {
    snapshot,
    timelines,
    sessionMoves,
    setSnapshot,
    loadState,
    loadError,
    selectedWorkspaceId,
    setSelectedSessionId,
    setSelectedWorkspaceId,
    setSelectedProjectId,
    selectedSession,
    selectedWorkspace,
    selectedProject,
    refresh: refreshDashboardStatus,
    loadDashboard,
    loadSessionEvents,
    loadAgentEvents,
    openProjectLauncher,
    resolveApproval,
    registerLaunchedSession,
    pendingSelectionRef,
  } = useDashboardSession(loadDashboardSnapshot, {
    onErrorToast: showErrorToast,
    followWorkspaceProject: !isFullLauncherOpen,
  });

  useLedgerPrefetch(loadState === "ready");

  const {
    grid,
    sessionsById,
    workspacesById,
    projectsById,
    draggingWorkspaceId,
    openWorkspaceChat,
    closeFocusedPane,
    handleDropWorkspace,
    openLauncherPaneInGrid,
  } = useAppGridSelection({
    snapshot,
    selectedProject,
    selectedWorkspace,
    pendingSelectionRef,
    maxColumnsPerRow: maxGridColumnsPerRow,
    setSelectedSessionId,
    setSelectedWorkspaceId,
    setSelectedProjectId,
    showErrorToast,
    mirrorFocusedSelection: !isFullLauncherOpen,
  });
  // A torn-off window is the same shell, minus the gestures that only make
  // sense from the main one: tearing off again, and the browser page, whose
  // native tabs are children of the main window (docs/browser.md).
  const secondaryWindow = isSecondaryWindow();
  // ⌘W: close the focused pane. In a torn-off window, closing the last pane
  // closes the window — an empty torn-off launcher is not something anyone
  // asked for.
  const closeFocusedSurface = useCallback((): boolean => {
    const paneCount = grid.rows.reduce((count, row) => count + row.length, 0);
    if (secondaryWindow && paneCount <= 1) {
      closeCurrentWindow();
      return true;
    }
    return closeFocusedPane();
  }, [closeFocusedPane, grid.rows, secondaryWindow]);
  const followedSessionMoves = useRef(new Set<string>());
  useEffect(() => {
    if (!selectedSession) return;
    const destination = sessionMoves.get(selectedSession.id);
    if (!destination) return;
    const moveKey = `${destination.sourceSessionId}:${destination.destinationSessionId}`;
    if (followedSessionMoves.current.has(moveKey)) return;
    // The event can arrive before its destination rows. Keep it eligible until
    // the metadata update lands so the source chat still redirects.
    if (!sessionsById.has(destination.destinationSessionId)) return;
    if (!workspacesById.has(destination.destinationWorkspaceId)) return;
    followedSessionMoves.current.add(moveKey);
    openWorkspaceChat(destination.destinationWorkspaceId, {
      ctrlOrMeta: false,
      alt: false,
    });
  }, [openWorkspaceChat, selectedSession, sessionMoves, sessionsById, workspacesById]);
  const requiredGridColumns = useMemo(
    () => grid.rows.reduce((max, row) => Math.max(max, row.length), 0),
    [grid.rows],
  );
  const requiredWorkspaceMinWidth = useMemo(() => {
    const gridColumnWidth =
      requiredGridColumns > 0
        ? requiredGridColumns * MIN_RESIZABLE_CELL_WIDTH_PX
        : DEFAULT_WORKSPACE_MIN_WIDTH_PX;
    return Math.max(
      DEFAULT_WORKSPACE_MIN_WIDTH_PX,
      gridColumnWidth,
      sessionGridRequiredWorkspaceMinWidth,
    );
  }, [requiredGridColumns, sessionGridRequiredWorkspaceMinWidth]);
  const {
    sidebarWidth,
    responsiveCollapsed: sidebarResponsiveCollapsed,
    isResizing,
    onResizeMouseDown,
  } = useSidebarResize(requiredWorkspaceMinWidth);
  const effectiveSidebarCollapsed =
    !settingsRailOpen && (sidebarCollapsed || sidebarResponsiveCollapsed);
  const requiredWindowMinWidth = useMemo(() => {
    // The native floor must leave room for the folded layout. If it includes
    // the current sidebar width, the window stops before the sidebar can
    // shrink or fold and the composer absorbs the squeeze instead.
    return Math.max(STATIC_APP_MIN_WIDTH_PX, requiredWorkspaceMinWidth, SIDEBAR_MIN_WIDTH_PX);
  }, [requiredWorkspaceMinWidth]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    if (isBrowserPreview()) return undefined;
    if (!isTauriRuntime()) return undefined;

    let cancelled = false;
    void (async () => {
      const appWindow = getCurrentWindow();
      const minimumSize = new LogicalSize(requiredWindowMinWidth, APP_MIN_HEIGHT_PX);
      await appWindow.setMinSize(minimumSize);
      const scaleFactor = await appWindow.scaleFactor();
      const logicalSize = (await appWindow.innerSize()).toLogical(scaleFactor);
      if (cancelled || logicalSize.width >= requiredWindowMinWidth) return;
      await appWindow.setSize(
        new LogicalSize(requiredWindowMinWidth, Math.max(logicalSize.height, APP_MIN_HEIGHT_PX)),
      );
    })().catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [requiredWindowMinWidth]);
  const showWorkspaceDropTarget =
    draggingWorkspaceId !== null &&
    !standalonePageOpen &&
    (grid.rows.length === 0 || isFullLauncherOpen);

  useEffect(() => {
    if (!showWorkspaceDropTarget) setIsWorkspaceDropPreviewVisible(false);
  }, [showWorkspaceDropTarget]);

  const scrollSettingsToTop = useCallback((): void => {
    const scroller = workspaceRef.current?.querySelector(".settings-scroll");
    if (scroller instanceof HTMLElement) {
      scroller.scrollTop = 0;
    }
  }, []);

  useLayoutEffect(() => {
    if (!standalonePageOpen) return;
    scrollSettingsToTop();
  }, [standalonePageOpen, scrollSettingsToTop]);

  // Navigating to another settings group starts that group at the top; a
  // request that names a section leaves the scroll to the panel, which brings
  // that section into view itself.
  useLayoutEffect(() => {
    if (!settingsNavigation || settingsNavigation.sectionId) return;
    scrollSettingsToTop();
  }, [settingsNavigation, scrollSettingsToTop]);

  useEffect(() => {
    // First non-loading render is the renderer's "first content" mark.
    // markFirstContent() is idempotent — flipping back to "loading" later
    // (a refresh, an error) won't reset the measure.
    if (loadState !== "loading") markFirstContent();
  }, [loadState]);

  // A torn-off window boots on the chat it was opened for (`?session=<id>`,
  // see lib/windowRole.ts). Seeded once, from the first ready snapshot; if
  // the chat is gone by then the window shows the launcher like an empty
  // grid would.
  const seededWindowSessionRef = useRef<"pending" | "seeded" | "none">("pending");
  useEffect(() => {
    if (seededWindowSessionRef.current !== "pending" || loadState !== "ready") return;
    const sessionId = initialSessionIdFromLocation();
    const session = sessionId
      ? snapshot.sessions.find((candidate) => candidate.id === sessionId)
      : null;
    if (!session) {
      seededWindowSessionRef.current = "none";
      return;
    }
    seededWindowSessionRef.current = "seeded";
    showOnlyPane({ sessionId: session.id, workspaceId: session.workspaceId });
  }, [loadState, snapshot.sessions]);
  // Tell the runtime which chat this torn-off window shows now: the sidebar,
  // ⌘1..9 and the palette all switch it, and "Open in new window" elsewhere
  // dedupes against that registry.
  const windowSessionId = secondaryWindow ? (selectedSession?.id ?? null) : null;
  useEffect(() => {
    if (!secondaryWindow) return;
    void window.argmax?.windows.setSession({ sessionId: windowSessionId }).catch(() => undefined);
  }, [secondaryWindow, windowSessionId]);
  // The chat a torn-off window was opened for can be archived from another
  // window or by an agent. The grid prunes the pane, which would leave a
  // second full launcher behind; close the window instead.
  const windowSessionGone =
    secondaryWindow &&
    seededWindowSessionRef.current === "seeded" &&
    grid.rows.length === 0 &&
    !snapshot.sessions.some((session) => session.id === initialSessionIdFromLocation());
  useEffect(() => {
    if (windowSessionGone) closeCurrentWindow();
  }, [windowSessionGone]);

  useEffect(() => {
    if (!toast) return;
    const dismissAfterMs = toast.durationMs ?? (toast.kind === "error" ? 10_000 : 4_000);
    const t = setTimeout(() => dismissToast(), dismissAfterMs);
    return () => clearTimeout(t);
  }, [toast]);

  const openLauncherSurface = useCallback(
    (sideChat: boolean): void => {
      setLauncherSideChatMode(sideChat);
      if (newSessionMode === "full" && grid.rows.length > 0) {
        showFullLauncher();
        return;
      }
      openLauncherPaneInGrid();
    },
    [grid.rows.length, newSessionMode, openLauncherPaneInGrid],
  );
  const openNewSessionPane = useCallback(
    (): void => openLauncherSurface(false),
    [openLauncherSurface],
  );
  const toggleRightPanel = useCallback(
    (): void => setRightPanelToggleSignal((signal) => signal + 1),
    [],
  );
  const toggleDebugLog = useCallback(
    (): void => setDebugLogToggleSignal((signal) => signal + 1),
    [],
  );
  const handleMenuCommand = useAppMenuCommands({
    isSettingsOpen,
    closeWorkspacePages,
    openNewSessionPane,
    openWorkspaceChat,
    closeFocusedSurface,
    toggleRightPanel,
    toggleDebugLog,
  });

  // ⌘A / ⌘P / ⌘F / ⌘⇧F are all the ⌘K overlay; only the pre-selected filter differs.
  const openActionPalette = useCallback((): void => showCommandPalette("actions"), []);
  const openFilePalette = useCallback((): void => showCommandPalette("files"), []);
  const openMessagePalette = useCallback((): void => showCommandPalette("messages"), []);
  const openContentPalette = useCallback((): void => showCommandPalette("contents"), []);
  const openWorkspaceFromKeybinding = useCallback(
    (workspaceId: string): void => {
      // Cmd+1..9 always replaces the focused pane (no split modifier).
      hideFullLauncher();
      closeWorkspacePages();
      openWorkspaceChat(workspaceId, { ctrlOrMeta: false, alt: false });
    },
    [closeWorkspacePages, openWorkspaceChat],
  );
  // Fork the session at a finished turn into a new chat (copied history up to
  // that turn, no provider conversation until its first message) and jump into
  // it. Without a turn it forks the whole chat as it is now.
  const forkSession = useCallback(
    async (sessionId: string, options?: ForkSessionOptions): Promise<void> => {
      if (!window.argmax) return;
      try {
        const forked = await window.argmax.session.fork({ sessionId, ...options });
        // Same path as a launch: the fork's rows come with the response and are
        // not in the dashboard snapshot yet, so seed them and open the pane
        // directly. `openWorkspaceChat` looks the workspace up in a map that
        // predates the fork and would return without opening anything.
        registerLaunchedSession(forked.workspace, forked.session);
        openWorkspacePane(
          { sessionId: forked.session.id, workspaceId: forked.workspace.id },
          { ctrlOrMeta: false, alt: false },
          { maxColumns: maxGridColumnsPerRow },
        );
      } catch (error) {
        showErrorToast(error instanceof Error ? error.message : "Couldn't fork the chat.");
      }
    },
    [maxGridColumnsPerRow, registerLaunchedSession],
  );

  usePersistedSetting(PROVIDER_PERMISSION_MODES_KEY, JSON.stringify(permissionModes));
  usePersistedSetting(NEW_SESSION_MODE_KEY, newSessionMode);
  usePersistedSetting(CHAT_WIDTH_KEY, String(chatWidth));
  usePersistedSetting(REVIEW_PANEL_SIDE_KEY, reviewPanelSide);

  // Esc closes the standalone full launcher (only meaningful when the grid
  // has active panes — when the grid is empty, the LaunchSurface is the only
  // surface and dismissing it would strand the user). An open picker consumes
  // Esc first; otherwise the launcher closes even when its prompt has focus.
  useEffect(() => {
    if (!isFullLauncherOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      hideFullLauncher();
      event.preventDefault();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isFullLauncherOpen]);

  const { addProject, removeProject, newProjectOpen, closeNewProject, createProject } =
    useProjectActions({
      projects: snapshot.projects,
      selectedProjectId: selectedProject?.id ?? null,
      setSelectedProjectId,
      setSelectedWorkspaceId,
      setSelectedSessionId,
      setSnapshot,
    });

  // Random session icons for sessions this renderer did not launch: agent-
  // driven session control and the mobile companion create workspaces
  // backend-side, skipping the launch paths that call `setIcon`. When a
  // workspace first appears in a delta without an icon, decorate it here. The
  // renderer's own launches may race this effect and also assign one — both
  // writes pick a random icon, so last-write-wins is indistinguishable. The
  // first snapshot only seeds the known set: pre-existing sessions keep
  // whatever they have.
  const knownWorkspaceIdsForIcons = useRef<Set<string> | null>(null);
  useEffect(() => {
    // Seed only from a successfully loaded snapshot: the pre-load empty
    // snapshot and the error state's stale one would seed an empty set and
    // then decorate every historical row once the real snapshot lands.
    if (loadState !== "ready") return;
    const known = knownWorkspaceIdsForIcons.current;
    if (known === null) {
      knownWorkspaceIdsForIcons.current = new Set(
        snapshot.workspaces.map((workspace) => workspace.id),
      );
      return;
    }
    for (const workspace of snapshot.workspaces) {
      if (known.has(workspace.id)) continue;
      known.add(workspace.id);
      if (!randomSessionIconEnabled || workspace.icon != null || workspace.kind === "popup")
        continue;
      void window.argmax?.workspaces
        .setIcon({ workspaceId: workspace.id, ...randomSessionIcon() })
        .catch(() => undefined);
    }
  }, [loadState, snapshot.workspaces, randomSessionIconEnabled]);

  const {
    archive: handleArchiveWorkspace,
    openInIde: handleOpenInIde,
    togglePinned: onToggleWorkspacePinnedRow,
    rename: onRenameWorkspaceRow,
    removeFromPriority: onRemoveFromPriorityRow,
    addToPriority: onAddToPriorityRow,
    snooze: onSnoozeRow,
    unsnooze: onUnsnoozeRow,
    clearPriority: onClearPrioritySection,
    setIcon: onSetWorkspaceIconRow,
    syncNow: onSyncNowWorkspaceRow,
  } = useWorkspaceActions({
    refreshDashboardStatus,
    workspacesById,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    setSelectedSessionId,
    setSnapshot,
    detectedIdes,
    setDefaultIde,
  });
  const onAddProjectRow = useCallback((): void => {
    void addProject();
  }, [addProject]);
  const onRemoveProjectRow = useCallback(
    (id: string): void => {
      void removeProject(id);
    },
    [removeProject],
  );
  const onArchiveWorkspaceRow = useCallback(
    (id: string): void => {
      void handleArchiveWorkspace(id);
    },
    [handleArchiveWorkspace],
  );
  const onOpenInIdeRow = useCallback(
    (
      workspaceId: string,
      ide: Parameters<typeof handleOpenInIde>[1],
      options: Parameters<typeof handleOpenInIde>[2],
    ): void => {
      void handleOpenInIde(workspaceId, ide, options);
    },
    [handleOpenInIde],
  );
  // Sidebar "Open in new window": the chat tears off into a second desktop
  // window. The row names a workspace; the window is keyed by its chat.
  const onOpenInWindowRow = useCallback(
    (workspaceId: string): void => {
      const session = chatSessionFor(snapshot.sessions, workspaceId);
      if (!session) {
        showErrorToast("This chat isn't loaded — try refreshing the dashboard.");
        return;
      }
      void window.argmax?.windows.openSession({ sessionId: session.id }).catch((error: unknown) => {
        showErrorToast(error instanceof Error ? error.message : "Couldn't open a new window.");
      });
    },
    [snapshot.sessions],
  );
  const onForkWorkspaceRow = useCallback(
    (workspaceId: string): void => {
      const session = chatSessionFor(snapshot.sessions, workspaceId);
      if (!session) {
        showErrorToast("This chat isn't loaded — try refreshing the dashboard.");
        return;
      }
      void forkSession(session.id);
    },
    [forkSession, snapshot.sessions],
  );

  // Session-pane "Open in <IDE>" menu action: same handler, no default pinning.
  const onOpenWorkspaceInIdePane = useCallback(
    (workspaceId: string, ide: IdeId): void => {
      void handleOpenInIde(workspaceId, ide);
    },
    [handleOpenInIde],
  );
  // Every explicit "open this repository" gesture exits side-chat mode, or
  // the launcher would ignore the repo the user just picked.
  const {
    openRepoProjectLauncher,
    openProject: onOpenProjectRow,
    openWorkspace: onOpenWorkspaceChatRow,
    openArc: onOpenArcRow,
    openBrowser: onOpenBrowserRow,
    openSession: openSessionById,
  } = useAppDestinations({
    sessions: snapshot.sessions,
    closeWorkspacePages,
    openProjectLauncher,
    openWorkspaceChat,
    setBrowserPageOpen: setIsBrowserPageOpen,
  });
  const onOpenClaudeArtifacts = useCallback((): void => {
    const url = "https://claude.ai/artifacts";
    const existing = getBrowserTabs(BROWSER_PAGE_OWNER_ID).find((tab) => tab.url === url);
    if (existing) activateBrowserTab(existing.id);
    else createBrowserTab(BROWSER_PAGE_OWNER_ID, url);
    onOpenBrowserRow();
  }, [onOpenBrowserRow]);
  useStandaloneBrowserLinks({
    active: standalonePageOpen,
    onOpenInAppBrowser: onOpenBrowserRow,
  });
  const [notifiedSessionId, setNotifiedSessionId] = useState<string | null>(null);
  useEffect(() => window.argmax?.windows.onFocusSession(setNotifiedSessionId), []);
  // Window snapshots from the global chord: errors toast here, captures go to
  // the active composer through the inbox (lib/windowSnapshotInbox.ts).
  useEffect(() => {
    const api = window.argmax?.windowSnapshot;
    return api ? startWindowSnapshotInbox(api) : undefined;
  }, []);
  useEffect(() => {
    if (!notifiedSessionId || loadState !== "ready") return;
    const session = sessionsById.get(notifiedSessionId);
    if (!session) return;
    setNotifiedSessionId(null);
    hideCommandPalette();
    hideStandalonePage();
    hideFullLauncher();
    closeWorkspacePages();
    // Use the notification's session, even if its workspace has a newer chat.
    showOnlyPane({ sessionId: session.id, workspaceId: session.workspaceId });
  }, [closeWorkspacePages, loadState, notifiedSessionId, sessionsById]);
  const onOpenLauncherRow = useCallback((): void => {
    hideStandalonePage();
    closeWorkspacePages();
    requestLauncherReset();
    openNewSessionPane();
  }, [closeWorkspacePages, openNewSessionPane]);

  const handleEarlyStop = useCallback(
    (sessionId: string): string | undefined => {
      const session =
        sessionsById.get(sessionId) ?? snapshot.sessions.find((s) => s.id === sessionId);
      if (!session || !isEarlySessionStop(session)) return undefined;
      // Restoring the launcher is a pane behaviour, and a multitask normally
      // has no pane: it was dispatched from inside another chat and runs in
      // that chat's dock. Stopping it there leaves that chat exactly where it
      // was — still on screen, and with its own prompt in the launcher draft,
      // not the multitask's. Once it has been promoted to a pane of its own it
      // is an ordinary chat again, and stopping it early behaves like one.
      if (isMultitaskSession(session) && !findSessionCell(grid, sessionId)) return undefined;

      const workspace =
        workspacesById.get(session.workspaceId) ??
        snapshot.workspaces.find((w) => w.id === session.workspaceId);
      // Popups have their own close-to-discard lifecycle; stopping one must
      // not hand the main pane back to the launcher or archive out from under
      // the still-open explainer.
      if (workspace?.kind === "popup") return undefined;
      const isSideChat =
        !workspace || workspace.kind === "scratch" || workspace.projectId === SCRATCH_PROJECT_ID;
      const projectId = isSideChat ? SCRATCH_PROJECT_ID : workspace.projectId;
      const draftKey = isSideChat
        ? launcherDraftKey(SCRATCH_PROJECT_ID)
        : launcherDraftKey(projectId);

      if (session.prompt.trim() !== "") {
        writeDraftText(draftKey, session.prompt);
      }

      if (!isSideChat) {
        setSelectedProjectId(projectId);
      }
      setLauncherSideChatMode(isSideChat);
      // A routed chat hands back the Router tier it was launched on, not the
      // model the router picked for it.
      handleLaunchModelChange(
        isAutoTier(session.autoTier)
          ? autoTierSelection(session.autoTier)
          : modelPickerSelectionFromSession(session),
      );
      requestLauncherReset();

      if (newSessionMode === "full" || grid.rows.length === 0) {
        showFullLauncher();
      }
      revertPaneToLauncher(session.id, projectId);
      return session.workspaceId;
    },
    [
      grid,
      handleLaunchModelChange,
      newSessionMode,
      sessionsById,
      setSelectedProjectId,
      snapshot.sessions,
      snapshot.workspaces,
      workspacesById,
    ],
  );

  const {
    sendSessionInput,
    cancelQueuedMessage,
    sendQueuedMessageNow,
    multitask,
    runCheck,
    terminateSession,
    clearSession,
  } = useSessionCommands({
    refreshDashboardStatus,
    loadSessionEvents,
    setToast: showToast,
    fastMode: fastModeEnabled,
    onEarlyStop: handleEarlyStop,
  });

  // The hidden "Side chats" project owns scratch workspaces; it is not a
  // repository, so every repo-picking surface (launcher, settings) sees only
  // the real projects, and a scratch selection never retargets the launcher.
  const realProjects = useMemo(
    () => snapshot.projects.filter((project) => project.id !== SCRATCH_PROJECT_ID),
    [snapshot.projects],
  );
  const storedLaunchProjectId = useLaunchProjectId(realProjects);
  // The chat an arc is being started from, resolved against the snapshot so
  // the dialog can say what comes along with it.
  const promoteSource = useMemo<ArcPromoteSource | null>(() => {
    if (!promoteArcSessionId) return null;
    const session = snapshot.sessions.find((candidate) => candidate.id === promoteArcSessionId);
    const workspace = session
      ? snapshot.workspaces.find((candidate) => candidate.id === session.workspaceId)
      : undefined;
    if (!session || !workspace) return null;
    return {
      sessionId: session.id,
      chatLabel: workspace.taskLabel.trim() || "This chat",
      projectName:
        snapshot.projects.find((project) => project.id === workspace.projectId)?.name ?? "",
      isolated: !workspace.sharedWorkspace,
      adoptableCount: Math.min(
        8,
        snapshot.sessions.filter(
          (child) => child.launchedBySessionId === session.id && !child.arcId,
        ).length,
      ),
    };
  }, [promoteArcSessionId, snapshot.sessions, snapshot.workspaces, snapshot.projects]);
  const launcherProject =
    (storedLaunchProjectId
      ? realProjects.find((project) => project.id === storedLaunchProjectId)
      : undefined) ??
    (selectedProject && selectedProject.id !== SCRATCH_PROJECT_ID ? selectedProject : null) ??
    realProjects[0] ??
    null;
  const appNavigationDestination = useMemo<AppNavigationDestination>(() => {
    if (standalonePage === "settings") return { kind: "settings", group: settingsGroup };
    if (standalonePage !== null) return { kind: standalonePage };
    if (isBrowserPageOpen) return { kind: "browser" };
    if (selectedArcId !== null) return { kind: "arc", arcId: selectedArcId };
    if (isFullLauncherOpen || grid.rows.length === 0) {
      return {
        kind: "launcher",
        sideChatMode: launcherSideChatMode,
        projectId: launcherSideChatMode ? null : (launcherProject?.id ?? null),
      };
    }
    return { kind: "grid", grid };
  }, [
    grid,
    isBrowserPageOpen,
    isFullLauncherOpen,
    launcherProject?.id,
    launcherSideChatMode,
    selectedArcId,
    settingsGroup,
    standalonePage,
  ]);
  const canRestoreAppDestination = useCallback(
    (destination: AppNavigationDestination): boolean => {
      if (destination.kind === "browser") return hostsBrowserSurface();
      if (destination.kind === "arc") {
        return snapshot.arcs?.some((arc) => arc.id === destination.arcId) ?? true;
      }
      if (destination.kind === "launcher") {
        if (destination.sideChatMode) return true;
        return destination.projectId === null
          ? realProjects.length === 0
          : projectsById.has(destination.projectId);
      }
      if (destination.kind !== "grid") return true;
      return destination.grid.rows.every((row) =>
        row.every((cell) => {
          if (cell.kind === "launcher") return projectsById.has(cell.projectId);
          const workspace = workspacesById.get(cell.workspaceId);
          return sessionsById.has(cell.sessionId) && workspace !== undefined;
        }),
      );
    },
    [projectsById, realProjects.length, sessionsById, snapshot.arcs, workspacesById],
  );
  const restoreAppDestination = useCallback(
    (destination: AppNavigationDestination): void => {
      hideCommandPalette();
      setIsBrowserPageOpen(destination.kind === "browser");
      if (destination.kind === "settings") {
        showSettings(destination.group);
        return;
      }
      if (destination.kind === "schedule") {
        showSchedulePage();
        return;
      }
      if (destination.kind === "usage") {
        showUsagePage();
        return;
      }
      if (destination.kind === "activity") {
        showActivityPage();
        return;
      }
      hideStandalonePage();
      if (destination.kind === "arc") {
        showArcPage(destination.arcId);
        return;
      }
      hideArcPage();
      if (destination.kind === "launcher") {
        if (!destination.sideChatMode) {
          if (destination.projectId !== null) persistLaunchProjectId(destination.projectId);
          setSelectedProjectId(destination.projectId);
        }
        setLauncherSideChatMode(destination.sideChatMode);
        showFullLauncher();
        return;
      }
      hideFullLauncher();
      if (destination.kind === "grid") restorePaneGrid(destination.grid);
    },
    [setIsBrowserPageOpen, setSelectedProjectId],
  );
  useAppNavigationHistory({
    destination: appNavigationDestination,
    enabled: loadState === "ready",
    canRestore: canRestoreAppDestination,
    restore: restoreAppDestination,
  });
  const sidebarProject =
    !isBrowserPageOpen && !isArcPageOpen && (isFullLauncherOpen || grid.rows.length === 0)
      ? launcherSideChatMode
        ? null
        : launcherProject
      : selectedProject;

  // "New session here" from a pane menu skips openLauncherSurface, so it
  // resets chat mode itself before opening the in-grid launcher cell.
  //
  // A provider-switch seed opens the full launcher regardless of the split
  // preference: the new provider replaces the current view. Its model and
  // draft belong to the project that the full launcher will open on.
  const openNewSessionPaneInGrid = useCallback(
    (seed?: NewSessionSeed): void => {
      const sideChat = selectedProject?.id === SCRATCH_PROJECT_ID;
      // A side chat has no repo, so its replacement is another side chat.
      setLauncherSideChatMode(sideChat);
      if (seed) {
        handleLaunchModelChange(seed.model);
        const draftProjectId = sideChat ? SCRATCH_PROJECT_ID : (launcherProject?.id ?? null);
        if (draftProjectId && (seed.prompt.trim() !== "" || seed.attachments.length > 0)) {
          const draftKey = launcherDraftKey(draftProjectId);
          clearDraft(draftKey);
          writeDraftText(draftKey, seed.prompt);
          writeDraftAttachments(draftKey, seed.attachments);
        }
        showFullLauncher();
        return;
      }
      openLauncherPaneInGrid({ seedFromFocusedSession: true });
    },
    [handleLaunchModelChange, launcherProject, openLauncherPaneInGrid, selectedProject],
  );

  const launchFolderRef = useRef<ProjectTarget | null>(null);
  const handleLaunchFolderChange = useCallback((folder: ProjectTarget | null): void => {
    launchFolderRef.current = folder;
  }, []);

  const toggleIntegratedTerminal = useCallback((): void => {
    hideCommandPalette();
    hideKeyboardCheatSheet();
    hideStandalonePage();
    closeWorkspacePages();

    const toggleForProject = async (project: ProjectSummary): Promise<void> => {
      const target: ProjectTarget =
        launchFolderRef.current?.project.id === project.id
          ? launchFolderRef.current
          : { project, projectFolderId: null };
      let checkout: WorkspaceSummary | null = findSharedCheckoutWorkspace(
        target.project,
        snapshot.workspaces,
      );
      if (!checkout) {
        const created = await createProjectCheckout(target);
        if (!created) return;
        checkout = created;
        setSnapshot((current) => mergeDashboardDelta(current, { workspaces: [created] }));
      }
      requestTerminalVisible(checkout.id, !getWorkspaceTerminalState(checkout.id).showing);
    };

    const focused = focusedCell(grid);
    if (focused?.kind === "launcher") {
      const project = snapshot.projects.find((entry) => entry.id === focused.projectId);
      if (!project) {
        showErrorToast("Pick a project before toggling the terminal.");
        return;
      }
      void toggleForProject(project);
      return;
    }

    if (isFullLauncherOpen && launcherProject && !launcherSideChatMode) {
      void toggleForProject(launcherProject);
      return;
    }

    const workspaceId = terminalWorkspaceId(grid, [
      selectedWorkspace?.id,
      selectedSession?.workspaceId,
      snapshot.sessions[0]?.workspaceId,
    ]);
    if (!workspaceId) {
      showErrorToast("Open a chat before toggling the terminal.");
      return;
    }

    hideFullLauncher();
    openWorkspaceChat(workspaceId, { ctrlOrMeta: false, alt: false });
    requestTerminalVisible(workspaceId, !getWorkspaceTerminalState(workspaceId).showing);
  }, [
    grid,
    isFullLauncherOpen,
    launcherProject,
    launcherSideChatMode,
    closeWorkspacePages,
    openWorkspaceChat,
    selectedSession?.workspaceId,
    selectedWorkspace?.id,
    setSnapshot,
    snapshot.projects,
    snapshot.sessions,
    snapshot.workspaces,
  ]);

  // ⌘§ cycles chats by when they were last used, so every route into one has to
  // count — a sidebar click, ⌘1..9, the palette, a launch, a deeplink. They all
  // converge on the selected workspace, which makes this one effect the whole
  // of the bookkeeping. It reads the derived `selectedWorkspace` rather than the
  // `selectedWorkspaceId` state because opening a chat sets grid focus and lets
  // the workspace follow from the session; the derived value is also the one the
  // sidebar marks current, so it matches what the cycle reads back.
  const currentChatWorkspaceId = selectedWorkspace?.id ?? null;
  useEffect(() => {
    if (currentChatWorkspaceId) noteChatVisited(currentChatWorkspaceId);
  }, [currentChatWorkspaceId]);

  useGlobalKeybindings({
    onMenuCommand: handleMenuCommand,
    onCloseFocusedPane: closeFocusedSurface,
    onOpenActionPalette: openActionPalette,
    onOpenFilePalette: openFilePalette,
    onOpenSearch: openMessagePalette,
    onOpenContentSearch: openContentPalette,
    onToggleTerminal: toggleIntegratedTerminal,
    onSelectWorkspace: openWorkspaceFromKeybinding,
    onCloseSettings: hideStandalonePage,
  });

  // Shared tail of every launch into a fresh workspace: optional icon, the
  // provider start, where the resulting pane lands, and the auto-title. A
  // launch that never started archives the workspace it created, which would
  // otherwise sit in the sidebar with no session to explain it.
  const startSessionInWorkspace = useCallback(
    async (
      created: WorkspaceSummary,
      prompt: string,
      model: ModelPickerSelection,
      options: {
        agentMode: AgentMode;
        attachments?: ComposerAttachment[] | undefined;
        goalCondition?: string | undefined;
        /** Start the chat without moving the user: the new chat takes its
         *  sidebar row and nothing else, and the launcher stays on screen. */
        background?: boolean | undefined;
        /** When the person pressed send, for the turn waterfall. */
        submittedAtMs: number;
      },
    ): Promise<LaunchedChat> => {
      const api = window.argmax;
      if (!api) throw new Error("Open Argmax on your Mac to launch local agents.");
      let workspace = created;
      let launchedSession: SessionSummary;
      try {
        if (randomSessionIconEnabled) {
          workspace = await api.workspaces.setIcon({
            workspaceId: workspace.id,
            ...randomSessionIcon(),
          });
        }
        launchedSession = await api.providers.launch({
          workspaceId: workspace.id,
          provider: model.provider,
          prompt,
          modelLabel: model.label,
          modelId: model.modelId,
          reasoningEffort: model.reasoningEffort ?? null,
          fastMode: !model.autoTier && fastModeEnabled && modelSupportsFastMode(model),
          agentMode: options.agentMode,
          // A Router pick's provider is a stand-in; the Mac picks the routed
          // provider's mode from the default agent once it has routed.
          permissionMode: model.autoTier ? null : permissionModes[model.provider],
          cols: 120,
          rows: 32,
          attachments: options.attachments?.length ? options.attachments : null,
          autoTier: model.autoTier ?? null,
          submittedAtMs: options.submittedAtMs,
          ...(options.goalCondition ? { goalCondition: options.goalCondition, goalMaxTurns } : {}),
        });
      } catch (error) {
        void api.workspaces
          .archive({ workspaceId: workspace.id, force: true })
          .catch((archiveError: unknown) => {
            logger.warn("renderer.launcher", "failed-launch worktree cleanup failed", {
              workspaceId: workspace.id,
              error: errorMessage(archiveError),
            });
          });
        throw error;
      }
      registerLaunchedSession(workspace, launchedSession);
      const cell = { sessionId: launchedSession.id, workspaceId: workspace.id };
      if (!options.background) {
        // Full-launcher mode is a hard context switch: the old grid was hidden
        // while composing, so stale split panes (especially agent activity
        // panes) should not reappear beside the fresh session after launch.
        const launchedFromFullLauncher = isFullLauncherOpen;
        hideFullLauncher();
        if (launchedFromFullLauncher) {
          showOnlyPane(cell);
        } else {
          openWorkspacePane(
            cell,
            { ctrlOrMeta: false, alt: false },
            { maxColumns: maxGridColumnsPerRow },
          );
        }
      }
      void api.workspaces
        .autoTitle({
          workspaceId: workspace.id,
          provider: model.provider,
          modelId: PROVIDER_TITLE_MODEL[model.provider],
          prompt,
        })
        .catch(() => undefined);
      return cell;
    },
    [
      fastModeEnabled,
      goalMaxTurns,
      isFullLauncherOpen,
      maxGridColumnsPerRow,
      permissionModes,
      randomSessionIconEnabled,
      registerLaunchedSession,
    ],
  );

  // Merge a fresh ProjectSummary (branch switch, settings save) into the
  // snapshot without disturbing anything else.
  const handleProjectUpdated = useCallback(
    (updated: ProjectSummary): void => {
      setSnapshot((s) => {
        // Skip reallocation when nothing actually changed; `git switch` to the
        // same branch is a no-op.
        const existing = s.projects.find((p) => p.id === updated.id);
        if (existing === updated) return s;
        let mutated = false;
        const projects = s.projects.map((p) => {
          if (p.id !== updated.id) return p;
          if (p === updated) return p;
          mutated = true;
          return mergeProjectSummary(p, updated);
        });
        return mutated ? { ...s, projects } : s;
      });
    },
    [setSnapshot],
  );

  const launchTask = useCallback(
    async (
      prompt: string,
      model: ModelPickerSelection,
      agentMode: AgentMode,
      projectIdOverride: string | undefined,
      workspaceMode: WorkspaceMode,
      attachments: ComposerAttachment[] | undefined,
      goalCondition: string | undefined,
      background: boolean | undefined,
      pickedCheckout: LaunchCheckout | undefined,
      projectFolderId: string | undefined,
    ): Promise<LaunchedChat> => {
      const submittedAtMs = Date.now();
      if (!window.argmax) {
        throw new Error("Open Argmax on your Mac to launch local agents.");
      }

      const projectId = projectIdOverride ?? selectedProject?.id;
      if (!projectId) {
        throw new Error("Register a project before launching an agent.");
      }

      const taskLabel = titleFromPrompt(prompt);
      // `worktree` forks an isolated git worktree off the live checked-out
      // branch; `current` runs in the project's existing checkout (shared
      // workspace). A grid cell can launch with an explicit project that
      // differs from `selectedProject`, so resolve the base branch by id.
      const api = window.argmax;
      const folderContext = projectFolderId
        ? await api.projects.getFolderContext({ projectId, projectFolderId })
        : null;
      const launchingProject =
        folderContext?.project ??
        snapshot.projects.find((p) => p.id === projectId) ??
        selectedProject ??
        null;
      const launchMode = folderContext && !folderContext.isGit ? "current" : workspaceMode;
      // Worktree creation blocks on the project's setup command (installed
      // once per fresh worktree, before the agent starts). Say so, or a slow
      // `npm install` reads as a hung launch.
      if (launchMode === "worktree" && launchingProject?.settings.setupCommand.trim()) {
        showInfoToast(
          `Running setup command in the new worktree: ${launchingProject.settings.setupCommand}`,
        );
      }
      // A branch picked in the launcher belongs to the project it was picked
      // in. Project check can move the launch to another project, and a pick
      // made there means nothing in this one.
      const checkout =
        pickedCheckout?.projectId === projectId &&
        pickedCheckout.projectFolderId === projectFolderId &&
        folderContext?.isGit !== false
          ? pickedCheckout
          : null;
      const base = { projectId, taskLabel, ...(projectFolderId ? { projectFolderId } : {}) };
      // No checkout has the picked branch: the project root takes it now, at
      // launch, unless a worktree is being made from it. Git decides: the branch
      // the root is on is a no-op, and one a worktree gained in the meantime is
      // refused. The cached current branch can lag the disk, so it is not read.
      if (checkout && !checkout.path && launchMode !== "worktree") {
        handleProjectUpdated(
          await api.projects.switchBranch(projectId, checkout.branch, projectFolderId),
        );
      }
      // `git worktree add -b` works even when the base is checked out elsewhere.
      // A branch already checked out is reached by running in that checkout; the
      // host refuses it if it has moved to another branch since the picker listed it.
      const workspace =
        launchMode === "worktree"
          ? await api.workspaces.createIsolated({
              ...base,
              baseRef: checkout?.branch ?? launchingProject?.currentBranch ?? null,
            })
          : checkout?.path
            ? await api.workspaces.createAlongside({
                ...base,
                path: checkout.path,
                branch: checkout.branch,
              })
            : await api.workspaces.createCurrent(base);

      return startSessionInWorkspace(workspace, prompt, model, {
        agentMode,
        attachments,
        goalCondition,
        background,
        submittedAtMs,
      });
    },
    [handleProjectUpdated, selectedProject, snapshot.projects, startSessionInWorkspace],
  );

  // Repo-less side chat: a scratch workspace instead of a project checkout,
  // with no repository chrome. Launched from the chat-mode launcher (which
  // passes its own picks) or from the transcript selection toolbar (which
  // falls back to the launcher's current model and auto mode).
  const launchSideChat = useCallback(
    async (
      prompt: string,
      options?: {
        model?: ModelPickerSelection;
        agentMode?: AgentMode;
        attachments?: ComposerAttachment[];
        goalCondition?: string;
        background?: boolean;
      },
    ): Promise<LaunchedChat> => {
      const submittedAtMs = Date.now();
      if (!window.argmax) {
        throw new Error("Open Argmax on your Mac to launch local agents.");
      }
      const workspace = await window.argmax.workspaces.createScratch({
        taskLabel: titleFromPrompt(prompt),
        kind: null,
      });
      const launched = await startSessionInWorkspace(
        workspace,
        prompt,
        options?.model ?? launchModel,
        {
          agentMode: options?.agentMode ?? "auto",
          attachments: options?.attachments,
          goalCondition: options?.goalCondition,
          background: options?.background,
          submittedAtMs,
        },
      );
      // The armed chat mode has served its purpose; the next plain new-session
      // entry should open in project mode again. A background send keeps the
      // launcher where it is, in the mode it is in, for the next draft.
      if (!options?.background) setLauncherSideChatMode(false);
      return launched;
    },
    [launchModel, startSessionInWorkspace],
  );

  // The sidebar Chat group's "+": the launcher surface pre-set to chat mode.
  const openSideChatLauncher = useCallback((): void => {
    hideStandalonePage();
    closeWorkspacePages();
    requestLauncherReset();
    openLauncherSurface(true);
  }, [closeWorkspacePages, openLauncherSurface]);

  // "More details" explainer popup: one at a time, backed by an ephemeral
  // popup-kind scratch session that is terminated and archived when it goes
  // away. Popup rows never reach the sidebar (kind gating), and the boot
  // sweep below archives any strays a crash left behind.
  // `attachToChat` is the originating conversation's "add this excerpt as a
  // composer annotation" closure, surfaced as the popup's header button.
  const [detailsPopup, setDetailsPopup] = useState<{
    workspaceId: string;
    sessionId: string;
    attachToChat?: () => void;
  } | null>(null);
  // Ref mirror of the live popup: async launch/close paths read and dispose
  // through it so two in-flight launches can't both see stale state and leak
  // the loser's session (the state value a callback closed over may be old).
  const detailsPopupRef = useRef<{
    workspaceId: string;
    sessionId: string;
    attachToChat?: () => void;
  } | null>(null);
  const disposeDetailsSession = useCallback(
    (popup: { workspaceId: string; sessionId: string }): void => {
      const api = window.argmax;
      if (!api) return;
      // Direct provider terminate (not the toast-wrapped command): tearing
      // down an already-finished session is expected, not an error.
      void api.providers
        .terminate(popup.sessionId)
        .catch(() => undefined)
        .then(() => api.workspaces.archive({ workspaceId: popup.workspaceId, force: true }))
        .catch(() => undefined);
    },
    [],
  );
  // Dispose outside the setState updater: updaters must stay pure (StrictMode
  // double-invokes them in dev, which would tear the session down twice).
  const closeDetailsPopup = useCallback((): void => {
    const current = detailsPopupRef.current;
    if (current) disposeDetailsSession(current);
    detailsPopupRef.current = null;
    setDetailsPopup(null);
  }, [disposeDetailsSession]);
  // A crash can strand popup workspaces (their lifecycle is close-to-discard,
  // never user-managed). Archive strays as snapshots arrive — an attempted-id
  // set (not a one-shot flag) keeps the sweep idempotent while still catching
  // rows that only show up after the first, possibly partial, delta. Ids of
  // popups launched this run are claimed into the set so the sweep never
  // archives one that is in use.
  const sweptPopupWorkspaceIds = useRef(new Set<string>());
  // create_scratch publishes the popup row on the dashboard delta channel
  // before its reply reaches the renderer, so the id cannot be claimed in
  // time. The sweep stands down while a popup is being created and re-runs
  // once the last one settles, so real strays are still caught.
  const popupCreationsInFlight = useRef(0);
  const [popupSweepEpoch, setPopupSweepEpoch] = useState(0);
  const launchDetailsPopup = useCallback(
    async (prompt: string, context?: { attachToChat?: () => void }): Promise<void> => {
      if (!window.argmax) {
        throw new Error("Open Argmax on your Mac to launch local agents.");
      }
      const api = window.argmax;
      popupCreationsInFlight.current += 1;
      let workspace: WorkspaceSummary;
      try {
        workspace = await api.workspaces.createScratch({
          taskLabel: "More details",
          kind: "popup",
        });
        // The id is knowable only now; claim it before the sweep resumes so
        // the popup is never archived — and its scratch dir deleted — out
        // from under the session about to launch into it.
        sweptPopupWorkspaceIds.current.add(workspace.id);
      } finally {
        popupCreationsInFlight.current -= 1;
        if (popupCreationsInFlight.current === 0) setPopupSweepEpoch((epoch) => epoch + 1);
      }
      const launchedSession = await api.providers
        .launch({
          workspaceId: workspace.id,
          provider: launchModel.provider,
          prompt,
          modelLabel: launchModel.label,
          modelId: launchModel.modelId,
          reasoningEffort: launchModel.reasoningEffort ?? null,
          fastMode: !launchModel.autoTier && fastModeEnabled && modelSupportsFastMode(launchModel),
          agentMode: "auto",
          permissionMode: launchModel.autoTier ? null : permissionModes[launchModel.provider],
          cols: 120,
          rows: 32,
          attachments: null,
          autoTier: launchModel.autoTier ?? null,
        })
        .catch((error: unknown) => {
          // The claimed id is now exempt from the sweep for this app run, so
          // clean up the never-launched workspace here instead of stranding it.
          void api.workspaces
            .archive({ workspaceId: workspace.id, force: true })
            .catch(() => undefined);
          throw error;
        });
      const previous = detailsPopupRef.current;
      if (previous && previous.sessionId !== launchedSession.id) {
        disposeDetailsSession(previous);
      }
      detailsPopupRef.current = {
        workspaceId: workspace.id,
        sessionId: launchedSession.id,
        ...(context?.attachToChat ? { attachToChat: context.attachToChat } : {}),
      };
      setSnapshot((current) =>
        mergeDashboardDelta(current, {
          workspaces: [workspace],
          sessions: [launchedSession],
        }),
      );
      setDetailsPopup(detailsPopupRef.current);
    },
    [disposeDetailsSession, fastModeEnabled, launchModel, permissionModes, setSnapshot],
  );
  useEffect(() => {
    if (loadState === "loading" || popupCreationsInFlight.current > 0 || !window.argmax) return;
    const api = window.argmax;
    for (const workspace of snapshot.workspaces) {
      if (
        workspace.kind === "popup" &&
        workspace.state !== "archived" &&
        workspace.id !== detailsPopupRef.current?.workspaceId &&
        !sweptPopupWorkspaceIds.current.has(workspace.id)
      ) {
        sweptPopupWorkspaceIds.current.add(workspace.id);
        void api.workspaces
          .archive({ workspaceId: workspace.id, force: true })
          .catch(() => undefined);
      }
    }
  }, [loadState, popupSweepEpoch, snapshot.workspaces]);

  // The palette reads three slices of the snapshot and nothing else, so keying
  // its memos on the whole object rebuilt every command and every session label
  // on each streamed event delta. The other slices are handed over empty rather
  // than threaded through, which would leak the palette's appetite into the
  // shape everything else passes around.
  // A multitask has no sidebar row: it belongs to the chat that dispatched it,
  // which hosts it in its dock. Grouped once per snapshot so each pane can read
  // its own without rebuilding the list.
  const multitasksByParent = useMemo(
    () => multitasksByParentSession(snapshot.sessions, snapshot.workspaces, snapshot.approvals),
    [snapshot.sessions, snapshot.workspaces, snapshot.approvals],
  );

  const paletteSnapshot = useMemo(
    () => ({
      projects: snapshot.projects,
      workspaces: snapshot.workspaces,
      sessions: snapshot.sessions,
      events: [],
      rawOutputs: [],
      approvals: [],
      checks: [],
      pendingMessages: {},
    }),
    [snapshot.projects, snapshot.workspaces, snapshot.sessions],
  );

  // The focused surface's live state, read once per palette opening. Keyed on
  // the getter, which is stable per surface, not on the registration, which
  // a dashboard delta can replace mid-palette.
  const readPaletteLive = paletteFileContext?.readLive;
  const paletteLive = useMemo(
    () => (paletteOpen && readPaletteLive ? readPaletteLive() : null),
    [paletteOpen, readPaletteLive],
  );
  const paletteChangedPaths = useMemo(
    () => (paletteLive ? new Set(paletteLive.changedPaths) : undefined),
    [paletteLive],
  );

  // Built only while the palette is on screen (closing included): the catalog
  // scans every chat's attention, which a closed palette need not pay per delta.
  const paletteCommands = useMemo(
    () =>
      !paletteMotion.present
        ? []
        : buildPaletteCommands({
            snapshot: paletteSnapshot,
            selectedSession,
            onNewSession: () => handleMenuCommand("new-session"),
            onOpenSettings: () => showSettings(),
            onOpenScheduledTasks: showSchedulePage,
            onOpenBrowser:
              typeof window !== "undefined" && window.argmax?.browser && !secondaryWindow
                ? onOpenBrowserRow
                : undefined,
            onOpenUsage: showUsagePage,
            onOpenActivity: showActivityPage,
            onOpenSettingsSection: (group, sectionId) => showSettings(group, sectionId),
            onOpenSearch: openMessagePalette,
            preferences: {
              themeMode,
              onThemeModeChange: handleThemeModeChange,
              accentId,
              onAccentChange: handleAccentChange,
              fontSize,
              onFontSizeChange: setFontSize,
              chatFontSize,
              onChatFontSizeChange: setChatFontSize,
              fontHeaviness,
              onFontHeavinessChange: setFontHeaviness,
              inkStrength,
              onInkStrengthChange: setInkStrength,
              backgroundIntensity,
              onBackgroundIntensityChange: setBackgroundIntensity,
              sidebarIntensity,
              onSidebarIntensityChange: setSidebarIntensity,
              contrast,
              onContrastChange: setContrast,
              chatVerbosity,
              onChatVerbosityChange: setChatVerbosity,
              chatWidth,
              onChatWidthChange: setChatWidth,
              reviewPanelSide,
              onReviewPanelSideChange: setReviewPanelSide,
              fontFamily,
              onFontFamilyChange: setFontFamily,
              desktopNotificationsEnabled,
              onDesktopNotificationsEnabledChange: setDesktopNotificationsEnabled,
              keepAwakeEnabled,
              onKeepAwakeEnabledChange: setKeepAwakeEnabled,
              fastModeEnabled,
              onFastModeEnabledChange: setFastModeEnabled,
              turnChangesExpanded,
              onTurnChangesExpandedChange: setTurnChangesExpanded,
              contextIndicatorEnabled,
              onContextIndicatorEnabledChange: setContextIndicatorEnabled,
              windowTranslucent,
              onWindowTranslucentChange: setWindowTranslucent,
            },
            onStopSession: (sessionId) => void terminateSession(sessionId),
            onNewSideChat: () => {
              hideCommandPalette();
              hideStandalonePage();
              closeWorkspacePages();
              openLauncherSurface(true);
            },
            onGoToFile: openFilePalette,
            onSearchContents: openContentPalette,
            onToggleTerminal: toggleIntegratedTerminal,
            onToggleRightSidebar: () => handleMenuCommand("toggle-sidebar"),
            onToggleLeftSidebar: () => handleMenuCommand("toggle-left-sidebar"),
            onSwitchToLastChat: () => handleMenuCommand("next-chat"),
            onShowShortcuts: () => handleMenuCommand("open-cheat-sheet"),
            onToggleDebugLog: () => handleMenuCommand("toggle-debug-log"),
            onForkSession: (sessionId) => void forkSession(sessionId),
            onArchiveWorkspace: onArchiveWorkspaceRow,
            openInIde: defaultIde
              ? {
                  label: detectedIdes.find((entry) => entry.id === defaultIde)?.label ?? defaultIde,
                  run: (workspaceId) => onOpenWorkspaceInIdePane(workspaceId, defaultIde),
                }
              : undefined,
            onOpenInNewWindow:
              window.argmax?.windows && !secondaryWindow ? onOpenInWindowRow : undefined,
            paneActions: paletteLive?.actions,
            nowMs: Date.now(),
            onOpenWorkspace: openWorkspaceChat,
            onSelectProject: (projectId) => {
              persistLaunchProjectId(projectId);
              setLauncherSideChatMode(false);
              setSelectedProjectId(projectId);
            },
            onClearGrid: () => clearPaneGrid(),
            onCloseOverlays: () => {
              hideStandalonePage();
              closeWorkspacePages();
            },
          }),
    [
      paletteMotion.present,
      paletteSnapshot,
      selectedSession,
      handleMenuCommand,
      terminateSession,
      openLauncherSurface,
      openFilePalette,
      openContentPalette,
      toggleIntegratedTerminal,
      forkSession,
      onArchiveWorkspaceRow,
      defaultIde,
      detectedIdes,
      onOpenWorkspaceInIdePane,
      onOpenInWindowRow,
      paletteLive,
      openWorkspaceChat,
      openMessagePalette,
      onOpenBrowserRow,
      secondaryWindow,
      closeWorkspacePages,
      setSelectedProjectId,
      themeMode,
      handleThemeModeChange,
      accentId,
      handleAccentChange,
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
      chatVerbosity,
      setChatVerbosity,
      chatWidth,
      reviewPanelSide,
      setReviewPanelSide,
      fontFamily,
      setFontFamily,
      desktopNotificationsEnabled,
      setDesktopNotificationsEnabled,
      keepAwakeEnabled,
      setKeepAwakeEnabled,
      fastModeEnabled,
      setFastModeEnabled,
      turnChangesExpanded,
      setTurnChangesExpanded,
      contextIndicatorEnabled,
      setContextIndicatorEnabled,
      windowTranslucent,
      setWindowTranslucent,
    ],
  );

  const sessionLabelById = useMemo(() => buildSessionLabelById(paletteSnapshot), [paletteSnapshot]);

  // The chats a prompt can name, and how a chip opens one. Published for the
  // composers, which sit far below this component (see state/chatDirectory.ts).
  useEffect(() => {
    publishChatDirectory(chatDirectoryFromSnapshot(paletteSnapshot));
  }, [paletteSnapshot]);
  useEffect(
    () =>
      registerChatOpener((entry) => {
        hideStandalonePage();
        closeWorkspacePages();
        openWorkspaceChat(entry.workspaceId);
      }),
    [closeWorkspacePages, openWorkspaceChat],
  );

  const loadPaletteFiles = useCallback(
    async (source: {
      kind: "workspace" | "project" | "projectFolder";
      id: string;
    }): Promise<string[]> => {
      const entries = await listFilesFor(source.kind, source.id);
      return entries.map((entry) => entry.path);
    },
    [],
  );

  const searchMessages = useCallback(
    async (rawQuery: string, limit: number): Promise<PaletteMessageHit[]> => {
      if (!window.argmax) return [];
      const trimmed = rawQuery.trim();
      if (!trimmed) return [];
      const hits = await window.argmax.session.search({ query: trimmed, limit });
      return hits.map((hit) => ({
        id: `${hit.sessionId}:${hit.eventId}`,
        sessionId: hit.sessionId,
        label: sessionLabelById.get(hit.sessionId) ?? "Unknown chat",
        snippetSegments: parseFtsSnippet(hit.snippet),
        run: () => {
          const target = snapshot.sessions.find((session) => session.id === hit.sessionId);
          hideStandalonePage();
          closeWorkspacePages();
          if (target) openWorkspaceChat(target.workspaceId);
        },
      }));
    },
    [closeWorkspacePages, sessionLabelById, snapshot.sessions, openWorkspaceChat],
  );

  // `git grep` over the active surface's checkout, backing the palette's
  // Contents tab (⌘⇧F). Without a registered file source there is nothing to
  // grep, so the palette shows its "open a project first" empty state.
  const searchWorkspaceContents = useCallback(
    async (rawQuery: string): Promise<WorkspaceContentSearchResult> => {
      const source = paletteFileContext?.source;
      if (!source || !window.argmax) return { files: [], truncated: false };
      return window.argmax.workspace.grepContent({
        kind: source.kind,
        id: source.id,
        query: rawQuery,
      });
    },
    [paletteFileContext?.source],
  );

  // Which projects have an agent working right now. The launcher's hero fox
  // reads it and switches to its thinking face, so the mark reflects real work
  // instead of decorating the page.
  const projectIdsWithRunningSession = useMemo(() => {
    const running = new Set<string>();
    for (const session of snapshot.sessions) {
      if (session.state !== "running") continue;
      const projectId = workspacesById.get(session.workspaceId)?.projectId;
      if (projectId) running.add(projectId);
    }
    return running;
  }, [snapshot.sessions, workspacesById]);

  const handleCheckoutWorkspaceCreated = useCallback(
    (workspace: WorkspaceSummary): void => {
      setSnapshot((current) => mergeDashboardDelta(current, { workspaces: [workspace] }));
    },
    [setSnapshot],
  );

  const renderLaunchSurface = useCallback(
    // `project` is allowed to differ from `selectedProject` because the
    // grid renders launcher cells with explicit project arguments. A grid
    // launcher owns its project: switching repos there retargets that cell
    // instead of moving the app's selection off the sessions being watched.
    (
      project: ProjectSummary | null,
      options: { embedded?: boolean; isFocused?: boolean } = {},
    ): JSX.Element => (
      <LaunchSurface
        isFocused={options.isFocused ?? true}
        claimsBrowserRequests={!options.embedded}
        chatFontSize={chatFontSize}
        fastModeEnabled={fastModeEnabled}
        hasRunningSession={projectIdsWithRunningSession.has((project ?? launcherProject)?.id ?? "")}
        onAddProject={() => void addProject()}
        onBranchSwitch={handleProjectUpdated}
        onFastModeEnabledChange={setFastModeEnabled}
        goalEnabled={goalEnabled}
        onLaunchTask={(
          prompt,
          model,
          agentMode,
          workspaceMode,
          attachments,
          goalCondition,
          projectId,
          background,
          checkout,
          projectFolderId,
        ) =>
          launchTask(
            prompt,
            model,
            agentMode,
            projectId ?? project?.id,
            workspaceMode,
            attachments,
            goalCondition,
            background,
            checkout,
            projectFolderId,
          )
        }
        onLaunchSideChat={(prompt, model, agentMode, attachments, goalCondition, background) =>
          launchSideChat(prompt, { model, agentMode, attachments, goalCondition, background })
        }
        model={launchModel}
        autoRouting={autoRoutingEnabled}
        onModelChange={handleLaunchModelChange}
        onSelectProject={
          options.embedded
            ? (projectId) => {
                persistLaunchProjectId(projectId);
                setLauncherPaneProject(projectId);
              }
            : openRepoProjectLauncher
        }
        onSideChatModeChange={setLauncherSideChatMode}
        project={project ?? launcherProject}
        projects={realProjects}
        resetSignal={launcherResetSignal}
        rightPanelToggleSignal={rightPanelToggleSignal}
        registerPaletteFileContext={setPaletteFileContext}
        sideChatMode={launcherSideChatMode}
        workspaces={snapshot.workspaces}
        onCheckoutWorkspaceCreated={handleCheckoutWorkspaceCreated}
        onLaunchFolderChange={handleLaunchFolderChange}
      />
    ),
    [
      addProject,
      fastModeEnabled,
      goalEnabled,
      handleCheckoutWorkspaceCreated,
      handleLaunchFolderChange,
      handleProjectUpdated,
      handleLaunchModelChange,
      chatFontSize,
      launcherResetSignal,
      launcherSideChatMode,
      launchModel,
      autoRoutingEnabled,
      launchSideChat,
      launchTask,
      launcherProject,
      openRepoProjectLauncher,
      projectIdsWithRunningSession,
      realProjects,
      rightPanelToggleSignal,
      setFastModeEnabled,
      snapshot.workspaces,
    ],
  );

  const renderEmbeddedLaunchSurface = useCallback(
    (project: ProjectSummary | null, isFocused: boolean): JSX.Element =>
      renderLaunchSurface(project, { embedded: true, isFocused }),
    [renderLaunchSurface],
  );

  const detailsPopupWorkspace = detailsPopup
    ? (workspacesById.get(detailsPopup.workspaceId) ?? null)
    : null;
  const detailsPopupSession = detailsPopup
    ? (sessionsById.get(detailsPopup.sessionId) ?? null)
    : null;

  const handleWorkspaceSurfaceDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>): void => {
      if (!showWorkspaceDropTarget) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setIsWorkspaceDropPreviewVisible(true);
    },
    [showWorkspaceDropTarget],
  );

  const handleWorkspaceSurfaceDragLeave = useCallback(
    (event: ReactDragEvent<HTMLDivElement>): void => {
      const related = event.relatedTarget;
      if (related instanceof Node && event.currentTarget.contains(related)) return;
      setIsWorkspaceDropPreviewVisible(false);
    },
    [],
  );

  const handleWorkspaceSurfaceDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>): void => {
      if (!draggingWorkspaceId || !showWorkspaceDropTarget) return;
      event.preventDefault();
      setIsWorkspaceDropPreviewVisible(false);
      hideFullLauncher();
      handleDropWorkspace(draggingWorkspaceId, { row: 0, col: 0, position: "replace" });
    },
    [draggingWorkspaceId, handleDropWorkspace, showWorkspaceDropTarget],
  );

  useEffect(() => {
    if (!showWorkspaceDropTarget || !draggingWorkspaceId) return undefined;
    const contains = (clientX: number, clientY: number): boolean => {
      const overlay = workspaceDropOverlayRef.current;
      if (!overlay) return false;
      const rect = overlay.getBoundingClientRect();
      return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      );
    };
    return subscribeWorkspacePointerDrag({
      move: ({ clientX, clientY }) => {
        setIsWorkspaceDropPreviewVisible(contains(clientX, clientY));
      },
      drop: ({ clientX, clientY }) => {
        setIsWorkspaceDropPreviewVisible(false);
        if (!contains(clientX, clientY)) return;
        hideFullLauncher();
        handleDropWorkspace(draggingWorkspaceId, { row: 0, col: 0, position: "replace" });
      },
      cancel: () => setIsWorkspaceDropPreviewVisible(false),
    });
  }, [draggingWorkspaceId, handleDropWorkspace, showWorkspaceDropTarget]);

  return (
    <PrMilestoneCelebrationContext.Provider value={prMilestoneCelebrationEnabled}>
      <DeveloperToolsContext.Provider value={developerToolsEnabled}>
        <ClaudeArtifactsContext.Provider value={sidebarClaudeArtifactsVisible}>
          <SessionTimelineProvider store={timelines}>
            <main
              className="app-shell"
              tabIndex={-1}
              style={{
                gridTemplateColumns:
                  effectiveSidebarCollapsed && !settingsRailOpen
                    ? "minmax(0, 1fr)"
                    : `${sidebarWidth}px minmax(0, 1fr)`,
                ["--sidebar-width" as string]: `${sidebarWidth}px`,
              }}
              data-resizing={isResizing ? "true" : undefined}
              data-chat-width={String(chatWidth)}
              data-review-panel-side={reviewPanelSide}
              data-settings-open={isSettingsOpen ? "true" : undefined}
              data-schedule-open={isScheduledTasksOpen ? "true" : undefined}
              data-usage-open={isUsageOpen ? "true" : undefined}
              data-activity-open={isActivityOpen ? "true" : undefined}
              data-arc-page-open={isArcPageOpen && !standalonePageOpen ? "true" : undefined}
              data-browser-page-open={isBrowserPageOpen && !standalonePageOpen ? "true" : undefined}
              data-sidebar-collapsed={effectiveSidebarCollapsed ? "true" : undefined}
              data-sidebar-peek={effectiveSidebarCollapsed && sidebarPeek ? "true" : undefined}
            >
              {settingsRailOpen ? null : (
                <button
                  type="button"
                  className="sidebar-toggle"
                  title={effectiveSidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
                  aria-label={effectiveSidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
                  onClick={() => {
                    // An automatic fold is governed by window width. The existing
                    // toggle remains the manual preference and is intentionally not
                    // allowed to persist a responsive fold. A click at that width
                    // toggles the existing hover-peek overlay instead.
                    if (sidebarResponsiveCollapsed && !sidebarCollapsed) {
                      setSidebarPeek(!sidebarPeek);
                      return;
                    }
                    toggleSidebarCollapsed();
                  }}
                >
                  <PanelLeft size={16} strokeWidth={1.75} />
                </button>
              )}
              {effectiveSidebarCollapsed ? (
                <div
                  className="sidebar-peek-zone"
                  data-testid="sidebar-peek-zone"
                  aria-hidden="true"
                  onMouseEnter={() => setSidebarPeek(true)}
                />
              ) : null}
              {bridgeMissing && !isBrowserPreview() ? (
                <div className="bridge-banner" role="alert">
                  Preview mode — showing sample data. Open Argmax on your Mac for your own chats.
                </div>
              ) : null}
              {/*
        Lazy overlays — only mount when the user actually opens them. The
        first ⌘K / ⌘P / ⌘F press triggers the dynamic import; subsequent opens
        re-use the already-loaded chunk. Fallback is `null` because these
        are full-screen modals and a loading spinner would flash worse
        than a 1-frame delay on the cold-open path.
      */}
              {newProjectOpen ? (
                <NewProjectDialog onClose={closeNewProject} onCreate={createProject} />
              ) : null}
              <NewArcDialog
                open={promoteSource !== null}
                onClose={hidePromoteArcDialog}
                projects={realProjects}
                promote={promoteSource}
              />
              {paletteMotion.present ? (
                <Suspense fallback={null}>
                  <CommandPalette
                    open={paletteOpen}
                    motionState={paletteMotion.motionState}
                    onMotionEnd={paletteMotion.onMotionEnd}
                    commands={paletteCommands}
                    initialScope={paletteScope}
                    onClose={() => hideCommandPalette()}
                    searchMessages={searchMessages}
                    fileSource={paletteFileContext?.source ?? null}
                    filesVisible={paletteLive?.filesVisible ?? false}
                    changedPaths={paletteChangedPaths}
                    loadFiles={loadPaletteFiles}
                    onFilePick={paletteFileContext?.onPick}
                    searchContents={searchWorkspaceContents}
                  />
                </Suspense>
              ) : null}
              <KeyboardCheatSheet open={cheatSheetOpen} onClose={() => hideKeyboardCheatSheet()} />
              {toastMotion.present && paintedToast ? (
                <div
                  className={`toast toast-${paintedToast.kind}`}
                  data-testid="toast"
                  data-motion-state={toastMotion.motionState}
                  role="status"
                  aria-hidden={toast === null ? true : undefined}
                  onAnimationEnd={toastMotion.onMotionEnd}
                >
                  <span className="toast-text">
                    {paintedToast.message}
                    {paintedToast.detail ? (
                      <span className="toast-detail">{paintedToast.detail}</span>
                    ) : null}
                  </span>
                  {paintedToast.action ? (
                    <button
                      type="button"
                      className="toast-action"
                      onClick={() => {
                        dismissToast();
                        paintedToast.action?.run();
                      }}
                    >
                      {paintedToast.action.label}
                    </button>
                  ) : null}
                  <button type="button" onClick={() => dismissToast()} aria-label="Dismiss">
                    ×
                  </button>
                </div>
              ) : null}
              <PerfOverlay />
              {detailsPopupWorkspace && detailsPopupSession ? (
                <DetailsPopup
                  approvals={snapshot.approvals}
                  chatFontSize={chatFontSize}
                  defaultToolCallsDisplay={toolCallsDisplay}
                  defaultToolCallGroupsExpanded={toolCallGroupsExpanded}
                  thinkingDisplay={thinkingDisplay}
                  onResolveApproval={resolveApproval}
                  onAttachToChat={detailsPopup?.attachToChat}
                  onCancelQueuedMessage={cancelQueuedMessage}
                  onClose={closeDetailsPopup}
                  onLoadSessionEvents={loadSessionEvents}
                  onSendQueuedMessageNow={sendQueuedMessageNow}
                  onMultitask={multitask}
                  onOpenSession={openSessionById}
                  onSendSessionInput={sendSessionInput}
                  onTerminateSession={terminateSession}
                  onClearSession={clearSession}
                  pendingMessages={snapshot.pendingMessages}
                  project={null}
                  session={detailsPopupSession}
                  workspace={detailsPopupWorkspace}
                />
              ) : null}
              {isSettingsOpen ? (
                <SettingsRail
                  active={settingsGroup}
                  onChange={(group) => showSettings(group)}
                  onOpenSection={(group, sectionId) => showSettings(group, sectionId)}
                  onBack={() => hideStandalonePage()}
                />
              ) : (
                <Sidebar
                  loadState={loadState}
                  onToggleWorkspacePinned={onToggleWorkspacePinnedRow}
                  onRenameWorkspace={onRenameWorkspaceRow}
                  onForkWorkspace={onForkWorkspaceRow}
                  onRemoveFromPriority={onRemoveFromPriorityRow}
                  onAddToPriority={onAddToPriorityRow}
                  onSnoozeWorkspace={onSnoozeRow}
                  onUnsnoozeWorkspace={onUnsnoozeRow}
                  onClearPriority={onClearPrioritySection}
                  onSetWorkspaceIcon={onSetWorkspaceIconRow}
                  onSyncNowWorkspace={onSyncNowWorkspaceRow}
                  showArcs={sidebarArcsVisible}
                  showArchived={sidebarArchivedVisible}
                  showTimestamps={sidebarTimestampsVisible}
                  showPriority={sidebarPriorityVisible}
                  onOpenLauncher={onOpenLauncherRow}
                  launcherSelected={
                    !standalonePageOpen &&
                    !isBrowserPageOpen &&
                    !isArcPageOpen &&
                    (isFullLauncherOpen || grid.rows.length === 0)
                  }
                  onAddProject={onAddProjectRow}
                  onNewSideChat={openSideChatLauncher}
                  onRemoveProject={onRemoveProjectRow}
                  onArchiveWorkspace={onArchiveWorkspaceRow}
                  onOpenInIde={onOpenInIdeRow}
                  onOpenInWindow={secondaryWindow ? undefined : onOpenInWindowRow}
                  onOpenProject={onOpenProjectRow}
                  onOpenWorkspaceChat={onOpenWorkspaceChatRow}
                  onOpenDecision={setNotifiedSessionId}
                  onOpenArc={onOpenArcRow}
                  onResizeMouseDown={onResizeMouseDown}
                  selectedProjectId={sidebarProject?.id ?? null}
                  selectedWorkspaceId={
                    isFullLauncherOpen || isBrowserPageOpen || isArcPageOpen || standalonePageOpen
                      ? null
                      : (selectedWorkspace?.id ?? null)
                  }
                  selectedArcId={isArcPageOpen && !standalonePageOpen ? selectedArcId : null}
                  browserSelected={isBrowserPageOpen && !standalonePageOpen}
                  scheduleSelected={isScheduledTasksOpen}
                  hackingSelected={isLedgerOpen}
                  onOpenBrowser={secondaryWindow ? undefined : onOpenBrowserRow}
                  onOpenClaudeArtifacts={
                    !secondaryWindow && sidebarClaudeArtifactsVisible
                      ? onOpenClaudeArtifacts
                      : undefined
                  }
                  snapshot={snapshot}
                  detectedIdes={detectedIdes}
                  defaultIde={defaultIde}
                />
              )}

              <section className="workspace" ref={workspaceRef}>
                {standalonePageOpen || isArcPageOpen ? (
                  <div className="standalone-page-fade scroll-fade" aria-hidden="true" />
                ) : null}
                <div
                  data-testid="work-scroll"
                  className={
                    standalonePageOpen
                      ? "work-scroll settings-scroll"
                      : isBrowserPageOpen
                        ? "work-scroll browser-scroll"
                        : isArcPageOpen
                          ? "work-scroll arc-scroll"
                          : isFullLauncherOpen || grid.rows.length === 0
                            ? "work-scroll launcher-scroll"
                            : "work-scroll session-scroll"
                  }
                >
                  {loadState === "error" ? (
                    <EmptyState message={loadError} onRetry={() => void loadDashboard()} />
                  ) : loadState === "loading" &&
                    grid.rows.length === 0 &&
                    !standalonePageOpen &&
                    !isBrowserPageOpen &&
                    !isArcPageOpen ? (
                    <SkeletonPane label="Loading workspace" />
                  ) : isSettingsOpen ? (
                    <Suspense fallback={<SkeletonPane label="Loading settings" />}>
                      <SettingsPanel
                        activeGroup={settingsGroup}
                        onGroupChange={(group) => showSettings(group)}
                        defaultModel={launchModel}
                        onDefaultModelChange={handleLaunchModelChange}
                        routing={routing}
                        onRoutingChange={setRouting}
                        defaultEffort={defaultEffort}
                        onDefaultEffortChange={handleDefaultEffortChange}
                        chatVerbosity={chatVerbosity}
                        onChatVerbosityChange={setChatVerbosity}
                        sidebarClaudeArtifactsVisible={sidebarClaudeArtifactsVisible}
                        onSidebarClaudeArtifactsVisibleChange={setSidebarClaudeArtifactsVisible}
                        sidebarArcsVisible={sidebarArcsVisible}
                        onSidebarArcsVisibleChange={setSidebarArcsVisible}
                        sidebarArchivedVisible={sidebarArchivedVisible}
                        onSidebarArchivedVisibleChange={setSidebarArchivedVisible}
                        sidebarPriorityVisible={sidebarPriorityVisible}
                        sidebarTimestampsVisible={sidebarTimestampsVisible}
                        onSidebarPriorityVisibleChange={setSidebarPriorityVisible}
                        onSidebarTimestampsVisibleChange={setSidebarTimestampsVisible}
                        windowTranslucent={windowTranslucent}
                        onWindowTranslucentChange={setWindowTranslucent}
                        windowTranslucency={windowTranslucency}
                        onWindowTranslucencyChange={setWindowTranslucency}
                        workspaceCardVisible={workspaceCardVisible}
                        onWorkspaceCardVisibleChange={setWorkspaceCardVisible}
                        developerToolsEnabled={developerToolsEnabled}
                        onDeveloperToolsEnabledChange={setDeveloperToolsEnabled}
                        contextIndicatorEnabled={contextIndicatorEnabled}
                        onContextIndicatorEnabledChange={setContextIndicatorEnabled}
                        prMilestoneCelebrationEnabled={prMilestoneCelebrationEnabled}
                        onPrMilestoneCelebrationEnabledChange={setPrMilestoneCelebrationEnabled}
                        chatWidth={chatWidth}
                        onChatWidthChange={setChatWidth}
                        reviewPanelSide={reviewPanelSide}
                        onReviewPanelSideChange={setReviewPanelSide}
                        fastModeEnabled={fastModeEnabled}
                        onFastModeEnabledChange={setFastModeEnabled}
                        turnChangesExpanded={turnChangesExpanded}
                        onTurnChangesExpandedChange={setTurnChangesExpanded}
                        goalEnabled={goalEnabled}
                        onGoalEnabledChange={setGoalEnabled}
                        goalMaxTurns={goalMaxTurns}
                        onGoalMaxTurnsChange={setGoalMaxTurns}
                        revertEnabled={revertEnabled}
                        onRevertEnabledChange={setRevertEnabled}
                        fontFamily={fontFamily}
                        onFontFamilyChange={setFontFamily}
                        fontSize={fontSize}
                        onFontSizeChange={setFontSize}
                        chatFontSize={chatFontSize}
                        onChatFontSizeChange={setChatFontSize}
                        fontHeaviness={fontHeaviness}
                        onFontHeavinessChange={setFontHeaviness}
                        inkStrength={inkStrength}
                        onInkStrengthChange={setInkStrength}
                        backgroundIntensity={backgroundIntensity}
                        onBackgroundIntensityChange={setBackgroundIntensity}
                        sidebarIntensity={sidebarIntensity}
                        onSidebarIntensityChange={setSidebarIntensity}
                        contrast={contrast}
                        onContrastChange={setContrast}
                        themeMode={themeMode}
                        onThemeModeChange={handleThemeModeChange}
                        browserThemeMode={browserThemeMode}
                        onBrowserThemeModeChange={setBrowserThemeMode}
                        accentId={accentId}
                        onAccentChange={handleAccentChange}
                        userBubbleTint={userBubbleTint}
                        onUserBubbleTintChange={(tint) => {
                          animateThemeChange();
                          setUserBubbleTint(tint);
                        }}
                        detectedIdes={detectedIdes}
                        defaultIde={defaultIde}
                        onDefaultIdeChange={setDefaultIde}
                        defaultAgentSaveError={defaultAgentSaveError}
                        isSavingDefaultAgent={isSavingDefaultAgent}
                        onRetryDefaultAgentSave={() =>
                          setDefaultAgentSaveAttempt((attempt) => attempt + 1)
                        }
                        permissionModes={permissionModes}
                        onPermissionModeChange={(provider, mode) =>
                          setPermissionModes((current) => ({ ...current, [provider]: mode }))
                        }
                        newSessionMode={newSessionMode}
                        onNewSessionModeChange={setNewSessionMode}
                        followUpDelivery={followUpDelivery}
                        onFollowUpDeliveryChange={setFollowUpDelivery}
                        randomSessionIconEnabled={randomSessionIconEnabled}
                        onRandomSessionIconEnabledChange={setRandomSessionIconEnabled}
                        desktopNotificationsEnabled={desktopNotificationsEnabled}
                        onDesktopNotificationsEnabledChange={setDesktopNotificationsEnabled}
                        keepAwakeEnabled={keepAwakeEnabled}
                        onKeepAwakeEnabledChange={setKeepAwakeEnabled}
                        projects={realProjects}
                        onProjectUpdated={handleProjectUpdated}
                        navigationTarget={settingsNavigation}
                        onOpenUsage={showUsagePage}
                      />
                    </Suspense>
                  ) : isScheduledTasksOpen ? (
                    <Suspense fallback={<SkeletonPane label="Loading scheduled tasks" />}>
                      <ScheduledTasksPanel
                        projects={realProjects}
                        onOpenSession={openSessionById}
                      />
                    </Suspense>
                  ) : isLedgerOpen ? (
                    <>
                      <div
                        className={isUsageOpen ? undefined : "ledger-page-parked"}
                        aria-hidden={!isUsageOpen}
                      >
                        <Suspense
                          fallback={isUsageOpen ? <SkeletonPane label="Loading usage" /> : null}
                        >
                          <UsagePanel visible={isUsageOpen} />
                        </Suspense>
                      </div>
                      <div
                        className={isActivityOpen ? undefined : "ledger-page-parked"}
                        aria-hidden={!isActivityOpen}
                      >
                        <Suspense
                          fallback={
                            isActivityOpen ? <SkeletonPane label="Loading activity" /> : null
                          }
                        >
                          <ActivityPanel visible={isActivityOpen} />
                        </Suspense>
                      </div>
                    </>
                  ) : isBrowserPageOpen ? (
                    <Suspense fallback={<SkeletonPane label="Loading browser" />}>
                      <BrowserPage onClose={() => setIsBrowserPageOpen(false)} />
                    </Suspense>
                  ) : isArcPageOpen && selectedArcId ? (
                    <Suspense fallback={<SkeletonPane label="Loading arc" />}>
                      <ArcPage
                        arcId={selectedArcId}
                        snapshot={snapshot}
                        projects={realProjects}
                        onOpenSession={openSessionById}
                        onClose={hideArcPage}
                      />
                    </Suspense>
                  ) : isFullLauncherOpen ? (
                    renderLaunchSurface(launcherProject)
                  ) : grid.rows.length > 0 ? (
                    <SessionMultiGrid
                      chatFontSize={chatFontSize}
                      grid={grid}
                      approvals={snapshot.approvals}
                      checks={snapshot.checks}
                      projectsById={projectsById}
                      workspacesById={workspacesById}
                      sessionsById={sessionsById}
                      multitasksByParent={multitasksByParent}
                      defaultToolCallsDisplay={toolCallsDisplay}
                      defaultToolCallGroupsExpanded={toolCallGroupsExpanded}
                      thinkingDisplay={thinkingDisplay}
                      defaultTurnChangesExpanded={turnChangesExpanded}
                      defaultFollowUpDelivery={followUpDelivery}
                      goalEnabled={goalEnabled}
                      goalMaxTurns={goalMaxTurns}
                      revertEnabled={revertEnabled}
                      fastModeEnabled={fastModeEnabled}
                      workspaceCardVisible={workspaceCardVisible}
                      onWorkspaceCardVisibleChange={setWorkspaceCardVisible}
                      contextIndicatorEnabled={contextIndicatorEnabled}
                      rightPanelToggleSignal={rightPanelToggleSignal}
                      debugLogToggleSignal={debugLogToggleSignal}
                      maxColumnsPerRow={maxGridColumnsPerRow}
                      renderLauncher={renderEmbeddedLaunchSurface}
                      dragSourceWorkspaceId={draggingWorkspaceId}
                      onFocusPane={focusPane}
                      onClosePane={closePane}
                      onDropWorkspace={handleDropWorkspace}
                      onFastModeEnabledChange={setFastModeEnabled}
                      onLoadSessionEvents={loadSessionEvents}
                      onLoadAgentEvents={loadAgentEvents}
                      onNewSession={openNewSessionPaneInGrid}
                      sideChat={{
                        launch: (prompt, options) =>
                          launchSideChat(prompt, { ...options, background: true }),
                        selectedModel: launchModel,
                        onModelChange: handleLaunchModelChange,
                        autoRouting: autoRoutingEnabled,
                        fastModeEnabled,
                        onFastModeEnabledChange: setFastModeEnabled,
                        sessionsById,
                        workspacesById,
                        pendingMessages: snapshot.pendingMessages,
                        chatFontSize,
                        defaultToolCallsDisplay: toolCallsDisplay,
                        defaultToolCallGroupsExpanded: toolCallGroupsExpanded,
                        thinkingDisplay,
                        onLoadSessionEvents: loadSessionEvents,
                        onCancelQueuedMessage: cancelQueuedMessage,
                        onClearSession: clearSession,
                        onOpenFullChat: openSessionById,
                        onSendQueuedMessageNow: sendQueuedMessageNow,
                        onSendSessionInput: sendSessionInput,
                        onTerminateSession: (sessionId, options) =>
                          terminateSession(sessionId, {
                            ...options,
                            restoreLauncherOnEarlyStop: false,
                          }),
                      }}
                      onOpenSideChat={async (seedPrompt) => {
                        await launchSideChat(seedPrompt);
                      }}
                      onOpenSession={openSessionById}
                      onOpenDetails={launchDetailsPopup}
                      defaultIde={defaultIde}
                      detectedIdes={detectedIdes}
                      onOpenWorkspaceInIde={onOpenWorkspaceInIdePane}
                      onWorkspaceMinWidthChange={setSessionGridRequiredWorkspaceMinWidth}
                      onResolveApproval={resolveApproval}
                      onSendSessionInput={sendSessionInput}
                      onCancelQueuedMessage={cancelQueuedMessage}
                      onSendQueuedMessageNow={sendQueuedMessageNow}
                      onMultitask={multitask}
                      pendingMessages={snapshot.pendingMessages}
                      onTerminateSession={terminateSession}
                      onClearSession={clearSession}
                      onForkSession={forkSession}
                      onRunCheck={runCheck}
                      registerPaletteFileContext={setPaletteFileContext}
                    />
                  ) : (
                    renderLaunchSurface(launcherProject)
                  )}
                </div>
                {showWorkspaceDropTarget ? (
                  <div
                    ref={workspaceDropOverlayRef}
                    className="workspace-drop-overlay"
                    aria-hidden="true"
                    onDragOver={handleWorkspaceSurfaceDragOver}
                    onDragLeave={handleWorkspaceSurfaceDragLeave}
                    onDrop={handleWorkspaceSurfaceDrop}
                  >
                    {isWorkspaceDropPreviewVisible ? (
                      <div className="workspace-drop-zone" data-hovered="true" />
                    ) : null}
                  </div>
                ) : null}
              </section>
            </main>
          </SessionTimelineProvider>
        </ClaudeArtifactsContext.Provider>
      </DeveloperToolsContext.Provider>
    </PrMilestoneCelebrationContext.Provider>
  );
}
