import {
  ArrowRight,
  Bot,
  Cloud,
  Folder,
  FolderGit2,
  FolderTree,
  GitBranch,
  History,
  MessageCircle,
  Monitor,
  MoreHorizontal,
  Paperclip,
  Play,
  PlugZap,
  Plus,
  Target,
  X,
} from "lucide-react";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type JSX,
} from "react";
import { createPortal } from "react-dom";
import {
  browserActions,
  projectActions,
  providerActions,
  workspaceActions,
} from "../data/bridgeActions.js";
import { useBridgeQuery } from "../data/useBridgeQuery.js";
import {
  SCRATCH_PROJECT_ID,
  type AgentMode,
  type ComposerAttachment,
  type ProjectCheck,
  type ProjectCheckOutcome,
  type ProjectCheckout,
  type ProjectSummary,
  type WorkspaceSummary,
} from "../../shared/types.js";
import type { LaunchCheckout } from "../lib/launchCheckout.js";
import { PROVIDER_DISPLAY_NAMES } from "../../shared/providerModels.js";
import {
  cloudProviderName,
  isHostedCloudProvider,
  type HostedCloudProvider,
} from "../../shared/cloudProviders.js";
import { attachmentProtocolUrl } from "../../shared/attachmentProtocol.js";
import { errorMessage } from "../../shared/error.js";
import { showErrorToast, showToast } from "../state/toast.js";
import { appendReferencesToPrompt, imageAttachmentReference } from "../lib/composerAttachments.js";
import { useBackgroundSendShortcut } from "../hooks/useBackgroundSendShortcut.js";
import { useWindowSnapshotAttach } from "../hooks/useWindowSnapshotAttach.js";
import { windowSnapshotLabel } from "../lib/windowSnapshotInbox.js";
import {
  clearDraft,
  launcherDraftKey,
  readDraft,
  restoreDraft,
  subscribeDraftRestore,
} from "../lib/composerDrafts.js";
import { restoreDraftAttachments, restoreDraftText } from "../lib/draftRestore.js";
import { formatChord, matchesChord } from "../lib/shortcutChord.js";
import { repoNameFromPath, titleFromPrompt } from "../lib/projects.js";
import { parseGoalCommand } from "../lib/goalCommand.js";
import type { PaletteSurfaceContext, PaletteSurfaceLive } from "../lib/paletteSearch.js";
import { useProviderAvailability } from "../hooks/useProviderAvailability.js";
import { useComposerAttachments } from "../hooks/useComposerAttachments.js";
import { useComposerDraft } from "../hooks/useComposerDraft.js";
import { useDismissOnOutsideOrEscape } from "../hooks/useDismissOnOutsideOrEscape.js";
import { useFileAutocomplete } from "../hooks/useFileAutocomplete.js";
import { NO_PROJECT_CHECK, useProjectCheck } from "../hooks/useProjectCheck.js";
import { useProjectCheckoutTerminal } from "../hooks/useProjectCheckoutTerminal.js";
import { projectFileSource, type ProjectTarget } from "../lib/projectTarget.js";
import { useReviewState, type ReviewSource } from "../hooks/useReviewState.js";
import {
  PICKER_MENU_EDGE_PADDING_PX,
  PICKER_MENU_MAX_HEIGHT_PX,
  useAnchoredPopover,
} from "../hooks/useAnchoredPopover.js";
import { useSlashAutocomplete } from "../hooks/useSlashAutocomplete.js";
import { useTypeToFilter } from "../hooks/useTypeToFilter.js";
import { LAUNCHER_TITLE, SIDE_CHAT_PLACEHOLDER, SIDE_CHAT_TITLE } from "../lib/launcherTitle.js";
import type { FontSize } from "../lib/fonts.js";
import {
  persistLaunchProjectId,
  sortProjectsByLaunchRecency,
} from "../lib/launchProjectPreference.js";
import { preferredLaunchModel, type ModelPickerSelection } from "../lib/models.js";
import {
  LAUNCHER_MODE_LABELS,
  cycleLauncherMode,
  launcherModeTitle,
  type LauncherMode,
} from "../lib/agentMode.js";
import { isMcpCommand, type ComposerCommand } from "../lib/composerCommands.js";
import {
  readStoredWorkspaceMode,
  toggleWorkspaceMode,
  writeWorkspaceMode,
  type WorkspaceMode,
} from "../lib/workspaceMode.js";
import { LaunchFolderPicker } from "./LaunchFolderPicker.js";
import { useLaunchFolder } from "../hooks/useLaunchFolder.js";
import { isRemoteEnvironment } from "../../shared/remoteProtocol.js";
import { hostedHistory, hostedKey } from "../lib/hostedTasks.js";
import { CloudTaskDialog } from "./CloudTaskDialog.js";
import { ProjectCheckDialog } from "./ProjectCheckDialog.js";
import { ConnectionDialog } from "./ConnectionDialog.js";
import { PickerFilterRow } from "./PickerFilterRow.js";
import { PickerLead } from "./PickerLead.js";
import { collapseHome } from "../lib/pathDisplay.js";
import { importChunk } from "../lib/importChunk.js";
import { LaunchModelSelector } from "./ModelSelector.js";
import { Mascot, type MascotMood } from "./Mascot.js";
import { ComposerEditor } from "./ComposerEditor.js";
import { ComposerUsageSlot } from "./ComposerUsageSlot.js";
import type { ComposerField } from "./composerEditor/composerField.js";
import { chatChipEnvironmentFor } from "../lib/chatChipEnvironment.js";
import { openChat, useChatDirectory } from "../state/chatDirectory.js";
// ReviewPanel pulls in shiki + diff utilities — heavy and only needed when
// the right-side review pane is open. Lazy-mounted (ralph B4) so the
// launcher's first paint doesn't ship the highlighter.
const ReviewPanel = lazy(() =>
  importChunk(async () => ({ default: (await import("./ReviewPanel.js")).ReviewPanel }), "review"),
);
import { FilePopover } from "./FilePopover.js";
import { ImageLightbox } from "./ImageLightbox.js";
import { SkeletonPane } from "./SkeletonPane.js";
import { SlashCommandMenu } from "./SlashCommandMenu.js";
import { useInteractionShown, useOpenInteraction } from "../lib/interactionTimings.js";
// WelcomePane only renders on a fresh install (no projects) — lazy-mounted
// (ralph B2) so its provider-discovery code path doesn't ship in the main
// launcher bundle for the common case.
const WelcomePane = lazy(() =>
  importChunk(async () => ({ default: (await import("./WelcomePane.js")).WelcomePane }), "welcome"),
);

// Reuse the same illustration across prompt edits and mascot expressions.
const launcherContours = (
  <svg className="launcher-contours" aria-hidden="true" viewBox="0 0 404 148" fill="none">
    <circle className="launcher-sun" cx="223" cy="69" r="59" />
    <g stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
      <path d="M92 49q6 -2 10 3q4 -6 11 -6M114 32q4 -1 8 2q3 -4 8 -4" />
    </g>
    <g stroke="currentColor" strokeWidth=".9">
      {Array.from({ length: 14 }, (_, i) => (
        <path
          key={i}
          d={`M0 ${108 + i * 2} C60 ${110 + i * 1.8} 86 ${38 + i * 5} 150 ${77 + i * 3.7} S225 ${114 + i * 2} 268 ${71 + i * 3} S339 ${91 + i * 2} 404 ${82 + i * 3}`}
        />
      ))}
    </g>
  </svg>
);

// The fox dozes off after a long untouched stretch and wakes on the first
// keystroke, click, or focus inside the surface. Ten pets in a row — each
// within PET_STREAK_GAP_MS of the last — earn the sunglasses.
const DOZE_AFTER_MS = 90_000;
const PET_STREAK_GAP_MS = 3_000;
const PETS_FOR_SHADES = 10;

/** The chat a launch started, so a switch Project check made can be undone. */
export interface LaunchedChat {
  sessionId: string;
  workspaceId: string;
}

/** Everything a launch needs, held while Project check's dialog is open. */
interface PendingLaunch {
  prompt: string;
  model: ModelPickerSelection;
  workspaceMode: WorkspaceMode;
  /** The mode the user chose. `workspaceMode` is forced to "current" for a
   *  non-git folder, which a launch moved to another project leaves behind. */
  chosenWorkspaceMode: WorkspaceMode;
  attachments: ComposerAttachment[] | undefined;
  goalCondition: string | undefined;
  /** The branch picked when the prompt was sent, not whatever is picked when the
   *  launch gets to run: Project check's dialog, a background send and an Undo
   *  all launch later than they were asked for. */
  checkout: LaunchCheckout | undefined;
  projectFolderId: string | undefined;
}

function isOptionButtonTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button.project-picker-item") !== null;
}

export function LaunchSurface({
  autoRouting = false,
  claimsBrowserRequests = false,
  isFocused = true,
  fastModeEnabled = false,
  goalEnabled = true,
  hasRunningSession = false,
  chatFontSize,
  model,
  onAddProject,
  onBranchSwitch,
  onFastModeEnabledChange,
  onLaunchTask,
  onLaunchSideChat,
  onModelChange,
  onSelectProject,
  onSideChatModeChange,
  project,
  projects,
  resetSignal,
  rightPanelToggleSignal,
  registerPaletteFileContext,
  sideChatMode = false,
  workspaces = [],
  onCheckoutWorkspaceCreated,
  onLaunchFolderChange,
}: {
  /** Offer the Auto rows in the model picker (a routing key is saved). */
  autoRouting?: boolean;
  /** True when this launcher is the only surface on screen, so chat links and
   *  the actions menu have nowhere else to open the browser. False for a
   *  launcher cell sharing the grid with session panes. */
  claimsBrowserRequests?: boolean;
  isFocused?: boolean;
  fastModeEnabled?: boolean;
  goalEnabled?: boolean;
  /** True while an agent is running in this launcher's project. The hero fox
   *  stays awake rather than dozing. */
  hasRunningSession?: boolean;
  /** Settings → Appearance: keep the launcher's composer on the agent-window scale. */
  chatFontSize?: FontSize;
  model: ModelPickerSelection;
  onAddProject: () => void;
  onBranchSwitch: (updated: ProjectSummary) => void;
  onFastModeEnabledChange?: (enabled: boolean) => void;
  /** `projectId` overrides the launcher's project: Project check's pick. */
  onLaunchTask: (
    prompt: string,
    model: ModelPickerSelection,
    agentMode: AgentMode,
    workspaceMode: WorkspaceMode,
    attachments: ComposerAttachment[] | undefined,
    goalCondition: string | undefined,
    projectId: string | undefined,
    /** Start the chat without moving to it. */
    background: boolean | undefined,
    /** The branch picked in the launcher. Nothing is checked out until this launch runs. */
    checkout: LaunchCheckout | undefined,
    projectFolderId: string | undefined,
  ) => Promise<LaunchedChat | void>;
  onLaunchSideChat?: (
    prompt: string,
    model: ModelPickerSelection,
    agentMode: AgentMode,
    attachments?: ComposerAttachment[],
    goalCondition?: string,
    background?: boolean,
  ) => Promise<LaunchedChat | void>;
  onModelChange: (model: ModelPickerSelection) => void;
  onSelectProject: (id: string) => void;
  onSideChatModeChange?: (active: boolean) => void;
  project: ProjectSummary | null;
  projects: ProjectSummary[];
  resetSignal?: number;
  rightPanelToggleSignal?: number;
  registerPaletteFileContext?: (context: PaletteSurfaceContext | null) => void;
  sideChatMode?: boolean;
  /** Workspaces from the dashboard snapshot — used to resolve the checkout
   *  row that backs the launcher's Terminal tab. */
  workspaces?: readonly WorkspaceSummary[];
  onCheckoutWorkspaceCreated?: (workspace: WorkspaceSummary) => void;
  /** The focused launcher's hand-picked secondary folder, or null, so the
   *  app-wide terminal toggle opens that folder's checkout. */
  onLaunchFolderChange?: (folder: ProjectTarget | null) => void;
}): JSX.Element {
  const isFocusedRef = useRef(isFocused);
  isFocusedRef.current = isFocused;
  // Side chat is the repo-less flavor of this surface: same composer and
  // model picker, but no project, branch, worktree, or review chrome. The
  // selected project stays untouched behind the mode so switching back is
  // instant; every repo-coupled hook below reads `activeProject` instead of
  // `project` so chat mode disables them without unmounting the surface.
  const chatMode = sideChatMode && onLaunchSideChat !== undefined;
  const [cloudSelected, setCloudSelected] = useState(false);
  // An Auto pick's provider is only the router's fallback, not a cloud target.
  const cloudProvider =
    !model.autoTier && isHostedCloudProvider(model.provider) ? model.provider : null;
  const cloudMode = cloudSelected && !chatMode && cloudProvider !== null;
  useEffect(() => {
    if (chatMode || model.autoTier || !isHostedCloudProvider(model.provider))
      setCloudSelected(false);
  }, [chatMode, model.autoTier, model.provider]);
  const [cloudDraft, setCloudDraft] = useState<{
    projectId: string;
    projectFolderId: string | undefined;
    provider: HostedCloudProvider;
    brief: string;
  } | null>(null);
  const launchFolder = useLaunchFolder(chatMode ? null : project);
  const activeProject = chatMode ? null : launchFolder.project;
  const selectedFolderId = launchFolder.projectFolderId;
  const hostedProject = !chatMode && !cloudDraft ? project?.id : undefined;
  const showHostedTasks = useMemo(
    () =>
      hostedProject &&
      !isRemoteEnvironment() &&
      hostedHistory(hostedKey({ projectId: hostedProject, projectFolderId: selectedFolderId }))
        ?.length,
    [hostedProject, selectedFolderId],
  );
  const selectedFolderIsPrimary = launchFolder.folder?.isPrimary;
  const updateLaunchProject = launchFolder.updateProject;
  const canUseGit = launchFolder.isGit;
  const showFolderPicker =
    launchFolder.folders.length > 1 || (!launchFolder.folder && launchFolder.folders.length > 0);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  // The branch picked for the next launch. Picking checks nothing out: this is
  // held here and sent with the launch. It belongs to the project it was picked
  // in, so another project shows its own current branch again.
  const [pickedCheckout, setPickedCheckout] = useState<LaunchCheckout | null>(null);
  const checkout =
    pickedCheckout?.projectId === activeProject?.id &&
    pickedCheckout?.projectFolderId === selectedFolderId
      ? pickedCheckout
      : null;

  // The unsent prompt and its screenshots belong to the project they will be
  // launched in, not to the mounted launcher: a grid cell that retargets its
  // repo remounts, and the full launcher outlives an app restart. Side-chat
  // drafts get their own stable key under the hidden scratch project.
  const draftKey = chatMode
    ? launcherDraftKey(SCRATCH_PROJECT_ID)
    : project
      ? launcherDraftKey(project.id)
      : null;
  const [status, setStatus] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const promptInputRef = useRef<ComposerField | null>(null);
  // Picking another project from the context picker is how the user aims a
  // prompt they are still writing, so the text follows the pick. Switching
  // to Chat uses the same carry so the draft survives the retarget.
  const [prompt, setPrompt, promptCarriedOnRetarget] = useComposerDraft(draftKey, {
    carryTextOnRetarget: true,
    persist: !isSubmitting,
  });
  const {
    pendingAttachments,
    pendingAttachmentPreviews,
    isDraggingFiles,
    attachmentInputRef,
    removePendingAttachment,
    onComposerDragEnter,
    onComposerDragOver,
    onComposerDragLeave,
    onComposerDrop,
    onComposerPaste,
    onAttachmentInputChange,
    openFilePicker,
    clearAttachments,
    restoreAttachments,
    attachSavedAttachment,
    attachmentLabels,
  } = useComposerAttachments({
    draftKey,
    // Where dropped files become relative references: the checkout the chat
    // will run in, which is the picked one when a branch was picked.
    workspacePath: checkout?.path ?? activeProject?.repoPath ?? null,
    setInput: setPrompt,
    fieldRef: promptInputRef,
    carriedOnRetarget: promptCarriedOnRetarget,
    persist: !isSubmitting,
  });
  // A window capture goes to the draft the user is composing: this launcher is
  // the focused surface and has a draft to attach to. Cloud tasks take text only.
  useWindowSnapshotAttach(
    isFocused && draftKey !== null && !isSubmitting && !cloudMode,
    (snapshot) => {
      attachSavedAttachment(snapshot.attachment, windowSnapshotLabel(snapshot));
      promptInputRef.current?.focus();
    },
  );
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(readStoredWorkspaceMode);
  const effectiveWorkspaceMode = canUseGit ? workspaceMode : "current";
  // Picking a project for this draft is a stronger signal than the launcher's
  // remembered default: Project check may still ask, but never switches away.
  const [projectPickedByHand, setProjectPickedByHand] = useState(false);
  const [projectCheckDraft, setProjectCheckDraft] = useState<{
    check: ProjectCheck;
    launch: PendingLaunch;
  } | null>(null);
  const projectCheckEnabled =
    autoRouting && !chatMode && !cloudMode && project !== null && projects.length >= 2;
  const checkProjectBeforeLaunch = useProjectCheck({
    enabled: projectCheckEnabled,
    projectId: project?.id ?? null,
    prompt,
    pickedByHand: projectPickedByHand,
  });
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [checkouts, setCheckouts] = useState<ProjectCheckout[]>([]);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [effortPickerOpen, setEffortPickerOpen] = useState(false);
  const [compactContextOpen, setCompactContextOpen] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const compactContextRef = useRef<HTMLDivElement | null>(null);

  // Provider discovery for the model picker. Non-blocking: fires after mount
  // (cached in Rust, so the cold-launch path pays nothing extra) and the picker
  // stays optimistic — every model enabled — until it resolves. Used to disable
  // uninstalled providers and annotate ones that need login.
  const { availability: providerAvailability, discovered: discoveredProviders } =
    useProviderAvailability();

  // If the pre-filled selection points at a provider that isn't usable — CLI
  // not installed, or installed but not logged in — steer to the highest-
  // priority usable provider's default (Claude → Codex → Cursor → OpenCode,
  // else OpenCode's default) so the composer isn't stuck on an unlaunchable pick.
  // Skip an empty discovery result: that is "we learned nothing", not "nothing
  // is installed", and must not overwrite the factory seed. Runs once when
  // discovery resolves; picks the user makes afterwards are never overridden.
  const providerSteeringDone = useRef(false);
  const surfaceReady = chatMode || project !== null;
  useEffect(() => {
    if (
      !surfaceReady ||
      !discoveredProviders ||
      discoveredProviders.length === 0 ||
      providerSteeringDone.current
    ) {
      return;
    }
    providerSteeringDone.current = true;
    // An Auto row's provider is the router's transport placeholder, not a
    // model the user picked. Steering it onto a manual model would pin the
    // launcher off Router whenever Claude is the one CLI that is missing.
    if (model.autoTier) return;
    const current = discoveredProviders.find((entry) => entry.provider === model.provider);
    if (current?.installed && current.authenticated !== false) return;
    const preferred = preferredLaunchModel(discoveredProviders);
    if (preferred.provider === model.provider && preferred.modelId === model.modelId) return;
    onModelChange(preferred);
  }, [
    surfaceReady,
    discoveredProviders,
    model.autoTier,
    model.provider,
    model.modelId,
    onModelChange,
  ]);

  // Changes + Files panel against the selected project's main checkout. Lets
  // the user inspect and edit files before starting a session. Cmd/Ctrl+B
  // toggles it (same shortcut as inside a session); no menu icon today, just
  // the keyboard shortcut.
  const launchTarget = useMemo<ProjectTarget | null>(
    () =>
      activeProject ? { project: activeProject, projectFolderId: selectedFolderId ?? null } : null,
    [activeProject, selectedFolderId],
  );
  const reviewSource = useMemo<ReviewSource | null>(
    () => (launchTarget ? { kind: "project", ...launchTarget } : null),
    [launchTarget],
  );
  const onWorkspaceCreated = useCallback(
    (workspace: WorkspaceSummary): void => {
      onCheckoutWorkspaceCreated?.(workspace);
    },
    [onCheckoutWorkspaceCreated],
  );
  useEffect(() => {
    if (!isFocused || !onLaunchFolderChange) return undefined;
    onLaunchFolderChange(
      activeProject && selectedFolderId && selectedFolderIsPrimary === false
        ? { project: activeProject, projectFolderId: selectedFolderId }
        : null,
    );
    return () => onLaunchFolderChange(null);
  }, [activeProject, isFocused, onLaunchFolderChange, selectedFolderId, selectedFolderIsPrimary]);
  const { terminalWorkspaceId, ensureCheckoutWorkspace } = useProjectCheckoutTerminal(
    launchTarget,
    workspaces,
    onWorkspaceCreated,
  );
  const reviewState = useReviewState(reviewSource, {
    claimsBrowserRequests,
    terminalWorkspaceId,
  });
  const reviewOpenPanelInFilesMode = reviewState.openPanelInFilesMode;
  const reviewOpenInFilesView = reviewState.openInFilesView;
  const reviewClosePanel = reviewState.closePanel;
  const reviewIsPanelOpen = reviewState.isPanelOpen;
  const [isReviewExpanded, setIsReviewExpanded] = useState(false);
  useEffect(() => {
    if (!reviewIsPanelOpen) setIsReviewExpanded(false);
  }, [reviewIsPanelOpen]);
  const reviewModes = reviewState.layout.modes;
  const reviewClosePane = reviewState.closePane;
  const reviewOpenBrowser = reviewState.openBrowser;
  const lastResetSignal = useRef(resetSignal);
  const lastRightPanelToggleSignal = useRef(rightPanelToggleSignal);

  useEffect(() => {
    if (!reviewState.isPanelOpen || !activeProject) return;
    void ensureCheckoutWorkspace();
  }, [activeProject, ensureCheckoutWorkspace, reviewState.isPanelOpen]);

  // ⌘G, shared with the palette row that names it.
  const toggleFilesPane = useCallback((): void => {
    if (reviewIsPanelOpen && reviewModes.includes("files")) {
      reviewClosePane(reviewModes[0] === "files" ? 0 : 1);
    } else {
      reviewOpenPanelInFilesMode();
    }
  }, [reviewClosePane, reviewIsPanelOpen, reviewModes, reviewOpenPanelInFilesMode]);

  // What the palette reads about this launcher when it opens, rebuilt each
  // render so the read is current without re-registering.
  const paletteLiveRef = useRef<() => PaletteSurfaceLive>(() => ({
    filesVisible: false,
    changedPaths: [],
    actions: [],
  }));
  paletteLiveRef.current = (): PaletteSurfaceLive => ({
    filesVisible:
      reviewIsPanelOpen && (reviewModes.includes("files") || reviewModes.includes("changes")),
    changedPaths: reviewState.files.map((file) => file.path),
    actions: [
      {
        id: "pane:toggle-files",
        label: "Toggle files",
        subtitle: "Browse this checkout",
        group: "Actions",
        icon: FolderTree,
        shortcut: "⌘G",
        keywords: ["file tree", "explorer"],
        run: toggleFilesPane,
      },
    ],
  });
  const readPaletteLive = useCallback((): PaletteSurfaceLive => paletteLiveRef.current(), []);

  // Register this surface's file source + pick handler with App so the
  // command palette can surface project files in its Files group. Cleared
  // on unmount or when no project is selected.
  useEffect(() => {
    if (!registerPaletteFileContext) return undefined;
    if (!activeProject) {
      registerPaletteFileContext(null);
      return () => registerPaletteFileContext(null);
    }
    registerPaletteFileContext({
      source: projectFileSource({
        project: activeProject,
        projectFolderId: selectedFolderId ?? null,
      }),
      onPick: reviewOpenInFilesView,
      readLive: readPaletteLive,
    });
    return () => registerPaletteFileContext(null);
  }, [
    activeProject,
    selectedFolderId,
    registerPaletteFileContext,
    reviewOpenInFilesView,
    readPaletteLive,
  ]);
  const toggleReviewPanel = useCallback((): void => {
    if (reviewIsPanelOpen) {
      reviewClosePanel();
    } else {
      reviewOpenPanelInFilesMode();
    }
  }, [reviewClosePanel, reviewIsPanelOpen, reviewOpenPanelInFilesMode]);

  useEffect(() => {
    if (!activeProject) return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "b") {
        event.preventDefault();
        toggleReviewPanel();
        return;
      }
      if (key === "g") {
        event.preventDefault();
        toggleFilesPane();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [activeProject, toggleFilesPane, toggleReviewPanel]);

  // ⌘⇧M, ⌘⇧E and ⌘⇧R open the model, effort and folder pickers and ⌘⇧I
  // toggles the browser. Only the focused launcher answers, and the folder
  // picker exists only on the task launcher: a side chat has no project to
  // switch.
  const supportsEffort = model.reasoningEffort != null && !model.autoTier;
  useEffect(() => {
    if (!isFocused) return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return;
      if (event.isComposing || event.repeat) return;
      const key = event.key.toLowerCase();
      if (key === "m" && !cloudMode) {
        event.preventDefault();
        setProjectPickerOpen(false);
        setBranchPickerOpen(false);
        setEffortPickerOpen(false);
        setModelPickerOpen((open) => !open);
        return;
      }
      if (key === "e" && supportsEffort && !cloudMode) {
        event.preventDefault();
        setProjectPickerOpen(false);
        setBranchPickerOpen(false);
        setModelPickerOpen(false);
        setEffortPickerOpen((open) => !open);
        return;
      }
      if (key === "r" && !chatMode) {
        event.preventDefault();
        setBranchPickerOpen(false);
        setModelPickerOpen(false);
        setEffortPickerOpen(false);
        // Narrow, the folder chip folds behind the "…" and its list only
        // shows inside the open compact panel, so unfold first.
        const compactTrigger = compactContextRef.current?.querySelector<HTMLElement>(
          ".composer-compact-context-trigger",
        );
        if (compactTrigger?.offsetParent) setCompactContextOpen(true);
        setProjectPickerOpen((open) => !open);
        return;
      }
      if (key === "i" && browserActions()) {
        event.preventDefault();
        if (reviewIsPanelOpen && reviewModes.includes("browser")) {
          reviewClosePane(reviewModes[0] === "browser" ? 0 : 1);
        } else {
          reviewOpenBrowser();
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    chatMode,
    cloudMode,
    isFocused,
    reviewClosePane,
    reviewIsPanelOpen,
    reviewModes,
    reviewOpenBrowser,
    supportsEffort,
  ]);

  useEffect(() => {
    if (resetSignal === lastResetSignal.current) return;
    lastResetSignal.current = resetSignal;
    setCloudSelected(false);
    setProjectPickedByHand(false);
    reviewClosePanel();
    if (draftKey) setPrompt(readDraft(draftKey).text);
  }, [draftKey, resetSignal, reviewClosePanel, setPrompt]);

  useEffect(() => {
    if (rightPanelToggleSignal === lastRightPanelToggleSignal.current) return;
    lastRightPanelToggleSignal.current = rightPanelToggleSignal;
    if (!activeProject) return;
    toggleReviewPanel();
  }, [activeProject, rightPanelToggleSignal, toggleReviewPanel]);

  useEffect(() => {
    if (!isFocused || !reviewIsPanelOpen) return undefined;
    const handler = (event: KeyboardEvent): void => {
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
      event.preventDefault();
      reviewClosePanel();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isFocused, reviewClosePanel, reviewIsPanelOpen]);

  // The launcher composer sits mid-viewport. A menu that only knows "open
  // downward, at most 440px" runs off the bottom of .work-scroll; the clipped
  // list's wheel then scrolls that ancestor. Stay below the chip — flipping
  // would put this menu above the composer while the model menu dropped the
  // other way — and cap to the room actually left. Stay in the anchor's
  // stacking context too: a body portal paints under the dismiss layer.
  const projectPopover = useAnchoredPopover({
    open: projectPickerOpen,
    placement: "bottom-start",
    flip: false,
    strategy: "absolute",
    capHeight: true,
    edgePadding: PICKER_MENU_EDGE_PADDING_PX,
    maxHeight: PICKER_MENU_MAX_HEIGHT_PX,
  });
  const branchPopover = useAnchoredPopover({
    open: branchPickerOpen,
    placement: "bottom-start",
    flip: false,
    strategy: "absolute",
    capHeight: true,
    edgePadding: PICKER_MENU_EDGE_PADDING_PX,
    maxHeight: PICKER_MENU_MAX_HEIGHT_PX,
  });
  const {
    setAnchor: setProjectAnchor,
    setPopover: setProjectPopover,
    anchorRef: projectAnchorRef,
    floatingStyles: projectFloatingStyles,
  } = projectPopover;
  const {
    setAnchor: setBranchAnchor,
    setPopover: setBranchPopover,
    anchorRef: branchAnchorRef,
    floatingStyles: branchFloatingStyles,
  } = branchPopover;
  useDismissOnOutsideOrEscape(projectAnchorRef, projectPickerOpen, () =>
    setProjectPickerOpen(false),
  );
  useDismissOnOutsideOrEscape(branchAnchorRef, branchPickerOpen, () => setBranchPickerOpen(false));
  useOpenInteraction("picker.project", projectPickerOpen);
  useOpenInteraction("picker.branch", branchPickerOpen);
  useDismissOnOutsideOrEscape(compactContextRef, compactContextOpen, () =>
    setCompactContextOpen(false),
  );
  const anyContextPickerOpen =
    projectPickerOpen || folderPickerOpen || branchPickerOpen || modelPickerOpen;

  const closeContextPickers = useCallback((): void => {
    setFolderPickerOpen(false);
    setProjectPickerOpen(false);
    setBranchPickerOpen(false);
    setModelPickerOpen(false);
    setCompactContextOpen(false);
  }, []);

  const chatAvailable = Boolean(onLaunchSideChat && onSideChatModeChange);
  const launcherMode: LauncherMode = chatMode ? "chat" : "auto";
  const backgroundShortcut = useBackgroundSendShortcut();

  const toggleMode = useCallback((): void => {
    setCloudSelected(false);
    const next = cycleLauncherMode(launcherMode, chatAvailable);
    if (next === "chat") {
      closeContextPickers();
      onSideChatModeChange?.(true);
      return;
    }
    onSideChatModeChange?.(false);
  }, [chatAvailable, closeContextPickers, launcherMode, onSideChatModeChange]);

  const toggleWorkspace = useCallback((): void => {
    setWorkspaceMode((mode) => {
      const next = toggleWorkspaceMode(mode);
      writeWorkspaceMode(next);
      return next;
    });
  }, []);

  // The persisted current branch goes stale when the user checks out a
  // different branch outside Argmax (e.g. in a terminal). Re-read the repo's
  // live HEAD when the launcher mounts or the project changes so the branch
  // chip — and the shared workspace a launch forks from — track what's actually
  // checked out. Keyed on id + branch (not the whole project) so unrelated
  // dashboard deltas don't trigger a git shellout; only pushes an update when
  // the branch actually moved.
  const projectId = activeProject?.id ?? null;
  const knownBranch = activeProject?.currentBranch ?? null;
  // What the chip, the picker and the slash hint call the branch.
  const shownBranch = checkout?.branch ?? knownBranch;
  // A checkout other than the project's own: the chat runs there, not in the
  // project root the Files, Changes and Terminal panels show.
  const runsInLinkedCheckout =
    workspaceMode !== "worktree" && checkout?.path != null && !checkout.isMain;
  // Best-effort refresh; a transient git failure leaves the persisted branch in
  // place rather than surfacing an error on the launcher.
  useBridgeQuery({
    key: [
      "projects.refreshBranch",
      projectId,
      selectedFolderId,
      knownBranch,
      selectedFolderIsPrimary,
    ],
    enabled: Boolean(projectId) && canUseGit,
    read: async (api) => {
      const id = projectId ?? "";
      const updated = await api.projects.refreshBranch(id, selectedFolderId);
      // A secondary folder's refresh answers with the primary's summary, so its
      // branch is only known from the folder context.
      if (selectedFolderIsPrimary !== false) return { project: updated, secondary: false };
      const context = await api.projects.getFolderContext({
        projectId: id,
        projectFolderId: selectedFolderId,
      });
      return { project: context.project, secondary: true };
    },
    onData: ({ project, secondary }) => {
      if (project.currentBranch === knownBranch) return;
      if (secondary) updateLaunchProject(project);
      else onBranchSwitch(project);
    },
  });

  const branchPickerOptions = useBridgeQuery({
    key: ["projects.listBranches", projectId, selectedFolderId],
    enabled: false,
    read: (api) => {
      if (!activeProject) return undefined;
      return Promise.all([
        selectedFolderId
          ? api.projects.listBranches(activeProject.id, selectedFolderId)
          : api.projects.listBranches(activeProject.id),
        selectedFolderId
          ? api.projects.listCheckouts(activeProject.id, selectedFolderId)
          : api.projects.listCheckouts(activeProject.id),
      ]);
    },
    onData: ([list, checkoutList]) => {
      setBranches(list);
      setCheckouts(checkoutList);
      setBranchPickerOpen(true);
    },
    onError: (error) => {
      setBranchPickerOpen(false);
      showErrorToast(errorMessage(error) || "Could not load branches.");
    },
  });
  const { refetch: refetchBranchPickerOptions } = branchPickerOptions;
  const openBranchPicker = useCallback(async (): Promise<void> => {
    if (!activeProject || !canUseGit) return;
    setFolderPickerOpen(false);
    setProjectPickerOpen(false);
    setStatus(null);
    await refetchBranchPickerOptions();
  }, [activeProject, canUseGit, refetchBranchPickerOptions]);

  // Picking a branch changes nothing on disk. It is held in the launcher and
  // sent with the launch, which decides what to do with it: run in the checkout
  // that already has the branch, start a worktree from it, or (a branch no
  // checkout has, with Worktree off) check it out in the project root at that
  // point. Asking git to check out a branch another worktree holds fails, so
  // nothing here asks it to.
  const pickBranch = useCallback(
    (branch: string): void => {
      if (!activeProject) return;
      setBranchPickerOpen(false);
      setCompactContextOpen(false);
      const holder = checkouts.find((candidate) => candidate.branch === branch);
      setPickedCheckout({
        projectId: activeProject.id,
        projectFolderId: selectedFolderId,
        branch,
        path: holder?.path ?? null,
        isMain: !!holder?.isMain,
      });
    },
    [activeProject, checkouts, selectedFolderId],
  );
  // Typing into an open picker filters it through useTypeToFilter. The lists take
  // focus while open, so characters land here instead of in the prompt behind.
  const projectListRef = useRef<HTMLUListElement | null>(null);
  const branchListRef = useRef<HTMLUListElement | null>(null);
  // One node is both the positioned menu and the list useTypeToFilter focuses.
  // A fresh inline ref would detach and reattach every render.
  const setProjectListNode = useCallback(
    (node: HTMLUListElement | null): void => {
      projectListRef.current = node;
      setProjectPopover(node);
    },
    [setProjectPopover],
  );
  const setBranchListNode = useCallback(
    (node: HTMLUListElement | null): void => {
      branchListRef.current = node;
      setBranchPopover(node);
    },
    [setBranchPopover],
  );
  const pickProject = useCallback(
    (candidate: ProjectSummary): void => {
      persistLaunchProjectId(candidate.id);
      setPickedCheckout(null);
      onSideChatModeChange?.(false);
      onSelectProject(candidate.id);
      setProjectPickedByHand(true);
      setProjectPickerOpen(false);
      setCompactContextOpen(false);
    },
    [onSelectProject, onSideChatModeChange],
  );
  const orderedProjects = sortProjectsByLaunchRecency(projects);
  const selectedProjectIndex = orderedProjects.findIndex(
    (candidate) => candidate.id === project?.id,
  );
  const projectFilter = useTypeToFilter({
    open: projectPickerOpen,
    items: orderedProjects,
    toLabel: (candidate: ProjectSummary) => candidate.name,
    listRef: projectListRef,
    initialIndex: selectedProjectIndex >= 0 ? selectedProjectIndex : 0,
    onPick: pickProject,
  });
  const selectedBranchIndex = shownBranch ? branches.findIndex((b) => b === shownBranch) : -1;
  const branchFilter = useTypeToFilter({
    open: branchPickerOpen,
    items: branches,
    toLabel: (branch: string) => branch,
    listRef: branchListRef,
    initialIndex: selectedBranchIndex >= 0 ? selectedBranchIndex : 0,
    onPick: pickBranch,
  });

  const placeholderText = chatMode
    ? SIDE_CHAT_PLACEHOLDER
    : "Ask your agent to inspect, build, or fix something";
  const formRef = useRef<HTMLFormElement | null>(null);

  // Read inside the auto-focus effect without widening its deps: whether a
  // picker is open decides nothing about *when* to refocus, only whether to.
  const contextPickerOpenRef = useRef(false);
  contextPickerOpenRef.current = anyContextPickerOpen;

  const wasFocused = useRef(false);
  // Auto-focus the prompt when the launcher is the active surface — on
  // first visit, on project switch, and again whenever the right-side
  // review panel closes, so the user can keep typing without clicking.
  useEffect(() => {
    const becameFocused = isFocused && !wasFocused.current;
    wasFocused.current = isFocused;
    if (!isFocused || (!projectId && !chatMode) || reviewIsPanelOpen || isSubmitting) return;
    // An open picker holds focus to filter keystrokes; a re-render behind it
    // (a dashboard delta re-identifying the project) must not yank that away.
    if (contextPickerOpenRef.current) return;
    const active = document.activeElement;
    if (
      becameFocused &&
      active !== promptInputRef.current &&
      promptInputRef.current?.closest('[role="region"]')?.contains(active)
    )
      return;
    promptInputRef.current?.focus();
    // Metadata refreshes replace the project object even in background cells.
    // Only the active launcher may refocus after its project changes.
  }, [projectId, chatMode, reviewIsPanelOpen, isSubmitting, isFocused]);

  // The hero fox reacts to the user and to real work, never to a clock alone:
  // it thinks while this project has an agent running, and dozes off only once
  // the surface has sat untouched with nothing typed into it.
  const [isDozing, setIsDozing] = useState(false);
  const [wearsShades, setWearsShades] = useState(false);
  const petStreakRef = useRef({ count: 0, lastAt: 0 });
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // A side chat has no repo, so the fox does not watch the project's agents there.
  const watchesAgents = hasRunningSession && !chatMode;
  const canDoze = !watchesAgents && !isSubmitting && prompt.trim() === "";

  useEffect(() => {
    if (!canDoze) {
      setIsDozing(false);
      return;
    }
    // Listeners go on the surface, not the document: a grid can host several
    // launchers, and typing in one must not wake the fox in the next cell.
    const surface = surfaceRef.current;
    let timer = setTimeout(() => setIsDozing(true), DOZE_AFTER_MS);
    const wake = (): void => {
      setIsDozing(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIsDozing(true), DOZE_AFTER_MS);
    };
    surface?.addEventListener("keydown", wake);
    surface?.addEventListener("pointerdown", wake);
    surface?.addEventListener("focusin", wake);
    return () => {
      clearTimeout(timer);
      surface?.removeEventListener("keydown", wake);
      surface?.removeEventListener("pointerdown", wake);
      surface?.removeEventListener("focusin", wake);
    };
  }, [canDoze]);

  const mascotMood: MascotMood = isDozing ? "sleepy" : "idle";

  const petMascot = useCallback((): void => {
    const streak = petStreakRef.current;
    const now = Date.now();
    if (now - streak.lastAt > PET_STREAK_GAP_MS) streak.count = 0;
    streak.count += 1;
    streak.lastAt = now;
    if (streak.count >= PETS_FOR_SHADES) setWearsShades(true);
  }, []);
  // Composer actions offered above the skills in the `/` menu. Each one is a
  // control that already sits in this toolbar — the menu is a keyboard route
  // to them, not a second set of features.
  const launcherCommands = useMemo<ComposerCommand[]>(() => {
    const setMode = (next: LauncherMode) => () => {
      if (next === "chat") {
        closeContextPickers();
        onSideChatModeChange?.(true);
        return;
      }
      onSideChatModeChange?.(false);
    };
    const modes: ComposerCommand[] = [
      {
        name: "auto",
        label: LAUNCHER_MODE_LABELS.auto,
        hint: "Work and approve each step",
        icon: Bot,
        run: setMode("auto"),
      },
    ];
    if (chatAvailable) {
      modes.push({
        name: "chat",
        label: LAUNCHER_MODE_LABELS.chat,
        hint: "Don't attach a repository",
        icon: MessageCircle,
        run: setMode("chat"),
      });
    }
    const commands = modes.filter((mode) => mode.name !== launcherMode);
    if (goalEnabled) {
      commands.push({
        name: "goal",
        label: "Goal",
        hint: "Keep working until a condition holds",
        icon: Target,
        writesDraft: true,
        run: () => setPrompt("/goal "),
      });
    }
    commands.push({
      name: "mcp",
      label: "Connections",
      hint: "Show MCP servers, plugins, and connectors",
      icon: PlugZap,
      run: () => setConnectionsOpen(true),
    });
    commands.push({
      name: "attach",
      label: "Attach file",
      hint: "Add an image or file to the prompt",
      icon: Paperclip,
      run: openFilePicker,
    });
    if (!chatMode) {
      commands.push(
        {
          name: "project",
          label: "Project",
          hint: "Choose the project this task runs in",
          icon: Folder,
          run: () => {
            setCompactContextOpen(true);
            setProjectPickerOpen(true);
          },
        },
        ...(canUseGit
          ? [
              {
                name: "branch",
                label: "Branch",
                hint: `Start from a branch other than ${shownBranch ?? "the current one"}`,
                icon: GitBranch,
                run: () => {
                  setCompactContextOpen(true);
                  void openBranchPicker();
                },
              },
              {
                name: "worktree",
                label: workspaceMode === "worktree" ? "Worktree off" : "Worktree on",
                hint:
                  workspaceMode === "worktree"
                    ? "Run in your current checkout instead"
                    : "Run in an isolated git worktree on a new branch",
                icon: FolderGit2,
                run: toggleWorkspace,
              },
            ]
          : []),
      );
    }
    return commands;
  }, [
    chatAvailable,
    chatMode,
    canUseGit,
    closeContextPickers,
    goalEnabled,
    launcherMode,
    onSideChatModeChange,
    openBranchPicker,
    openFilePicker,
    setPrompt,
    shownBranch,
    toggleWorkspace,
    workspaceMode,
  ]);

  const slashAutocomplete = useSlashAutocomplete({
    input: cloudMode ? "" : prompt,
    setInput: setPrompt,
    provider: model.provider,
    workspaceId: null,
    commands: launcherCommands,
    inputRef: promptInputRef,
  });

  const chatDirectory = useChatDirectory();
  const fileAutocomplete = useFileAutocomplete({
    input: cloudMode ? "" : prompt,
    setInput: setPrompt,
    inputRef: promptInputRef,
    source: launchTarget && !cloudMode ? projectFileSource(launchTarget) : null,
    chats: cloudMode ? undefined : chatDirectory,
  });
  const chatChips = useMemo(() => chatChipEnvironmentFor(chatDirectory, openChat), [chatDirectory]);

  // Same accent tint for `/skill` tokens as the session composer.
  const isSkillToken = useCallback(
    (name: string): boolean =>
      name === "mcp" || (goalEnabled && name === "goal") || slashAutocomplete.skillNames.has(name),
    [goalEnabled, slashAutocomplete.skillNames],
  );

  const onPromptKeyDown = (event: KeyboardEvent): void => {
    slashAutocomplete.onKeyDown(event);
    if (event.defaultPrevented) return;
    fileAutocomplete.onKeyDown(event);
    if (event.defaultPrevented) return;
    if (
      event.key === "Tab" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.isComposing
    ) {
      event.preventDefault();
      toggleMode();
      return;
    }
    if (!event.isComposing && matchesChord(event, backgroundShortcut)) {
      event.preventDefault();
      void startInBackground();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      formRef.current?.requestSubmit();
    }
  };

  const hasSendableContent = prompt.trim().length > 0 || pendingAttachments.length > 0;

  // The `/goal` slash command turns the draft into a condition the chat works
  // toward; the launcher has no goal to clear and no empty one to set.
  const resolveOpeningPrompt = (
    trimmedPrompt: string,
  ): { goalCondition: string | undefined; openingPrompt: string } | { error: string } => {
    const goalCommand = goalEnabled ? parseGoalCommand(trimmedPrompt) : null;
    if (goalEnabled && (/^\/goal\s*$/i.test(trimmedPrompt) || goalCommand?.kind === "clear")) {
      return {
        error:
          goalCommand?.kind === "clear"
            ? "There is no goal to clear in a new chat."
            : "Write a completion condition after /goal.",
      };
    }
    const goalCondition = goalCommand?.kind === "set" ? goalCommand.condition : undefined;
    return { goalCondition, openingPrompt: goalCondition ?? trimmedPrompt };
  };

  // What the field holds right now; see SessionComposer's `liveInput`.
  const livePrompt = (): string => promptInputRef.current?.value ?? prompt;

  // A draft put back after a failed background send reaches this launcher
  // while it shows that draft.
  useEffect(() => {
    if (!draftKey) return undefined;
    return subscribeDraftRestore(draftKey, (draft) => {
      setPrompt((current) => restoreDraftText(current, draft.text));
      restoreAttachments((current) => restoreDraftAttachments(current, draft.attachments));
    });
  }, [draftKey, restoreAttachments, setPrompt]);

  const submitPrompt = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmedPrompt = livePrompt().trim();
    if (
      (!chatMode && !launchFolder.ready) ||
      (trimmedPrompt.length === 0 && pendingAttachments.length === 0) ||
      isSubmitting
    ) {
      return;
    }
    if (!cloudMode && isMcpCommand(trimmedPrompt)) {
      setPrompt("");
      if (draftKey) clearDraft(draftKey);
      setConnectionsOpen(true);
      return;
    }

    if (cloudMode) {
      if (!project || !cloudProvider) return;
      if (pendingAttachments.length > 0) {
        setStatus("Cloud tasks support text only. Remove attachments or switch to Local.");
        return;
      }
      if (/^\/goal(?:\s|$)/i.test(trimmedPrompt)) {
        setStatus("Goals run locally. Switch to Local or write a task without /goal.");
        return;
      }
      setStatus(null);
      setCloudDraft({
        projectId: project.id,
        projectFolderId: selectedFolderId,
        provider: cloudProvider,
        brief: trimmedPrompt,
      });
      return;
    }

    const resolved = resolveOpeningPrompt(trimmedPrompt);
    if ("error" in resolved) {
      setStatus(resolved.error);
      return;
    }
    const { goalCondition, openingPrompt } = resolved;
    const refs = pendingAttachments.map((a) => imageAttachmentReference(a.filePath));
    const finalPrompt =
      refs.length > 0 ? appendReferencesToPrompt(openingPrompt, refs) : openingPrompt;
    const attachments = pendingAttachments.length > 0 ? pendingAttachments : undefined;

    if (chatMode && onLaunchSideChat) {
      setIsSubmitting(true);
      setStatus(null);
      // Drop the stored draft before the first await. Launching unmounts this
      // surface, and a remounted NEW CHAT reads storage: if the entry is still
      // here, the sent prompt comes back. `persist: !isSubmitting` stops the
      // write effect from recreating it while the text stays on screen.
      if (draftKey) clearDraft(draftKey);
      try {
        await onLaunchSideChat(finalPrompt, model, "auto", attachments, goalCondition);
        setPrompt("");
        clearAttachments();
      } catch (error) {
        showErrorToast(errorMessage(error) || "Could not start agent.");
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const launch: PendingLaunch = {
      prompt: finalPrompt,
      model,
      workspaceMode: effectiveWorkspaceMode,
      chosenWorkspaceMode: workspaceMode,
      attachments,
      goalCondition,
      checkout: checkout ?? undefined,
      projectFolderId: selectedFolderId,
    };
    setIsSubmitting(true);
    setStatus(null);
    // The check reads the prompt as typed: attachment references say nothing
    // about which project it belongs to.
    // Only a live check is awaited: with it off the launch starts in this tick.
    const check = projectCheckEnabled
      ? await checkProjectBeforeLaunch(openingPrompt)
      : NO_PROJECT_CHECK;
    if (check.decision === "suggest" && project) {
      setIsSubmitting(false);
      setProjectCheckDraft({ check, launch });
      return;
    }
    if (check.decision === "switch" && project && check.suggestedProjectId) {
      await switchAndLaunch(check, launch, project);
      return;
    }
    await launchIn(launch, undefined);
  };

  const launchIn = async (
    launch: PendingLaunch,
    projectId: string | undefined,
  ): Promise<LaunchedChat | undefined> => {
    setIsSubmitting(true);
    // See the side-chat path above: the draft goes before the first await.
    if (draftKey) clearDraft(draftKey);
    const movesProject = projectId !== undefined && projectId !== project?.id;
    try {
      const launched = await onLaunchTask(
        launch.prompt,
        launch.model,
        "auto",
        movesProject ? launch.chosenWorkspaceMode : launch.workspaceMode,
        launch.attachments,
        launch.goalCondition,
        projectId,
        undefined,
        launch.checkout,
        movesProject ? undefined : launch.projectFolderId,
      );
      setPrompt("");
      clearAttachments();
      setProjectPickedByHand(false);
      setPickedCheckout(null);
      return launched ?? undefined;
    } catch (error) {
      showErrorToast(errorMessage(error) || "Could not start agent.");
      return undefined;
    } finally {
      setIsSubmitting(false);
    }
  };

  // Send the draft and stay put. The prompt, its attachments and its stored
  // draft are emptied at once so the next idea can start; the chat starts and
  // takes its sidebar row without the app moving to it, and the toast offers
  // the way in. If the start fails, the draft comes back above whatever has
  // been typed since. It skips Project check on purpose: that check may open
  // a dialog, and a send that asked to stay out of the way cannot.
  const startInBackground = async (): Promise<void> => {
    const sentPrompt = livePrompt();
    const trimmedPrompt = sentPrompt.trim();
    if (
      (!chatMode && !launchFolder.ready) ||
      isSubmitting ||
      (trimmedPrompt.length === 0 && pendingAttachments.length === 0)
    )
      return;
    if (cloudMode) {
      setStatus("Cloud tasks open a review first. Press Enter to review it.");
      return;
    }
    if (isMcpCommand(trimmedPrompt)) return;
    const resolved = resolveOpeningPrompt(trimmedPrompt);
    if ("error" in resolved) {
      setStatus(resolved.error);
      return;
    }
    const { goalCondition, openingPrompt } = resolved;
    const sentAttachments = pendingAttachments;
    const refs = sentAttachments.map((a) => imageAttachmentReference(a.filePath));
    const finalPrompt =
      refs.length > 0 ? appendReferencesToPrompt(openingPrompt, refs) : openingPrompt;
    const attachments = sentAttachments.length > 0 ? sentAttachments : undefined;
    // The draft this send emptied belongs to this key. By the time a start
    // fails the person may have moved on, even left the launcher, so the way
    // back is decided by where they are then, not where they were.
    const sentKey = draftKey;

    setStatus(null);
    setPrompt("");
    clearAttachments();
    if (draftKey) clearDraft(draftKey);
    try {
      const launched =
        chatMode && onLaunchSideChat
          ? await onLaunchSideChat(finalPrompt, model, "auto", attachments, goalCondition, true)
          : await onLaunchTask(
              finalPrompt,
              model,
              "auto",
              effectiveWorkspaceMode,
              attachments,
              goalCondition,
              undefined,
              true,
              // Read now, at send: the person may pick again before this resolves.
              checkout ?? undefined,
              selectedFolderId,
            );
      showToast({
        kind: "info",
        message: `Started “${titleFromPrompt(openingPrompt)}” in the background.`,
        durationMs: 6_000,
        ...(launched
          ? { action: { label: "Open", run: () => void openChat(launched.sessionId) } }
          : {}),
      });
    } catch (error) {
      // A launcher showing this draft takes it back above what was typed since,
      // this one or another opened in the meantime. With none on screen it goes
      // to storage, where the next New chat for that project reads it.
      const stillHere = sentKey
        ? restoreDraft(sentKey, { text: sentPrompt, attachments: sentAttachments })
        : false;
      showErrorToast(
        `${errorMessage(error) || "Could not start agent."} ${
          stillHere
            ? "Your draft is back in the composer."
            : "Your draft was put back in its New chat."
        }`,
      );
    }
  };

  const resolveProjectCheck = (
    check: ProjectCheck,
    outcome: ProjectCheckOutcome,
    sessionId: string | null,
  ): void => {
    if (!check.checkId) return;
    void projectActions()
      ?.resolveCheck({ checkId: check.checkId, outcome, sessionId })
      .catch(() => undefined);
  };

  // A switch made without asking comes with an Undo: stop the chat it started,
  // archive that workspace, and start the same prompt where the launcher was
  // aimed. The toast outlives this surface, so the closure carries its own
  // launch rather than reading component state.
  const switchAndLaunch = async (
    check: ProjectCheck,
    launch: PendingLaunch,
    fromProject: ProjectSummary,
  ): Promise<void> => {
    const target = projects.find((candidate) => candidate.id === check.suggestedProjectId);
    if (!target) {
      await launchIn(launch, undefined);
      return;
    }
    const launched = await launchIn(launch, target.id);
    if (!launched) return;
    resolveProjectCheck(check, "accepted", launched.sessionId);
    const launchTask = onLaunchTask;
    showToast({
      kind: "info",
      message: `Started in ${target.name} instead of ${fromProject.name}.`,
      detail: check.reasons.join(" · "),
      durationMs: 8_000,
      action: {
        label: "Undo",
        run: () => {
          resolveProjectCheck(check, "undone", launched.sessionId);
          void undoSwitch(launched, () =>
            launchTask(
              launch.prompt,
              launch.model,
              "auto",
              launch.workspaceMode,
              launch.attachments,
              launch.goalCondition,
              fromProject.id,
              undefined,
              launch.checkout,
              launch.projectFolderId,
            ),
          );
        },
      },
    });
  };

  useInteractionShown("launcher.open", Boolean(project) || chatMode);

  if (!project && !chatMode) {
    // Fresh-install surface: setup checklist + provider discovery + the
    // disabled-until-a-provider-is-detected Add Project CTA. The component
    // owns its own discovery call so the cold-launch path doesn't pay for it
    // when the user already has a project registered.
    return (
      <Suspense fallback={<SkeletonPane label="Loading launcher" />}>
        <WelcomePane onAddProject={onAddProject} />
      </Suspense>
    );
  }

  // Browser mode reads nothing from the project, so it opens even before one
  // is picked; Changes and Files have no source without it.
  const isReviewOpen =
    reviewState.isPanelOpen &&
    (activeProject !== null || reviewState.layout.modes.includes("browser"));
  const contextSummary = project
    ? showFolderPicker
      ? `Project and folder: ${[project.name, launchFolder.folder?.name, canUseGit ? shownBranch : null].filter(Boolean).join(", ")}`
      : `Project and branch: ${project.name}, ${shownBranch}`
    : "";
  const contextChipLabel = project?.name ?? "";

  return (
    <div
      className={
        isReviewOpen && isReviewExpanded ? "launcher-shell review-expanded" : "launcher-shell"
      }
      data-review-open={isReviewOpen ? "true" : undefined}
    >
      <div className="launcher-surface" ref={surfaceRef}>
        {anyContextPickerOpen &&
          createPortal(
            <div
              className="picker-dismiss-layer"
              data-testid="picker-dismiss-layer"
              aria-hidden="true"
              onMouseDown={closeContextPickers}
            />,
            document.body,
          )}
        <header className="launcher-hero">
          <div className="launcher-landscape">
            {launcherContours}
            <Mascot
              mood={mascotMood}
              shades={wearsShades}
              size={104}
              className="launcher-hero-mascot"
              buttonClassName="launcher-hero-mascot-button"
              onClick={petMascot}
              title="Pet the fox"
            />
          </div>
          <h1 className="launcher-hero-title">{chatMode ? SIDE_CHAT_TITLE : LAUNCHER_TITLE}</h1>
        </header>
        <form
          className="composer"
          data-checkout={!chatMode && !isReviewOpen ? "true" : undefined}
          data-testid="launch-composer"
          data-drag-active={isDraggingFiles ? "true" : undefined}
          data-font-size={chatFontSize === undefined ? undefined : String(chatFontSize)}
          data-type-scale={chatFontSize === undefined ? "composer" : undefined}
          ref={formRef}
          onSubmit={(event) => void submitPrompt(event)}
          onDragEnter={cloudMode ? undefined : onComposerDragEnter}
          onDragOver={onComposerDragOver}
          onDragLeave={onComposerDragLeave}
          onDrop={(event) => {
            if (!cloudMode) return onComposerDrop(event);
            event.preventDefault();
            setStatus("Cloud tasks support text only. Switch to Local to attach files.");
          }}
        >
          <div className="composer-drop-overlay" aria-hidden="true">
            <Paperclip size={20} />
            <span>Drop to attach</span>
            <small>Images and files</small>
          </div>
          <input
            ref={attachmentInputRef}
            type="file"
            multiple
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={onAttachmentInputChange}
          />
          {pendingAttachments.length > 0 ? (
            <div className="composer-attachments" aria-label="Attached images">
              {pendingAttachments.map((attachment) => {
                const src =
                  pendingAttachmentPreviews[attachment.filePath] ??
                  attachmentProtocolUrl(attachment.filePath);
                return (
                  <div key={attachment.filePath} className="composer-attachment-chip">
                    <button
                      type="button"
                      className="attachment-open-button"
                      aria-label={
                        attachmentLabels[attachment.filePath]
                          ? `View window capture: ${attachmentLabels[attachment.filePath]}`
                          : "View attachment"
                      }
                      title={attachmentLabels[attachment.filePath] ?? "View attachment"}
                      onClick={() => setLightboxSrc(src)}
                    >
                      <img src={src} alt="" />
                    </button>
                    <button
                      type="button"
                      className="composer-attachment-remove"
                      aria-label="Remove attachment"
                      title="Remove attachment"
                      onClick={() => removePendingAttachment(attachment.filePath)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
          <div className="composer-input">
            <ComposerEditor
              ariaLabel="Task prompt"
              documentKey={draftKey}
              expanded={slashAutocomplete.popoverOpen || fileAutocomplete.popoverOpen}
              controls={
                slashAutocomplete.popoverOpen
                  ? "slash-menu"
                  : fileAutocomplete.popoverOpen
                    ? "file-popover"
                    : undefined
              }
              disabled={isSubmitting}
              onChange={setPrompt}
              onCaretChange={fileAutocomplete.onSelectionChange}
              onKeyDown={onPromptKeyDown}
              onPaste={(event) => {
                if (!cloudMode) return onComposerPaste(event);
                if ((event.clipboardData?.files.length ?? 0) > 0) {
                  event.preventDefault();
                  setStatus("Cloud tasks support text only. Switch to Local to attach files.");
                }
              }}
              placeholder={placeholderText}
              fieldRef={promptInputRef}
              value={prompt}
              isSkill={isSkillToken}
              chats={chatChips}
            />
            <SlashCommandMenu state={slashAutocomplete} />
            <FilePopover state={fileAutocomplete} inputRef={promptInputRef} />
            <button
              className="send-button"
              type="submit"
              disabled={isSubmitting || !hasSendableContent || (!chatMode && !launchFolder.ready)}
              title={cloudMode ? "Review cloud task" : "Start agent"}
              aria-label={cloudMode ? "Review cloud task" : "Start agent"}
              aria-description={
                cloudMode
                  ? undefined
                  : `${formatChord(backgroundShortcut)} starts the agent in the background`
              }
            >
              <span className="launch-action-label" aria-hidden="true">
                {cloudMode ? "Review cloud task" : "Start agent"}
              </span>
              {cloudMode ? (
                <ArrowRight size={15} aria-hidden="true" />
              ) : (
                <Play size={13} fill="currentColor" strokeWidth={0} aria-hidden="true" />
              )}
            </button>
          </div>
          <div className="composer-context">
            <button
              className="composer-tool"
              type="button"
              title={
                cloudMode
                  ? "Cloud tasks take text only. Switch to Local to attach files."
                  : "Attach file"
              }
              aria-label="Attach file"
              disabled={cloudMode}
              onClick={openFilePicker}
            >
              <Plus size={14} />
            </button>
            <div className="composer-context-group composer-context-group--model">
              {cloudMode ? (
                <span
                  className="composer-context-chip composer-cloud-provider"
                  title={`${cloudProviderName(cloudProvider)} picks the model`}
                >
                  <Cloud size={14} aria-hidden="true" />
                  <span className="model-picker-label">{cloudProviderName(cloudProvider)}</span>
                </span>
              ) : (
                <LaunchModelSelector
                  ariaLabel="Switch model"
                  autoRouting={autoRouting}
                  availability={providerAvailability}
                  fastModeEnabled={fastModeEnabled}
                  open={modelPickerOpen}
                  onOpenChange={setModelPickerOpen}
                  openBelow
                  withEffortSlider
                  effortOpen={effortPickerOpen}
                  onEffortOpenChange={setEffortPickerOpen}
                  value={model}
                  onChange={onModelChange}
                  onFastModeEnabledChange={onFastModeEnabledChange}
                />
              )}
              {cloudMode || model.autoTier ? null : <ComposerUsageSlot provider={model.provider} />}
            </div>
            {chatMode ? null : (
              <div
                className="composer-context-group composer-context-group--workspace"
                data-compact-open={compactContextOpen ? "true" : undefined}
                ref={compactContextRef}
              >
                <button
                  type="button"
                  className="composer-compact-context-trigger"
                  title={contextSummary}
                  aria-label={contextSummary}
                  aria-haspopup="dialog"
                  aria-expanded={compactContextOpen}
                  onClick={() => {
                    if (!compactContextOpen) {
                      setProjectPickerOpen(false);
                      setBranchPickerOpen(false);
                      setModelPickerOpen(false);
                    }
                    setCompactContextOpen((open) => !open);
                  }}
                >
                  <MoreHorizontal size={14} aria-hidden="true" />
                </button>
                <div
                  className="launch-workspace-pickers"
                  role={compactContextOpen ? "dialog" : undefined}
                  aria-label={compactContextOpen ? "Project and branch" : undefined}
                >
                  <LaunchFolderPicker
                    folders={launchFolder.folders}
                    selected={launchFolder.folder}
                    open={folderPickerOpen}
                    onOpenChange={setFolderPickerOpen}
                    onPick={(folder) => {
                      launchFolder.pickFolder(folder);
                      if (folder.id === selectedFolderId) return;
                      setPickedCheckout(null);
                      setProjectPickedByHand(true);
                    }}
                  >
                    <div className="project-picker-anchor" ref={setProjectAnchor}>
                      <button
                        className="composer-context-chip"
                        type="button"
                        aria-label="Switch project"
                        aria-haspopup="listbox"
                        aria-expanded={projectPickerOpen || folderPickerOpen}
                        title={
                          launchFolder.folder
                            ? `${contextChipLabel} · Work in ${repoNameFromPath(launchFolder.folder.rootPath) ?? launchFolder.folder.name}
${launchFolder.folder.rootPath}${showFolderPicker ? "\nRight-click to choose a folder" : ""}`
                            : contextChipLabel
                        }
                        onContextMenu={(event) => {
                          if (!showFolderPicker) return;
                          event.preventDefault();
                          event.currentTarget.focus();
                          setProjectPickerOpen(false);
                          setBranchPickerOpen(false);
                          setFolderPickerOpen(true);
                        }}
                        onKeyDown={(event) => {
                          if (
                            !showFolderPicker ||
                            !(
                              event.key === "ContextMenu" ||
                              (event.shiftKey && event.key === "F10")
                            )
                          )
                            return;
                          event.preventDefault();
                          event.currentTarget.focus();
                          setProjectPickerOpen(false);
                          setBranchPickerOpen(false);
                          setFolderPickerOpen(true);
                        }}
                        onClick={() => {
                          setFolderPickerOpen(false);
                          setBranchPickerOpen(false);
                          setProjectPickerOpen((o) => !o);
                        }}
                      >
                        <Folder size={14} aria-hidden="true" />
                        <span className="composer-context-chip-label">{contextChipLabel}</span>
                      </button>
                      {projectPickerOpen && (
                        <ul
                          className="project-picker-popover"
                          // Menus read at app-chrome size even though the composer around
                          // them sits one step up. See tokens.css.
                          data-type-scale="chrome"
                          role="listbox"
                          aria-label="Select project"
                          ref={setProjectListNode}
                          style={projectFloatingStyles}
                          tabIndex={-1}
                          onKeyDown={projectFilter.onKeyDown}
                          onClick={(event) => {
                            if (!isOptionButtonTarget(event.target)) {
                              setProjectPickerOpen(false);
                            }
                          }}
                        >
                          <PickerFilterRow
                            query={projectFilter.query}
                            matchCount={projectFilter.matches.length}
                            totalCount={orderedProjects.length}
                          />
                          {projectFilter.matches.map((p, index) => (
                            <li
                              key={p.id}
                              role="option"
                              aria-selected={p.id === project?.id}
                              data-active={index === projectFilter.activeIndex ? "true" : undefined}
                            >
                              <button
                                type="button"
                                className="project-picker-item"
                                aria-pressed={p.id === project?.id}
                                onClick={() => pickProject(p)}
                              >
                                <PickerLead selected={p.id === project?.id}>
                                  <Folder size={13} />
                                </PickerLead>
                                <span className="picker-label">{p.name}</span>
                                <span className="picker-meta" aria-hidden="true">
                                  {collapseHome(p.repoPath)}
                                </span>
                              </button>
                            </li>
                          ))}
                          {projectFilter.matches.length === 0 ? (
                            <li className="project-picker-empty" role="presentation">
                              No projects match
                            </li>
                          ) : null}
                          <li className="project-picker-divider" role="separator" />
                          <li role="option" aria-selected={false}>
                            <button
                              type="button"
                              className="project-picker-item"
                              onClick={() => {
                                onAddProject();
                                setProjectPickerOpen(false);
                                setCompactContextOpen(false);
                              }}
                            >
                              <PickerLead>
                                <Plus size={13} />
                              </PickerLead>
                              New project
                            </button>
                          </li>
                        </ul>
                      )}
                    </div>
                  </LaunchFolderPicker>
                  {activeProject && canUseGit ? (
                    <div className="project-picker-anchor" ref={setBranchAnchor}>
                      <button
                        className="composer-context-chip branch-chip"
                        type="button"
                        aria-label="Switch branch"
                        aria-haspopup="listbox"
                        aria-expanded={branchPickerOpen}
                        title={
                          runsInLinkedCheckout
                            ? `Runs in ${collapseHome(checkout?.path ?? "")}. Files, Changes and Terminal show the project checkout.`
                            : (shownBranch ?? undefined)
                        }
                        onClick={() => void openBranchPicker()}
                      >
                        <GitBranch size={14} aria-hidden="true" />
                        <span
                          className="composer-context-chip-label"
                          data-testid="branch-chip-label"
                          data-in={
                            runsInLinkedCheckout ? checkout?.path?.split("/").pop() : undefined
                          }
                        >
                          {shownBranch}
                        </span>
                      </button>
                      {branchPickerOpen && (
                        <ul
                          className="project-picker-popover"
                          data-type-scale="chrome"
                          role="listbox"
                          aria-label="Select branch"
                          ref={setBranchListNode}
                          style={branchFloatingStyles}
                          tabIndex={-1}
                          onKeyDown={branchFilter.onKeyDown}
                          onClick={(event) => {
                            if (!isOptionButtonTarget(event.target)) {
                              setBranchPickerOpen(false);
                            }
                          }}
                        >
                          <PickerFilterRow
                            query={branchFilter.query}
                            matchCount={branchFilter.matches.length}
                            totalCount={branches.length}
                          />
                          {branchFilter.matches.length > 0 ? (
                            branchFilter.matches.map((b, index) => {
                              const holder = checkouts.find((candidate) => candidate.branch === b);
                              return (
                                <li
                                  key={b}
                                  role="option"
                                  aria-selected={b === shownBranch}
                                  data-active={
                                    index === branchFilter.activeIndex ? "true" : undefined
                                  }
                                >
                                  <button
                                    type="button"
                                    className="project-picker-item"
                                    // Another checkout has it; the project's own is where a launch runs anyway.
                                    data-in={
                                      holder?.isMain === false
                                        ? holder.path.split("/").pop()
                                        : undefined
                                    }
                                    aria-pressed={b === shownBranch}
                                    onClick={() => pickBranch(b)}
                                  >
                                    <PickerLead selected={b === shownBranch}>
                                      <GitBranch size={13} />
                                    </PickerLead>
                                    <span className="picker-label">{b}</span>
                                  </button>
                                </li>
                              );
                            })
                          ) : (
                            <li role="option" aria-selected={false} aria-disabled="true">
                              <button type="button" className="project-picker-item" disabled>
                                {branchFilter.query ? "No branches match" : "No branches"}
                              </button>
                            </li>
                          )}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            )}
            <div className="composer-context-group composer-context-group--behavior">
              {!chatMode ? (
                <button
                  type="button"
                  className="composer-context-chip composer-run-location"
                  aria-label={`Run location: ${cloudMode ? "Cloud" : "Local"}`}
                  aria-pressed={cloudMode}
                  disabled={isSubmitting}
                  title={
                    cloudMode
                      ? "Switch to Local"
                      : cloudProvider
                        ? `Switch to Cloud · ${cloudProviderName(cloudProvider)}`
                        : `${model.autoTier ? "The router" : PROVIDER_DISPLAY_NAMES[model.provider]} can’t run cloud tasks`
                  }
                  onClick={() => {
                    if (!cloudMode && !cloudProvider) {
                      setStatus(
                        `${model.autoTier ? "The router" : PROVIDER_DISPLAY_NAMES[model.provider]} can’t run cloud tasks. Pick a Claude, Codex, or Cursor model to use Cloud.`,
                      );
                      return;
                    }
                    closeContextPickers();
                    setCloudSelected((selected) => !selected);
                    setStatus(
                      !cloudMode && pendingAttachments.length > 0
                        ? "Cloud tasks support text only. Remove attachments or switch to Local."
                        : null,
                    );
                  }}
                >
                  {cloudMode ? (
                    <Cloud size={14} aria-hidden="true" />
                  ) : (
                    <Monitor size={14} aria-hidden="true" />
                  )}
                  {cloudMode ? "Cloud" : "Local"}
                </button>
              ) : null}
              {showHostedTasks && project ? (
                <button
                  type="button"
                  className="composer-context-chip"
                  aria-label="Cloud tasks"
                  title="Reopen Cursor Cloud tasks for this folder"
                  onClick={() =>
                    setCloudDraft({
                      projectId: project.id,
                      projectFolderId: selectedFolderId,
                      provider: "cursor",
                      brief: "",
                    })
                  }
                >
                  <History size={14} aria-hidden="true" /> {cloudMode ? "Tasks" : "Cloud tasks"}
                </button>
              ) : null}
              {/* Auto is the resting mode and carries no flags, so it stays unlabelled.
                The chip appears only for a scratch Chat. */}
              {launcherMode === "auto" ? null : (
                <button
                  type="button"
                  className="composer-context-chip chat-mode-toggle"
                  aria-label="Chat mode"
                  aria-pressed
                  title={launcherModeTitle(launcherMode, chatAvailable)}
                  onClick={toggleMode}
                >
                  {LAUNCHER_MODE_LABELS[launcherMode]}
                </button>
              )}
              {chatMode || cloudMode || !canUseGit ? null : (
                <button
                  type="button"
                  className="composer-context-chip workspace-mode-toggle"
                  aria-label="Worktree"
                  aria-pressed={workspaceMode === "worktree"}
                  title={
                    workspaceMode === "worktree"
                      ? "On — agent runs in an isolated git worktree on a new branch"
                      : "Off — agent runs in your current checkout. Enable to isolate in a worktree."
                  }
                  onClick={toggleWorkspace}
                >
                  Worktree
                </button>
              )}
            </div>
          </div>
          {launchFolder.error && !chatMode ? (
            <div className="launcher-error" role="alert">
              <span>{launchFolder.error}</span>
              <button type="button" onClick={launchFolder.retry}>
                Retry
              </button>
            </div>
          ) : null}
          {status ? (
            <div className="launcher-error" role="alert">
              <span>{status}</span>
              <button
                type="button"
                className="icon-button"
                aria-label="Dismiss error"
                onClick={() => {
                  setStatus(null);
                  if (isFocusedRef.current) promptInputRef.current?.focus();
                }}
              >
                <X size={14} />
              </button>
            </div>
          ) : null}
        </form>
      </div>
      {projectCheckDraft && project ? (
        <ProjectCheckDialog
          check={projectCheckDraft.check}
          currentProject={project}
          projects={projects}
          onStart={(projectId) => {
            const { check, launch } = projectCheckDraft;
            setProjectCheckDraft(null);
            void launchIn(launch, projectId === project.id ? undefined : projectId).then(
              (launched) => {
                if (launched) {
                  resolveProjectCheck(
                    check,
                    projectId === project.id ? "stayed" : "accepted",
                    launched.sessionId,
                  );
                }
              },
            );
          }}
          onCancel={() => {
            resolveProjectCheck(projectCheckDraft.check, "cancelled", null);
            setProjectCheckDraft(null);
            if (isFocusedRef.current) promptInputRef.current?.focus();
          }}
        />
      ) : null}
      {cloudDraft ? (
        <CloudTaskDialog
          open
          projectId={cloudDraft.projectId}
          projectFolderId={cloudDraft.projectFolderId}
          provider={cloudDraft.provider}
          initialBrief={cloudDraft.brief}
          onClose={() => setCloudDraft(null)}
          onLaunched={() => {
            if (
              project?.id === cloudDraft.projectId &&
              selectedFolderId === cloudDraft.projectFolderId &&
              prompt.trim() === cloudDraft.brief
            ) {
              setPrompt("");
              if (draftKey) clearDraft(draftKey);
            }
          }}
        />
      ) : null}
      <ImageLightbox src={lightboxSrc} alt="Attached image" onClose={() => setLightboxSrc(null)} />
      {connectionsOpen ? (
        <ConnectionDialog
          anchorRef={formRef}
          provider={model.provider}
          workspaceId={null}
          onClose={() => {
            setConnectionsOpen(false);
            if (isFocusedRef.current) promptInputRef.current?.focus();
          }}
        />
      ) : null}
      {isReviewOpen ? (
        <Suspense fallback={null}>
          <ReviewPanel
            review={reviewState}
            isFocused={isFocused}
            isExpanded={isReviewExpanded}
            onToggleExpanded={() => setIsReviewExpanded((expanded) => !expanded)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

async function undoSwitch(launched: LaunchedChat, relaunch: () => Promise<unknown>): Promise<void> {
  const providers = providerActions();
  const workspaces = workspaceActions();
  if (!providers || !workspaces) return;
  try {
    // A chat that already finished has nothing to stop.
    await providers.terminate(launched.sessionId).catch(() => undefined);
    await workspaces.archive({ workspaceId: launched.workspaceId, force: true });
    await relaunch();
  } catch (error) {
    showErrorToast(errorMessage(error) || "Could not move the chat back.");
  }
}
