import { executionHostLabel } from "../data/bridgeActions.js";
import {
  Bot,
  GitBranch,
  ShieldQuestion,
  ChevronDown,
  ChevronLeft,
  PanelLeft,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  Globe,
  Shapes,
  PanelRightClose,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import {
  Fragment,
  Suspense,
  useContext,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent as ReactDragEvent,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ClaudeArtifactsContext } from "../lib/uiPreferences.js";
import { createPortal } from "react-dom";
import { useAnchoredPopover, type AnchorPoint } from "../hooks/useAnchoredPopover.js";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard.js";
import { useDismissOnOutsideOrEscape } from "../hooks/useDismissOnOutsideOrEscape.js";
import { ChangesIcon, TerminalIcon } from "./ReviewModeIcons.js";
import { SlidingTabIndicator } from "./SlidingTabIndicator.js";
import {
  type ReviewPanelMode,
  type ReviewState,
  type WorkspaceFilesState,
} from "../hooks/useReviewState.js";
import type {
  AgentMode,
  ComposerAttachment,
  NativeAgentIdentity,
  PendingMessage,
  SessionSummary,
  TimelineEvent,
  WorkspaceSummary,
} from "../../shared/types.js";
import type { SendInputResult } from "../../shared/bindings.js";
import type { TerminateSessionOptions } from "../hooks/useSessionCommands.js";
import type { ModelPickerSelection } from "../lib/models.js";
import type { MultitaskChild } from "../lib/multitask.js";
import type { ToolCall } from "../lib/toolCalls.js";
import { buildSessionToolCalls } from "../lib/sessionConversationModel.js";
import { assignAgentCodenames } from "../lib/agentNames.js";
import { buildAgentRoster } from "../lib/agentRoster.js";
import { AgentsView } from "./AgentsView.js";
import { BrowserPanel } from "./BrowserPanel.js";
import { ReviewTabsBar, type ReviewTabItem } from "./ReviewTabsBar.js";
import { ReviewNewTab } from "./ReviewNewTab.js";
import {
  ReviewSideChat,
  type ReviewSideChatContext,
  type ReviewSideChatFormState,
} from "./ReviewSideChat.js";
import type { ReviewTab } from "../lib/reviewTabs.js";
import { getBrowserTabs, subscribeBrowserTabs } from "../lib/browserPanel.js";
import { buildChangesTree, changedPaths, summarizeChangedFiles } from "../lib/changedFiles.js";
import { readBoundedNumberPreference } from "../lib/uiPreferences.js";
import { parseUnifiedDiff } from "../lib/diff.js";
import { ChangeCount } from "./ChangeCount.js";
import { DiffBlocks } from "./DiffBlocks.js";
import { ChangesTree } from "./ChangesTree.js";
import type { DiffNoteAnchor, DiffNoteInput } from "../lib/composerAnnotations.js";
import { FilePreview, type EditorCursor } from "./FilePreview.js";
import { languageLabelFor } from "../lib/fileLanguage.js";
import { LinesSkeleton } from "./LinesSkeleton.js";
import { WorkspaceTree } from "./WorkspaceTree.js";
import { FileIcon } from "@react-symbols/icons/utils";
import { registerReviewFileTabCloseHandler } from "../lib/reviewFilePanel.js";
import {
  MAX_REVIEW_SPLIT_RATIO,
  MIN_REVIEW_SPLIT_RATIO,
  isReviewPanelMode,
} from "../lib/reviewLayout.js";
import { importChunk } from "../lib/importChunk.js";
import { SPECIAL_FILE_ICONS } from "../lib/specialFileIcons.js";
import { hostsBrowserSurface } from "../lib/tauriBridge.js";
import {
  closeTerminalTab,
  getWorkspaceTerminalState,
  subscribeTerminalTabs,
} from "../lib/terminalTabs.js";
import { ProjectFolderChangesDiff, ProjectFolderChangesList } from "./ProjectFolderChanges.js";
import type { ThinkingDisplay, ToolCallsDisplay } from "../lib/uiPreferences.js";
import { useOpenInteraction } from "../lib/interactionTimings.js";

// The Terminal view pulls in @xterm/xterm + addons + xterm CSS — heavy, and
// only needed once the reader actually asks for a shell. SessionPane warms
// the same chunk on idle, so the first ⌘J paints immediately.
const TerminalTabsPanel = lazy(() =>
  importChunk(
    async () => ({ default: (await import("./TerminalTabsPanel.js")).TerminalTabsPanel }),
    "terminal",
  ),
);

/** What the Agents view needs from the pane that owns the panel. */
interface AgentsPanelContext {
  events: TimelineEvent[];
  /** Chat verbosity, so a subagent's transcript reads at the same detail as
   *  the chat that launched it. */
  defaultToolCallsDisplay?: ToolCallsDisplay;
  defaultToolCallGroupsExpanded?: boolean;
  thinkingDisplay?: ThinkingDisplay;
  parentSession: SessionSummary | null;
  workspace: WorkspaceSummary | null;
  onLoadAgentEvents?: (
    sessionId: string,
    parentToolUseId: string,
    identity?: NativeAgentIdentity,
  ) => Promise<void | { hasMore: boolean }>;
  onLoadSessionEvents?: (sessionId: string) => Promise<void>;
  onOpenAgent?: (tool: ToolCall) => void;
  /** Multitasks dispatched from this session. Their chats run in this dock, so
   *  the panel needs both the sessions and the commands to drive them. */
  multitasks?: MultitaskChild[];
  pendingMessages?: Record<string, PendingMessage[]>;
  onCancelQueuedMessage?: (sessionId: string, messageId: string) => Promise<void>;
  onClearSession?: (sessionId: string) => Promise<void>;
  onOpenFullChat?: (sessionId: string) => void;
  onSendQueuedMessageNow?: (sessionId: string, messageId: string) => Promise<void>;
  onSendSessionInput?: (
    sessionId: string,
    input: string,
    model: ModelPickerSelection,
    agentMode: AgentMode,
    attachments?: ComposerAttachment[],
  ) => Promise<SendInputResult>;
  onTerminateSession?: (sessionId: string, options?: TerminateSessionOptions) => Promise<void>;
}

const REVIEW_MODE_DRAG_MIME = "application/x-argmax-review-mode";
const REVIEW_PANEL_RATIO_STEP = 0.05;

interface ReviewModeTabsProps {
  activeMode: ReviewPanelMode;
  agentCount: number;
  hasAgents: boolean;
  hasBrowser: boolean;
  hasTerminal: boolean;
  onOpenArtifacts?: () => void;
  onDragEnd: () => void;
  onDragStart: (mode: ReviewPanelMode, event: ReactDragEvent<HTMLButtonElement>) => void;
  onSelectMode: (mode: ReviewPanelMode) => void;
  onSplitBelow: (mode: ReviewPanelMode) => void;
  terminalCount: number;
}

function ReviewModeTabs({
  activeMode,
  agentCount,
  hasAgents,
  hasBrowser,
  hasTerminal,
  onOpenArtifacts,
  onDragEnd,
  onDragStart,
  onSelectMode,
  onSplitBelow,
  terminalCount,
}: ReviewModeTabsProps): JSX.Element {
  const [menu, setMenu] = useState<{ mode: ReviewPanelMode; point: AnchorPoint } | null>(null);
  const popover = useAnchoredPopover({ open: menu !== null, gutter: 0, capHeight: true });
  const { anchorToPoint, floatingStyles, popoverRef, setPopover } = popover;
  const closeMenu = useCallback(() => setMenu(null), []);
  useDismissOnOutsideOrEscape(popoverRef, menu !== null, closeMenu);

  useEffect(() => {
    anchorToPoint(menu?.point ?? null);
  }, [anchorToPoint, menu]);

  useEffect(() => {
    if (menu) popoverRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
  }, [menu, popoverRef]);

  const openMenu = (mode: ReviewPanelMode, x: number, y: number): void => {
    setMenu({ mode, point: { x, y } });
  };

  const handleKeyDown = (
    mode: ReviewPanelMode,
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ): void => {
    if (!((event.shiftKey && event.key === "F10") || event.key === "ContextMenu")) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu(mode, rect.left, rect.bottom + 4);
  };

  const modes: Array<{
    count?: number;
    icon: JSX.Element;
    label: string;
    mode: ReviewPanelMode;
    showSingleCount?: boolean;
  }> = [
    { mode: "changes", label: "Changes", icon: <ChangesIcon /> },
    { mode: "files", label: "Files", icon: <Folder size={14} aria-hidden="true" /> },
    ...(hasAgents
      ? [
          {
            mode: "agents" as const,
            label: "Agents",
            icon: <Bot size={16} aria-hidden="true" />,
            count: agentCount,
            showSingleCount: true,
          },
        ]
      : []),
    ...(hasBrowser
      ? [
          {
            mode: "browser" as const,
            label: "Browser",
            icon: <Globe size={14} aria-hidden="true" />,
          },
        ]
      : []),
    ...(hasTerminal
      ? [
          {
            mode: "terminal" as const,
            label: "Terminal",
            icon: <TerminalIcon />,
            count: terminalCount,
          },
        ]
      : []),
  ];

  return (
    <>
      <div className="review-mode-tabs" role="tablist" aria-label="Review panel mode">
        <SlidingTabIndicator activeKey={activeMode} />
        {modes.map((item) => (
          <Fragment key={item.mode}>
            <button
              role="tab"
              type="button"
              aria-label={item.label}
              aria-selected={activeMode === item.mode}
              title={item.mode === "terminal" ? "Terminal (⌘J)" : item.label}
              draggable
              onClick={() => onSelectMode(item.mode)}
              onContextMenu={(event) => {
                event.preventDefault();
                openMenu(item.mode, event.clientX, event.clientY);
              }}
              onDragEnd={onDragEnd}
              onDragStart={(event) => onDragStart(item.mode, event)}
              onKeyDown={(event) => handleKeyDown(item.mode, event)}
            >
              {item.icon}
              <span className="review-mode-tab-label">{item.label}</span>
              {item.count && (item.showSingleCount || item.count > 1) ? (
                <span className="review-mode-tab-count">{item.count}</span>
              ) : null}
            </button>
            {item.mode === "browser" && onOpenArtifacts ? (
              <button
                type="button"
                title="Claude artifacts"
                aria-label="Artifacts"
                onClick={onOpenArtifacts}
              >
                <Shapes size={14} aria-hidden="true" />
                <span className="review-mode-tab-label">Artifacts</span>
              </button>
            ) : null}
          </Fragment>
        ))}
      </div>
      {menu && typeof document !== "undefined"
        ? createPortal(
            <ul
              ref={setPopover}
              className="project-picker-popover review-tab-context-menu"
              role="menu"
              aria-label={`${modes.find((item) => item.mode === menu.mode)?.label ?? menu.mode} tab actions`}
              data-browser-overlay="true"
              style={floatingStyles}
            >
              <li role="none">
                <button
                  type="button"
                  role="menuitem"
                  className="project-picker-item"
                  onClick={() => {
                    onSplitBelow(menu.mode);
                    closeMenu();
                  }}
                >
                  Split Below
                </button>
              </li>
            </ul>,
            document.body,
          )
        : null}
    </>
  );
}

function fileBasename(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? path : path.slice(slash + 1);
}

function FileTabStrip({
  state,
  hideTabs = false,
}: {
  state: WorkspaceFilesState;
  hideTabs?: boolean;
}): JSX.Element | null {
  if (state.tabs.length === 0 || (hideTabs && !state.dirtyClosePrompt)) return null;
  const promptPath = state.dirtyClosePrompt?.path ?? null;
  const promptName = promptPath ? fileBasename(promptPath) : null;
  return (
    <div className="file-tabs-shell">
      {!hideTabs ? (
        <div className="file-tabs" role="tablist" aria-label="Open files">
          {state.tabs.map((tab) => {
            const isActive = tab.path === state.activeTabPath;
            return (
              <div className="file-tab" data-active={isActive ? "true" : "false"} key={tab.path}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  title={tab.path}
                  onClick={() => state.selectTab(tab.path)}
                >
                  <span className="file-tab-icon" aria-hidden="true">
                    <FileIcon
                      fileName={fileBasename(tab.path)}
                      autoAssign
                      editFileNameData={SPECIAL_FILE_ICONS}
                      width={13}
                      height={13}
                    />
                  </span>
                  <span className="file-tab-name">{fileBasename(tab.path)}</span>
                  {tab.isDirty ? (
                    <span
                      className="file-tab-dirty"
                      aria-label="Unsaved changes"
                      title="Unsaved changes"
                    >
                      •
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="file-tab-close"
                  aria-label={`Close ${tab.path}`}
                  title={`Close ${tab.path}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    state.closeTab(tab.path);
                  }}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
      {promptPath ? (
        <div
          className="file-tab-close-prompt"
          role="alert"
          aria-label={`Unsaved changes in ${promptPath}`}
        >
          <span>
            Save changes to <strong>{promptName}</strong>?
          </span>
          {state.dirtyClosePrompt?.saveError ? (
            <span className="review-error">{state.dirtyClosePrompt.saveError}</span>
          ) : null}
          <div className="file-tab-close-prompt-actions">
            <button
              type="button"
              onClick={() => void state.saveDirtyTabAndClose()}
              disabled={state.saveState === "saving"}
            >
              {state.saveState === "saving" ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={state.discardDirtyTabAndClose}>
              Discard
            </button>
            <button type="button" onClick={state.cancelDirtyTabClose}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const LEFT_COL_WIDTH_KEY = "argmax.reviewPanel.leftColumnWidth";
const LEFT_COL_MIN = 200;
const LEFT_COL_MAX = 600;
const LEFT_COL_DEFAULT = 280;
const PREVIEW_COL_MIN = 160;
const REVIEW_RESIZE_HANDLE_WIDTH = 5;
/** Until the user drags the divider the tree takes a share of the panel rather
 *  than a fixed 280px — a panel dragged out to half the window used to leave
 *  the tree a sliver against a vast empty preview. */
const LEFT_COL_AUTO_RATIO = 0.22;
const LEFT_COL_AUTO_MIN = 260;
const LEFT_COL_AUTO_MAX = 420;
/** Past this the toolbar has room to label its mode tabs instead of relying on
 *  two bare icons. */
const PANEL_WIDE_BREAKPOINT = 640;

function maxLeftColumnWidth(panelWidth: number): number {
  return Math.max(
    LEFT_COL_MIN,
    Math.min(
      LEFT_COL_MAX,
      panelWidth * 0.5,
      panelWidth - PREVIEW_COL_MIN - REVIEW_RESIZE_HANDLE_WIDTH,
    ),
  );
}

function autoLeftColumnWidth(panelWidth: number): number {
  if (panelWidth <= 0) return LEFT_COL_AUTO_MIN;
  const share = Math.round(panelWidth * LEFT_COL_AUTO_RATIO);
  return Math.max(LEFT_COL_AUTO_MIN, Math.min(LEFT_COL_AUTO_MAX, share));
}

/** Null when the user has never dragged the divider, which hands the width to
 *  `autoLeftColumnWidth` instead of freezing it at the stored default. */
function readStoredLeftColumnWidth(): number | null {
  if (typeof window === "undefined") return null;
  if (window.localStorage.getItem(LEFT_COL_WIDTH_KEY) === null) return null;
  return readBoundedNumberPreference(LEFT_COL_WIDTH_KEY, {
    min: LEFT_COL_MIN,
    max: LEFT_COL_MAX,
    fallback: LEFT_COL_DEFAULT,
  });
}

function writeLeftColumnWidth(width: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LEFT_COL_WIDTH_KEY, String(width));
  } catch {
    // Quota or private-mode failures are non-fatal for a pane width.
  }
}

function countLines(text: string): number {
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

function ReviewPanelPane({
  agents,
  sideChat,
  sideChatFormState,
  onSideChatFormStateChange,
  isFocused = true,
  isSplit,
  onAddDiffNote,
  onTabDragEnd,
  onTabDragStart,
  ownsTerminalMount,
  paneIndex,
  paneSize,
  tab,
  tabLabel,
  review,
}: {
  /** Present only on a pane with a session behind it. Without it the panel has
   *  no Agents tab — the launcher has no transcript to spawn subagents from. */
  agents?: AgentsPanelContext;
  sideChat?: ReviewSideChatContext;
  sideChatFormState?: ReviewSideChatFormState;
  onSideChatFormStateChange?: (patch: Partial<ReviewSideChatFormState>) => void;
  /** False for a panel in an unfocused pane: its document-level ⌘W must not
   *  close a tab in a panel the user isn't looking at. */
  isFocused?: boolean;
  isSplit: boolean;
  /** When provided, diff lines grow a hover "+" for line comments; submitted
   *  comments become diff-note annotations on the pane's session. */
  onAddDiffNote?: (input: DiffNoteInput) => void;
  onTabDragEnd: () => void;
  onTabDragStart: (mode: ReviewPanelMode, event: ReactDragEvent<HTMLButtonElement>) => void;
  ownsTerminalMount: boolean;
  paneIndex: 0 | 1;
  paneSize?: string;
  tab?: ReviewTab;
  tabLabel?: string;
  isExpanded?: boolean;
  onToggleExpanded?: () => void;
  review: ReviewState;
}): JSX.Element {
  // The Browser tab needs the desktop bridge; the Agents tab only exists with
  // `agents`, so a mode that outlived a source switch (session pane ->
  // launcher) resolves back to Changes.
  const hasBrowser = hostsBrowserSurface();
  const artifactsEnabled = useContext(ClaudeArtifactsContext);
  const terminalWorkspaceId = review.terminalWorkspaceId;
  const unavailable =
    (review.mode === "agents" && !agents) ||
    (review.mode === "browser" && !hasBrowser) ||
    (review.mode === "terminal" && !terminalWorkspaceId);
  const mode: ReviewPanelMode = unavailable ? "changes" : review.mode;
  useOpenInteraction(`tab.${mode}`, true, mode !== "changes" || review.filesState === "ready");
  const isChanges = mode === "changes";
  const isAgents = mode === "agents";
  const isBrowser = mode === "browser";
  const isTerminal = mode === "terminal";
  const isNew = mode === "new";
  const isSideChat = mode === "side-chat";
  const isFileSurface = mode === "files" || isChanges;
  const projectFolderChanges = review.projectFolderChanges;
  // Terminals outlive the view: while the workspace has tabs (in tabs mode,
  // while the strip holds one) one pane keeps them mounted (hidden), so coming
  // back is instant and the mount keeps the workspace safe from LRU eviction.
  // An empty workspace mounts only on entering Terminal mode — otherwise
  // merely opening the panel would spawn a shell nobody asked for.
  const terminalTabs = useSyncExternalStore(subscribeTerminalTabs, () =>
    getWorkspaceTerminalState(terminalWorkspaceId),
  );
  const terminalMounted = review.tabs
    ? (isTerminal && tab?.kind === "terminal") ||
      (ownsTerminalMount &&
        review.tabs.items.some(
          (item) => item.kind === "terminal" && item.workspaceId === terminalWorkspaceId,
        ))
    : ownsTerminalMount &&
      terminalWorkspaceId !== null &&
      (isTerminal || terminalTabs.tabs.length > 0);
  const selectedFile = review.files.find((file) => file.path === review.selectedFilePath) ?? null;
  const totals = summarizeChangedFiles(review.files);
  const diffBlocks = useMemo(
    () => parseUnifiedDiff(review.diff?.content ?? ""),
    [review.diff?.content],
  );
  const agentEvents = agents?.events;
  const agentMultitasks = agents?.multitasks;
  const agentParentState = agents?.parentSession?.state;
  const agentRoster = useMemo(() => {
    if (!agentEvents) return null;
    const tools = buildSessionToolCalls(
      agentEvents,
      agentParentState === "running",
      agentParentState === "failed" || agentParentState === "cancelled",
    );
    return buildAgentRoster(tools, assignAgentCodenames(tools), agentMultitasks);
  }, [agentEvents, agentMultitasks, agentParentState]);
  // The diff view knows the line; only the panel knows which comparison it was
  // taken against. Memoized because `DiffBlocks` is memoized on its props.
  const comparisonBaseLabel = review.comparisonBaseLabel;
  const addDiffNote = useCallback(
    (anchor: DiffNoteAnchor): void => {
      onAddDiffNote?.({
        ...anchor,
        base: `the whole branch vs ${comparisonBaseLabel ?? "the base branch"}`,
      });
    },
    [onAddDiffNote, comparisonBaseLabel],
  );
  const [leftColumnWidth, setLeftColumnWidth] = useState<number | null>(() =>
    readStoredLeftColumnWidth(),
  );
  const [panelWidth, setPanelWidth] = useState(0);
  const treeId = useId();
  const [hiddenTrees, setHiddenTrees] = useState({ changes: false, files: false });
  const treeMode = isChanges ? "changes" : "files";
  const treeVisible = !hiddenTrees[treeMode];
  // Below 500px the two columns leave barely a filename's width for code.
  const stacked = isFileSurface && panelWidth > 0 && panelWidth < 500;
  const [cursor, setCursor] = useState<EditorCursor | null>(null);
  const [collapsedDiffPath, setCollapsedDiffPath] = useState<string | null>(null);
  const [copyPathState, copyPath] = useCopyToClipboard();
  const panelRef = useRef<HTMLElement>(null);

  // One measurement feeds three things: the auto tree width, the wide-toolbar
  // switch, and the clamp that keeps a stored width off the preview column.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    const measure = (): void => {
      const width = panel.clientWidth;
      setPanelWidth(width);
      const maxW = maxLeftColumnWidth(width);
      setLeftColumnWidth((current) => (current !== null && current > maxW ? maxW : current));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [review.mode]);

  const effectiveLeftColumnWidth = Math.min(
    leftColumnWidth ?? autoLeftColumnWidth(panelWidth),
    maxLeftColumnWidth(panelWidth),
  );

  const activeTerminalTabId = terminalTabs.activeTabId;
  const closeActiveTerminalTab = useCallback((): void => {
    if (terminalWorkspaceId && activeTerminalTabId) {
      closeTerminalTab(terminalWorkspaceId, activeTerminalTabId);
    }
  }, [activeTerminalTabId, terminalWorkspaceId]);

  useEffect(() => {
    if (!isFocused || review.tabs) return undefined;
    if (isTerminal) {
      if (!activeTerminalTabId) {
        registerReviewFileTabCloseHandler(null);
        return undefined;
      }
      registerReviewFileTabCloseHandler(closeActiveTerminalTab);
      return () => registerReviewFileTabCloseHandler(null);
    }
    if (isAgents) {
      registerReviewFileTabCloseHandler(null);
      return undefined;
    }
    if (review.mode !== "files") {
      registerReviewFileTabCloseHandler(null);
      return undefined;
    }
    const activePath = review.workspaceFiles.activeTabPath;
    if (!activePath) {
      registerReviewFileTabCloseHandler(null);
      return undefined;
    }
    const closeActiveTab = (): void => {
      const path = review.workspaceFiles.activeTabPath;
      if (path) review.workspaceFiles.closeTab(path);
    };
    registerReviewFileTabCloseHandler(closeActiveTab);
    return () => registerReviewFileTabCloseHandler(null);
  }, [
    activeTerminalTabId,
    closeActiveTerminalTab,
    isAgents,
    isFocused,
    isTerminal,
    review.mode,
    review.agentTabs.activeTabId,
    review.tabs,
    review.workspaceFiles,
  ]);

  useEffect(() => {
    if (!isFocused || review.tabs) return undefined;
    if (review.mode !== "files") return undefined;
    const activePath = review.workspaceFiles.activeTabPath;
    if (!activePath) return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "w") return;
      if (event.isComposing || event.repeat) return;
      const panel = panelRef.current;
      if (!panel || !(event.target instanceof Node) || !panel.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      review.workspaceFiles.closeTab(activePath);
    };
    document.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => document.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [isFocused, review.mode, review.tabs, review.workspaceFiles]);

  // Captures the listener-removal + body-style-reset for any drag currently
  // in flight; the unmount cleanup below replays it so a mid-drag unmount
  // doesn't leave document-level listeners or a frozen cursor behind.
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    [],
  );

  const handleResizeMouseDown = (e: ReactMouseEvent): void => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = effectiveLeftColumnWidth;
    // Touching the divider at all pins the width: from here the panel keeps the
    // user's number instead of re-deriving a share of its own width.
    let latest = startW;
    const maxW = maxLeftColumnWidth(panelRef.current?.clientWidth ?? 800);
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const onMove = (me: MouseEvent) => {
      latest = Math.max(LEFT_COL_MIN, Math.min(startW + me.clientX - startX, maxW));
      setLeftColumnWidth(latest);
    };
    const cleanup = () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      dragCleanupRef.current = null;
    };
    const onUp = () => {
      setLeftColumnWidth(latest);
      writeLeftColumnWidth(latest);
      cleanup();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    dragCleanupRef.current = cleanup;
  };

  // Only sequence a single checkout. Linked folders own independent
  // selections and a different base, so never step across that boundary.
  const singleSource =
    isChanges && !projectFolderChanges?.selection && !projectFolderChanges?.groups.length;
  const roots = useMemo(
    () => (singleSource ? buildChangesTree(review.files) : undefined),
    [singleSource, review.files],
  );
  const paths = useMemo(() => (roots ? changedPaths(roots) : []), [roots]);
  const fileIndex = selectedFile ? paths.indexOf(selectedFile.path) : -1;
  const previousFile = fileIndex > 0 ? paths[fileIndex - 1] : null;
  const nextFile = fileIndex >= 0 ? paths[fileIndex + 1] : null;
  useEffect(() => {
    if (!singleSource || !treeVisible || !selectedFile?.path) return;
    panelRef.current
      ?.querySelector('.changes-tree-file[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [singleSource, treeVisible, selectedFile?.path, stacked]);
  const expandedFilePath =
    selectedFile && collapsedDiffPath !== selectedFile.path ? selectedFile.path : null;
  const sourceLabel = review.workspaceFiles.rootPath?.split("/").filter(Boolean).pop() ?? "Files";
  const entryCountLabel = `${review.workspaceFiles.entries.length} file${
    review.workspaceFiles.entries.length === 1 ? "" : "s"
  }`;
  const saveStatusLabel =
    review.workspaceFiles.saveState === "saving"
      ? "Saving…"
      : review.workspaceFiles.isDirty
        ? "Unsaved"
        : null;

  const toggleChangedFile = (filePath: string): void => {
    projectFolderChanges?.clearSelection();
    setCollapsedDiffPath(null);
    review.openFile(filePath);
  };

  // ⌘S has no button of its own. The editor's Mod-s keymap covers a focused
  // CodeMirror; this catches the rest of Files mode — the tab strip and the
  // tree are siblings of the preview, so a handler on the preview alone misses
  // them and the save silently never happens.
  const files = review.workspaceFiles;
  const lineCount = useMemo(
    () => (files.buffer === null ? null : countLines(files.buffer)),
    [files.buffer],
  );
  const handleFilesModeKeyShortcut = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (mode !== "files") return;
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      if (files.canEdit && files.isDirty && files.saveState !== "saving") void files.saveFile();
      return;
    }
    if (key === "w" && files.activeTabPath) {
      event.preventDefault();
      if (review.tabs && tab) review.tabs.close(tab.id);
      else files.closeTab(files.activeTabPath);
    }
  };

  const panePosition = paneIndex === 0 ? "top" : "bottom";

  return (
    <section
      className="review-panel-pane"
      // The agent window's chat scale is about reading the transcript. The
      // review panel is sidebar-class chrome — files, changes, and the diff
      // code between them — so it holds the app-chrome scale, matching the
      // left sidebar and the workspace card. See tokens.css.
      data-type-scale="chrome"
      data-wide={panelWidth >= PANEL_WIDE_BREAKPOINT ? "true" : "false"}
      data-pane-index={paneIndex}
      data-pane-position={panePosition}
      aria-label={
        isSplit
          ? `${panePosition === "top" ? "Top" : "Bottom"} review pane`
          : "Review panel content"
      }
      ref={panelRef}
      style={paneSize ? { flexBasis: paneSize } : undefined}
      onFocusCapture={() => review.focusPane(paneIndex)}
      onPointerDownCapture={() => review.focusPane(paneIndex)}
    >
      {!review.tabs || isSplit ? (
        <div className="review-toolbar" data-resource-tabs={Boolean(review.tabs)}>
          <div className="review-toolbar-titles">
            {review.tabs ? (
              isChanges ? null : (
                <span className="review-pane-label">{tabLabel ?? sourceLabel}</span>
              )
            ) : (
              <ReviewModeTabs
                activeMode={mode}
                agentCount={agentRoster?.running ?? 0}
                hasAgents={Boolean(agents)}
                hasBrowser={hasBrowser}
                onOpenArtifacts={
                  artifactsEnabled && hasBrowser
                    ? () => {
                        review.setMode("browser");
                        review.openBrowser("https://claude.ai/artifacts");
                      }
                    : undefined
                }
                hasTerminal={Boolean(terminalWorkspaceId)}
                onDragEnd={onTabDragEnd}
                onDragStart={onTabDragStart}
                onSelectMode={review.setMode}
                onSplitBelow={(splitMode) => review.splitMode(splitMode, "bottom")}
                terminalCount={terminalTabs.tabs.length}
              />
            )}
          </div>
          <div className="review-toolbar-actions">
            {!review.tabs || isSplit ? (
              <button
                className="small-icon"
                type="button"
                title={isSplit ? `Close ${panePosition} pane` : "Close review"}
                aria-label={isSplit ? `Close ${panePosition} pane` : "Close review"}
                onClick={review.closePanel}
              >
                {isSplit ? <X size={15} /> : <PanelRightClose size={16} strokeWidth={1.75} />}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {isFileSurface ? (
        <div className="review-navigator">
          <button
            type="button"
            className="review-tree-toggle"
            aria-expanded={treeVisible}
            aria-controls={treeId}
            title={treeVisible ? "Hide file list" : "Show file list"}
            onClick={() =>
              setHiddenTrees((hidden) => ({ ...hidden, [treeMode]: !hidden[treeMode] }))
            }
          >
            <PanelLeft size={15} aria-hidden="true" />
            <span>{isChanges ? "Changed files" : "File explorer"}</span>
          </button>
          {singleSource && review.files.length > 0 ? (
            <span className="review-branch-count" aria-label="Total changes" role="group">
              {fileIndex < 0 || paths.length === 1 ? (
                <span>
                  {paths.length} {paths.length === 1 ? "file" : "files"}
                </span>
              ) : null}
              <ChangeCount additions={totals.additions} deletions={totals.deletions} />
            </span>
          ) : null}
          {fileIndex >= 0 && review.files.length > 1 ? (
            <div className="review-stepper">
              <button
                type="button"
                className="small-icon"
                disabled={!previousFile}
                aria-label="Previous changed file"
                title={previousFile ?? undefined}
                onClick={() => previousFile && toggleChangedFile(previousFile)}
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
              <span aria-live="polite">
                {fileIndex + 1} of {review.files.length}
              </span>
              <button
                type="button"
                className="small-icon"
                disabled={!nextFile}
                aria-label="Next changed file"
                title={nextFile ?? undefined}
                onClick={() => nextFile && toggleChangedFile(nextFile)}
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      <div
        data-stacked={stacked ? "true" : undefined}
        className={
          isChanges
            ? "review-body review-body-changes"
            : isAgents
              ? "review-body review-body-agents"
              : isBrowser
                ? "review-body review-body-browser"
                : isTerminal
                  ? "review-body review-body-terminal"
                  : "review-body"
        }
        data-testid="review-body"
        onKeyDown={handleFilesModeKeyShortcut}
      >
        {isNew ? (
          <ReviewNewTab
            hasAgents={Boolean(agents)}
            hasTerminal={Boolean(terminalWorkspaceId)}
            hasSideChat={Boolean(sideChat)}
            hasBrowser={hasBrowser}
            artifactsEnabled={artifactsEnabled}
            onBrowse={(url) => review.tabs?.openBrowser(url)}
            onOpen={(tool) => {
              if (tool === "terminal") review.tabs?.openTerminal();
              else if (tool === "artifacts")
                review.tabs?.openBrowser("https://claude.ai/artifacts");
              else review.tabs?.openTool(tool);
            }}
          />
        ) : null}
        {isSideChat && sideChat ? (
          <ReviewSideChat
            key={tab?.id}
            context={sideChat}
            draftKey={tab?.id}
            formState={sideChatFormState}
            onFormStateChange={onSideChatFormStateChange}
            sessionId={tab?.kind === "side-chat" ? tab.sessionId : undefined}
            workspaceId={tab?.kind === "side-chat" ? tab.workspaceId : undefined}
            isFocused={isFocused}
            onLaunched={(launched) =>
              review.tabs?.openSideChat(launched.sessionId, launched.workspaceId, tab?.id)
            }
          />
        ) : null}
        {isSideChat && !sideChat ? (
          <p className="review-empty" role="status">
            Side chat is unavailable here.
          </p>
        ) : null}
        {isBrowser ? (
          tab?.kind === "browser" || review.browserOwner ? (
            <BrowserPanel
              scopeId={review.browserScopeId}
              controlledTabId={tab?.kind === "browser" ? tab.browserTabId : undefined}
              hideTabStrip={Boolean(review.tabs)}
              onOpenTab={review.tabs?.selectBrowserTab}
              onNewTab={review.tabs ? () => review.tabs?.openTool("new") : undefined}
              onReopenTab={review.tabs?.reopenClosed}
              onCycleTab={
                review.tabs
                  ? (direction) => {
                      const items = review.tabs!.items;
                      const index = items.findIndex((item) => item.id === tab?.id);
                      const next = items[(index + direction + items.length) % items.length];
                      if (next) review.tabs!.select(next.id);
                    }
                  : undefined
              }
              onCloseTab={tab ? () => review.tabs?.close(tab.id) : undefined}
              isFocused={isFocused}
              url={review.browserRequest?.url ?? ""}
              requestSeq={review.browserRequest?.seq}
              requestTabId={review.browserRequest?.tabId}
              requestNewTab={review.browserRequest?.newTab}
              onRequestHandled={review.handleBrowserRequest}
              panePosition={panePosition}
              onClose={review.closePanel}
            />
          ) : (
            // Another panel showing this same scope holds its native webview.
            <div className="review-empty">
              <span className="review-empty-mark" aria-hidden="true">
                ↗
              </span>
              <span>The browser moved to another pane.</span>
              <button
                type="button"
                className="review-empty-action"
                onClick={() => review.openBrowser()}
              >
                Show here
              </button>
            </div>
          )
        ) : null}
        {terminalMounted && terminalWorkspaceId ? (
          <Suspense fallback={null}>
            <div
              className="review-terminal-mount"
              data-testid="review-terminal-mount"
              hidden={!isTerminal}
            >
              <TerminalTabsPanel
                key={terminalWorkspaceId}
                workspaceId={terminalWorkspaceId}
                controlledTabId={tab?.kind === "terminal" ? tab.terminalTabId : undefined}
                visible={isTerminal}
                cwdLabel={review.workspaceFiles.rootPath}
              />
            </div>
          </Suspense>
        ) : null}
        {isAgents && agents ? (
          <AgentsView
            events={agents.events}
            defaultToolCallsDisplay={agents.defaultToolCallsDisplay}
            defaultToolCallGroupsExpanded={agents.defaultToolCallGroupsExpanded}
            thinkingDisplay={agents.thinkingDisplay}
            isFocused={isFocused}
            parentSession={agents.parentSession}
            agentTabs={review.agentTabs}
            onDiscoverTabs={review.agentTabs.openTabs}
            workspace={agents.workspace}
            onLoadAgentEvents={agents.onLoadAgentEvents}
            onLoadSessionEvents={agents.onLoadSessionEvents}
            onOpenAgent={agents.onOpenAgent}
            onOpenDiff={review.openFile}
            onOpenFile={review.openInFilesView}
            onOpenReview={review.openChangesPanel}
            multitasks={agents.multitasks}
            pendingMessages={agents.pendingMessages}
            onCancelQueuedMessage={agents.onCancelQueuedMessage}
            onClearSession={agents.onClearSession}
            onOpenFullChat={agents.onOpenFullChat}
            onSendQueuedMessageNow={agents.onSendQueuedMessageNow}
            onSendSessionInput={agents.onSendSessionInput}
            onTerminateSession={agents.onTerminateSession}
          />
        ) : null}
        {!isFileSurface ? null : (
          <>
            <div
              className="review-list-col"
              data-testid="review-list-col"
              id={treeId}
              hidden={!treeVisible}
              data-empty={singleSource && paths.length === 0 ? "true" : undefined}
              style={stacked ? undefined : { width: effectiveLeftColumnWidth }}
            >
              {isChanges ? (
                <>
                  {projectFolderChanges && projectFolderChanges.groups.length > 0 ? (
                    <details
                      className="project-folder-change-group project-folder-change-working"
                      open
                    >
                      <summary title={review.workspaceFiles.rootPath ?? undefined}>
                        <ChevronRight
                          className="project-folder-change-chevron"
                          size={12}
                          aria-hidden="true"
                        />
                        <Folder size={14} aria-hidden="true" />
                        <span className="project-folder-change-name">{sourceLabel}</span>
                        {review.filesState === "loading" || review.filesState === "error" ? (
                          <span className="project-folder-change-total">
                            {review.filesState === "loading" ? "Loading…" : "Unavailable"}
                          </span>
                        ) : null}
                      </summary>
                      {review.files.length > 0 ? (
                        <ChangesTree
                          files={review.files}
                          selectedPath={
                            projectFolderChanges.selection ? null : review.selectedFilePath
                          }
                          onSelectFile={toggleChangedFile}
                          onRefresh={() => {
                            review.refreshChanges();
                            projectFolderChanges.refresh();
                          }}
                          onOpenInFiles={review.openInFilesView}
                        />
                      ) : null}
                    </details>
                  ) : (
                    <ChangesTree
                      roots={roots}
                      files={review.files}
                      selectedPath={
                        projectFolderChanges?.selection ? null : review.selectedFilePath
                      }
                      onSelectFile={toggleChangedFile}
                      onRefresh={() => {
                        review.refreshChanges();
                        projectFolderChanges?.refresh();
                      }}
                      onOpenInFiles={review.openInFilesView}
                    />
                  )}
                  {projectFolderChanges ? (
                    <ProjectFolderChangesList state={projectFolderChanges} />
                  ) : null}
                </>
              ) : (
                <WorkspaceTree state={files} toolbar={{ onRefresh: files.refreshList }} />
              )}
            </div>
            <div
              className="review-resize-handle"
              hidden={!treeVisible || stacked}
              role="separator"
              aria-orientation="vertical"
              aria-label={isChanges ? "Resize changed files width" : "Resize file list width"}
              onMouseDown={handleResizeMouseDown}
            />
          </>
        )}
        {!isFileSurface ? null : (
          <div
            className={
              isChanges ? "review-diff review-diff-changes" : "review-diff review-diff-files"
            }
            data-testid="review-diff"
          >
            {isChanges ? (
              projectFolderChanges?.selection ? (
                <ProjectFolderChangesDiff state={projectFolderChanges} />
              ) : (
                <>
                  {review.filesState === "error" && (
                    <p className="review-empty review-error" role="alert">
                      {review.filesError ?? "Couldn't load changed files."}
                    </p>
                  )}
                  {review.filesState === "ready" && review.files.length === 0 ? (
                    <p className="review-changes-placeholder">
                      {projectFolderChanges?.groups.some((group) => group.files.length > 0)
                        ? "Select a file to view changes."
                        : "No changes on this branch."}
                    </p>
                  ) : null}
                  {selectedFile ? (
                    <>
                      <div className="review-diff-heading">
                        <span className="review-diff-heading-icon" aria-hidden="true">
                          <FileIcon
                            fileName={fileBasename(selectedFile.path)}
                            autoAssign
                            editFileNameData={SPECIAL_FILE_ICONS}
                            width={14}
                            height={14}
                          />
                        </span>
                        <span className="review-diff-heading-path" title={selectedFile.path}>
                          <span>
                            {selectedFile.path.slice(0, -fileBasename(selectedFile.path).length)}
                          </span>
                          <strong>{fileBasename(selectedFile.path)}</strong>
                        </span>
                        <ChangeCount
                          additions={selectedFile.additions}
                          deletions={selectedFile.deletions}
                        />
                        <span className="review-diff-heading-actions">
                          <button
                            className="small-icon"
                            type="button"
                            title={
                              copyPathState === "copied"
                                ? "Copied path"
                                : copyPathState === "failed"
                                  ? "Could not copy path"
                                  : "Copy path"
                            }
                            aria-label={`Copy ${selectedFile.path} path`}
                            onClick={() => void copyPath(selectedFile.path)}
                          >
                            <Copy size={13} aria-hidden="true" />
                          </button>
                          <button
                            className="small-icon review-diff-collapse"
                            type="button"
                            data-collapsed={expandedFilePath ? undefined : "true"}
                            title={expandedFilePath ? "Collapse diff" : "Expand diff"}
                            aria-label={`${expandedFilePath ? "Collapse" : "Expand"} ${selectedFile.path} diff`}
                            aria-expanded={Boolean(expandedFilePath)}
                            onClick={() =>
                              setCollapsedDiffPath((current) =>
                                current === selectedFile.path ? null : selectedFile.path,
                              )
                            }
                          >
                            <ChevronDown size={13} aria-hidden="true" />
                          </button>
                          <button
                            className="small-icon"
                            type="button"
                            title={`Open ${selectedFile.path} in Files view`}
                            aria-label={`Open ${selectedFile.path} in Files view`}
                            onClick={() => review.openInFilesView(selectedFile.path)}
                          >
                            <FolderOpen size={14} aria-hidden="true" />
                          </button>
                        </span>
                      </div>
                      {expandedFilePath ? (
                        <div className="review-diff-scroll" data-testid="review-diff-scroll">
                          {review.diffState === "loading" ? (
                            <LinesSkeleton
                              rows={14}
                              label="Loading diff"
                              className="review-diff-skeleton"
                            />
                          ) : null}
                          {review.diffState === "error" ? (
                            <p className="review-empty review-error" role="alert">
                              <span className="review-empty-mark" aria-hidden="true">
                                !
                              </span>
                              <span>{review.diffError ?? "Couldn't load this diff."}</span>
                            </p>
                          ) : null}
                          {review.diffState === "ready" && diffBlocks.length === 0 ? (
                            <p className="review-empty">
                              <span className="review-empty-mark" aria-hidden="true">
                                ∅
                              </span>
                              <span>No textual diff.</span>
                            </p>
                          ) : null}
                          {review.diffState === "ready" && diffBlocks.length > 0 ? (
                            <DiffBlocks
                              blocks={diffBlocks}
                              filePath={selectedFile.path}
                              presentation="review"
                              onAddComment={onAddDiffNote ? addDiffNote : undefined}
                              onExpandContext={review.expandDiffContext}
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </>
              )
            ) : (
              <>
                {!review.tabs ? <FileTabStrip state={review.workspaceFiles} /> : null}
                <FilePreview state={files} onCursorChange={setCursor} />
              </>
            )}
          </div>
        )}
      </div>
      {mode !== "files" ? null : (
        <footer className="review-status-bar" aria-label="File status">
          <span className="review-status-path" title={files.selectedPath ?? sourceLabel}>
            {files.selectedPath ?? entryCountLabel}
          </span>
          <span className="review-status-meta">
            {saveStatusLabel ? (
              <span className="review-status-save" data-state={files.saveState}>
                {saveStatusLabel}
              </span>
            ) : null}
            {files.selectedPath ? <span>{languageLabelFor(files.selectedPath)}</span> : null}
            {lineCount === null ? null : (
              <span>
                {lineCount} {lineCount === 1 ? "line" : "lines"}
              </span>
            )}
            {cursor ? (
              <span>
                Ln {cursor.line}, Col {cursor.column}
              </span>
            ) : null}
          </span>
        </footer>
      )}
    </section>
  );
}

export function ReviewPanel({
  agents,
  sideChat,
  isFocused = true,
  onAddDiffNote,
  onResizePanelMouseDown,
  isExpanded = false,
  returningToApproval = false,
  onToggleExpanded,
  review,
}: {
  agents?: AgentsPanelContext;
  sideChat?: ReviewSideChatContext;
  isFocused?: boolean;
  onAddDiffNote?: (input: DiffNoteInput) => void;
  onResizePanelMouseDown?: (event: ReactMouseEvent) => void;
  isExpanded?: boolean;
  returningToApproval?: boolean;
  onToggleExpanded?: () => void;
  review: ReviewState;
}): JSX.Element {
  const artifactsEnabled = useContext(ClaudeArtifactsContext);
  const browserTabs = useSyncExternalStore(subscribeBrowserTabs, () =>
    getBrowserTabs(review.browserScopeId),
  );
  const terminalState = useSyncExternalStore(subscribeTerminalTabs, () =>
    getWorkspaceTerminalState(review.terminalWorkspaceId),
  );
  const tabs = review.tabs;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [sideChatForms, setSideChatForms] = useState<Record<string, ReviewSideChatFormState>>({});
  useEffect(() => {
    const formIds = new Set(
      (tabs?.items ?? [])
        .filter((tab) => tab.kind === "tool" && tab.mode === "side-chat")
        .map((tab) => tab.id),
    );
    setSideChatForms((current) =>
      Object.keys(current).some((id) => !formIds.has(id))
        ? Object.fromEntries(Object.entries(current).filter(([id]) => formIds.has(id)))
        : current,
    );
  }, [tabs?.items]);
  const tabItems: ReviewTabItem[] = (tabs?.items ?? []).map((tab) => {
    switch (tab.kind) {
      case "tool":
        return {
          id: tab.id,
          kind: tab.mode,
          label:
            tab.mode === "new"
              ? "New tab"
              : tab.mode === "side-chat"
                ? "Side chat"
                : `${tab.mode[0].toUpperCase()}${tab.mode.slice(1)}`,
        };
      case "browser": {
        const browser = browserTabs.find((item) => item.id === tab.browserTabId);
        let host = "Browser";
        try {
          host = new URL(browser?.url ?? "").hostname || host;
        } catch {
          /* The registry may still be hydrating. */
        }
        return {
          id: tab.id,
          kind: "browser",
          label: browser?.title || host,
          title: browser?.url,
          loading: browser?.loading,
        };
      }
      case "side-chat":
        return {
          id: tab.id,
          kind: "side-chat",
          label: sideChat?.workspacesById.get(tab.workspaceId)?.taskLabel || "Side chat",
        };
      case "file":
        return {
          id: tab.id,
          kind: "file",
          label: fileBasename(tab.path),
          title: tab.path,
          dirty: review.workspaceFiles.tabs.find((item) => item.path === tab.path)?.isDirty,
        };
      case "terminal":
        return {
          id: tab.id,
          kind: "terminal",
          label:
            terminalState.tabs.find((item) => item.id === tab.terminalTabId)?.label ?? "Terminal",
        };
    }
  });
  const activeTabId = tabs?.paneTabIds[tabs.activeIndex] ?? null;
  const panelElementRef = useRef<HTMLElement>(null);
  const returnRef = useRef<HTMLButtonElement>(null);
  const scope =
    review.mode === "changes" &&
    !review.projectFolderChanges?.selection &&
    agents?.workspace?.kind === "git"
      ? agents.workspace
      : null;
  useEffect(() => {
    if (returningToApproval) returnRef.current?.focus();
  }, [returningToApproval]);
  useEffect(() => {
    if (!tabs || !isFocused) return;
    registerReviewFileTabCloseHandler(() => {
      if (activeTabId) tabs.close(activeTabId);
    });
    return () => registerReviewFileTabCloseHandler(null);
  }, [activeTabId, isFocused, tabs]);
  const openTabFromShortcut = (reopen: boolean): void => {
    if (!tabs) return;
    if (reopen) tabs.reopenClosed();
    else tabs.openTool("new");
  };
  const openTabFromShortcutRef = useRef(openTabFromShortcut);
  openTabFromShortcutRef.current = openTabFromShortcut;
  // ⌘T and ⌘⇧T act on the focused chat's panel wherever keyboard focus is.
  // Requiring focus inside the panel made them depend on where the last click
  // landed: macOS WebKit does not focus a button on click, so picking a file in
  // the Changes tree left focus in the composer and ⌘T did nothing. Keys from
  // inside the panel still go through handlePanelKeys below; a dialog keeps
  // the key for itself.
  const hasTabs = tabs !== undefined;
  useEffect(() => {
    if (!hasTabs || !isFocused) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "t")
        return;
      const panel = panelElementRef.current;
      if (!panel || (event.target instanceof Node && panel.contains(event.target))) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      openTabFromShortcutRef.current(event.shiftKey);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [hasTabs, isFocused]);
  const handlePanelKeys = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (!tabs || event.defaultPrevented || event.nativeEvent.isComposing || event.repeat) return;
    if (event.metaKey || event.ctrlKey) {
      const key = event.key.toLowerCase();
      if (key === "w" && !event.shiftKey && !event.altKey && activeTabId) {
        event.preventDefault();
        event.stopPropagation();
        tabs.close(activeTabId);
      } else if (key === "t" && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        openTabFromShortcut(event.shiftKey);
      } else if (event.ctrlKey && key === "tab" && tabs.items.length > 1) {
        event.preventDefault();
        event.stopPropagation();
        const index = tabs.items.findIndex((tab) => tab.id === activeTabId);
        const next =
          tabs.items[(index + (event.shiftKey ? -1 : 1) + tabs.items.length) % tabs.items.length];
        if (next) tabs.select(next.id);
      }
    }
  };
  const panelDragId = useId();
  const stackRef = useRef<HTMLDivElement>(null);
  const splitCleanupRef = useRef<(() => void) | null>(null);
  const pendingTabFocusRef = useRef<{ index: 0 | 1; mode: ReviewPanelMode } | null>(null);
  const [draggedMode, setDraggedMode] = useState<ReviewPanelMode | null>(null);
  const [dropPosition, setDropPosition] = useState<"top" | "bottom" | null>(null);
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const isSplit = review.layout.modes.length === 2;
  const terminalPaneIndex = review.layout.modes.indexOf("terminal");
  const terminalMountIndex = (terminalPaneIndex >= 0 ? terminalPaneIndex : 0) as 0 | 1;

  useLayoutEffect(() => {
    const pending = pendingTabFocusRef.current;
    if (!pending || review.layout.modes[pending.index] !== pending.mode) return;
    pendingTabFocusRef.current = null;
    const label = `${pending.mode[0].toUpperCase()}${pending.mode.slice(1)}`;
    stackRef.current
      ?.querySelector<HTMLButtonElement>(
        `[data-pane-index="${pending.index}"] [role="tab"][aria-label="${label}"]`,
      )
      ?.focus();
  }, [review.layout.modes]);

  useEffect(
    () => () => {
      splitCleanupRef.current?.();
      splitCleanupRef.current = null;
    },
    [],
  );

  const clearTabDrag = (): void => {
    setDraggedMode(null);
    setDropPosition(null);
  };

  const handleTabDragStart = (
    mode: ReviewPanelMode,
    event: ReactDragEvent<HTMLButtonElement>,
  ): void => {
    setDraggedMode(mode);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      REVIEW_MODE_DRAG_MIME,
      JSON.stringify({ mode, panelId: panelDragId }),
    );
  };

  const acceptsCurrentDrag = (event: ReactDragEvent<HTMLDivElement>): boolean =>
    draggedMode !== null && Array.from(event.dataTransfer.types).includes(REVIEW_MODE_DRAG_MIME);

  const updateDropPosition = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!acceptsCurrentDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const bounds = event.currentTarget.getBoundingClientRect();
    setDropPosition(event.clientY < bounds.top + bounds.height / 2 ? "top" : "bottom");
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!acceptsCurrentDrag(event)) return;
    const position = dropPosition;
    let payload: { mode?: unknown; panelId?: unknown } | null;
    try {
      payload = JSON.parse(event.dataTransfer.getData(REVIEW_MODE_DRAG_MIME)) as {
        mode?: unknown;
        panelId?: unknown;
      };
    } catch {
      payload = null;
    }
    if (!position || payload?.panelId !== panelDragId || !isReviewPanelMode(payload.mode)) {
      clearTabDrag();
      return;
    }
    event.preventDefault();
    review.splitMode(payload.mode, position);
    clearTabDrag();
  };

  const handleDividerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const stack = stackRef.current;
    if (!stack) return;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    setIsResizingSplit(true);
    const onMove = (moveEvent: PointerEvent): void => {
      const bounds = stack.getBoundingClientRect();
      if (bounds.height <= 0) return;
      review.setSplitRatio((moveEvent.clientY - bounds.top) / bounds.height);
    };
    const cleanup = (): void => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", cleanup);
      setIsResizingSplit(false);
      splitCleanupRef.current = null;
    };
    const onUp = (): void => cleanup();
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", cleanup);
    splitCleanupRef.current = cleanup;
  };

  const handleDividerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    let ratio: number | null = null;
    if (event.key === "ArrowUp") ratio = review.layout.ratio - REVIEW_PANEL_RATIO_STEP;
    if (event.key === "ArrowDown") ratio = review.layout.ratio + REVIEW_PANEL_RATIO_STEP;
    if (event.key === "Home") ratio = MIN_REVIEW_SPLIT_RATIO;
    if (event.key === "End") ratio = MAX_REVIEW_SPLIT_RATIO;
    if (ratio === null) return;
    event.preventDefault();
    review.setSplitRatio(ratio);
  };

  return (
    <aside
      className="review-panel"
      data-type-scale="chrome"
      aria-label="Review panel"
      ref={panelElementRef}
      onKeyDown={handlePanelKeys}
    >
      {tabs ? (
        <>
          <div className="review-tabs-header">
            <ReviewTabsBar
              items={tabItems}
              activeId={activeTabId}
              visibleIds={tabs.paneTabIds}
              onSelect={(id) => tabs.select(id)}
              onClose={tabs.close}
              onMove={tabs.move}
              onSplit={tabs.split}
              onOpen={(kind) => {
                if (kind === "browser") tabs.openBrowser();
                else if (kind === "artifacts") tabs.openBrowser("https://claude.ai/artifacts");
                else if (kind === "terminal") tabs.openTerminal();
                else tabs.openTool(kind);
              }}
              onNewTab={() => tabs.openTool("new")}
              onReopen={tabs.reopenClosed}
              canReopen={tabs.canReopen}
              hasAgents={Boolean(agents)}
              hasBrowser={hostsBrowserSurface()}
              hasTerminal={Boolean(review.terminalWorkspaceId)}
              artifactsEnabled={artifactsEnabled}
            />
            {onToggleExpanded ? (
              <button
                type="button"
                className="small-icon review-tabs-hide"
                aria-label={isExpanded ? "Restore panel size" : "Expand panel"}
                aria-pressed={isExpanded}
                title={isExpanded ? "Restore panel size" : "Expand panel"}
                onClick={onToggleExpanded}
              >
                {isExpanded ? (
                  <Minimize2 size={14} strokeWidth={1.75} />
                ) : (
                  <Maximize2 size={14} strokeWidth={1.75} />
                )}
              </button>
            ) : null}
            <button
              type="button"
              className="small-icon review-tabs-hide"
              aria-label="Close review"
              title="Hide panel (⌘B)"
              onClick={review.closePanel}
            >
              <PanelRightClose size={16} strokeWidth={1.75} />
            </button>
          </div>
          {returningToApproval || scope ? (
            <div className="decision-return">
              {returningToApproval ? (
                <button type="button" ref={returnRef} onClick={review.closePanel}>
                  <ShieldQuestion size={15} aria-hidden="true" />
                  Back to approval
                </button>
              ) : null}
              {scope ? (
                <span className="decision-source" title={scope.path}>
                  <GitBranch size={14} aria-hidden="true" />
                  <span>
                    {executionHostLabel()} ·{" "}
                    {scope.branch === scope.baseRef
                      ? `Changes on ${scope.branch}`
                      : `${scope.branch} vs ${scope.baseRef}`}
                  </span>
                </span>
              ) : null}
            </div>
          ) : null}
          <FileTabStrip state={review.workspaceFiles} hideTabs />
        </>
      ) : null}
      {onResizePanelMouseDown ? (
        <div
          className="panel-col-resize-handle"
          aria-hidden="true"
          onMouseDown={onResizePanelMouseDown}
        />
      ) : null}
      <div
        className="review-panel-stack"
        data-split={isSplit ? "true" : "false"}
        role="group"
        aria-label="Review panes"
        ref={stackRef}
        onDragEnter={updateDropPosition}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          setDropPosition(null);
        }}
        onDragOver={updateDropPosition}
        onDrop={handleDrop}
      >
        {review.layout.modes.map((mode, rawIndex) => {
          const paneIndex = rawIndex as 0 | 1;
          const tab = tabs?.items.find((item) => item.id === tabs.paneTabIds[paneIndex]);
          const paneReview: ReviewState = {
            ...review,
            mode,
            closePanel: () => review.closePane(paneIndex),
            setMode: (nextMode) => {
              pendingTabFocusRef.current =
                nextMode === mode ? null : { index: paneIndex, mode: nextMode };
              review.setPaneMode(paneIndex, nextMode);
              if (nextMode === "browser") review.openBrowser();
            },
          };
          return (
            <ReviewPanelPane
              agents={agents}
              sideChat={sideChat}
              sideChatFormState={
                tab
                  ? (sideChatForms[tab.id] ?? { prompt: "", launching: false, error: null })
                  : undefined
              }
              onSideChatFormStateChange={
                tab
                  ? (patch) =>
                      setSideChatForms((current) => {
                        if (
                          !tabsRef.current?.items.some(
                            (item) =>
                              item.id === tab.id &&
                              item.kind === "tool" &&
                              item.mode === "side-chat",
                          )
                        )
                          return current;
                        return {
                          ...current,
                          [tab.id]: {
                            ...(current[tab.id] ?? { prompt: "", launching: false, error: null }),
                            ...patch,
                          },
                        };
                      })
                  : undefined
              }
              isFocused={isFocused && review.layout.activeIndex === paneIndex}
              isSplit={isSplit}
              key={tabs ? `pane-${paneIndex}` : mode}
              tab={tab}
              tabLabel={tabItems.find((item) => item.id === tab?.id)?.label}
              onAddDiffNote={onAddDiffNote}
              onTabDragEnd={clearTabDrag}
              onTabDragStart={handleTabDragStart}
              ownsTerminalMount={paneIndex === terminalMountIndex}
              paneIndex={paneIndex}
              paneSize={
                isSplit && paneIndex === 0 ? `calc(${review.layout.ratio * 100}% - 3px)` : undefined
              }
              review={paneReview}
            />
          );
        })}
        {isSplit ? (
          <div
            className="review-split-divider"
            role="separator"
            aria-label="Resize review panes"
            aria-orientation="horizontal"
            aria-valuemax={MAX_REVIEW_SPLIT_RATIO * 100}
            aria-valuemin={MIN_REVIEW_SPLIT_RATIO * 100}
            aria-valuenow={Math.round(review.layout.ratio * 100)}
            onKeyDown={handleDividerKeyDown}
            onPointerDown={handleDividerPointerDown}
            tabIndex={0}
          />
        ) : null}
        {draggedMode ? (
          <div className="review-split-drop-shield" data-browser-overlay="true">
            {dropPosition ? (
              <div className="review-split-drop-overlay" data-position={dropPosition} role="status">
                <span>{`Show ${draggedMode[0].toUpperCase()}${draggedMode.slice(1)} ${dropPosition === "top" ? "above" : "below"}`}</span>
              </div>
            ) : null}
          </div>
        ) : null}
        {isResizingSplit ? (
          <div
            className="review-split-resize-shield"
            data-browser-overlay="true"
            aria-hidden="true"
          />
        ) : null}
      </div>
    </aside>
  );
}
