import {
  AppWindow,
  Archive,
  Check,
  CornerUpLeft,
  CircleEllipsis,
  CircleX,
  Copy,
  ExternalLink,
  GitFork,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  ListPlus,
  MessageCircle,
  Palette,
  Pencil,
  AlarmClock,
  AlarmClockOff,
  Pin,
  PinOff,
  RefreshCw,
  Workflow,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import type { DetectedIde, IdeId, WorkspaceSummary } from "../../shared/types.js";
import { useAnchoredPopover, type AnchorPoint } from "../hooks/useAnchoredPopover.js";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard.js";
import { useDismissOnOutsideOrEscape } from "../hooks/useDismissOnOutsideOrEscape.js";
import { useMinuteClock } from "../hooks/useMinuteClock.js";
import type { PriorityReasonKind } from "../lib/priority.js";
import {
  verifiedWorkspacePrs,
  workspacePrCountLabel,
  workspacePrimaryPrState,
} from "../lib/sessionPrs.js";
import { resolveSessionIcon, resolveSessionIconColor } from "../lib/sessionIcons.js";
import { snoozeChoices } from "../lib/snooze.js";
import { formatRowAge } from "../lib/rowAge.js";
import { stableHash32 } from "../lib/stableHash.js";
import { beginWorkspacePointerDrag, consumeWorkspaceDragClick } from "../state/workspaceDrag.js";
import { MenuSections } from "./MenuSections.js";
import { SessionIconPicker } from "./SessionIconPicker.js";
import { WorkingNest } from "./WorkingNest.js";

// Human phrasing appended to the row title when the row sits in the sidebar's
// Priority section, so screen readers (and tests) hear why it floated up. It
// names the strongest reason the row holds, which is also what ranked it.
const PRIORITY_TITLE: Record<PriorityReasonKind, string> = {
  "approval-needed": "needs approval",
  "question-asked": "asked you a question",
  blocked: "waiting for input",
  failed: "failed",
  "ci-red": "checks failing",
  "review-ready": "ready for review",
  "pr-open": "pull request open",
};

// The reasons that read as "the agent stopped and is waiting on you". They
// take the marker cell ahead of everything, including a turn in flight.
function isAwaitingReply(reason: PriorityReasonKind | undefined): boolean {
  return reason === "approval-needed" || reason === "blocked" || reason === "question-asked";
}

export interface WorkspaceClickModifiers {
  ctrlOrMeta: boolean;
  alt: boolean;
}

export type SidebarSessionRowProps = {
  showTimestamp?: boolean;
  workspace: WorkspaceSummary;
  childrenExpanded?: boolean;
  childCount?: number;
  childActivity?: string;
  onToggleChildren?: (workspaceId: string) => void;
  onDetach?: (workspaceId: string) => void;
  isSelected: boolean;
  isOpenInGrid: boolean;
  canDragToGrid: boolean;
  onOpenWorkspaceChat: (workspaceId: string, modifiers: WorkspaceClickModifiers) => void;
  onArchiveWorkspace: (workspaceId: string) => void;
  onOpenInIde: (workspaceId: string, ide: IdeId, options?: { pinAsDefault?: boolean }) => void;
  /** Tears the chat off into a desktop window of its own. */
  onOpenInWindow?: (workspaceId: string) => void;
  onTogglePin?: (workspaceId: string, pinned: boolean) => void;
  onRename?: (workspaceId: string, taskLabel: string) => void;
  onFork?: (workspaceId: string) => void;
  detectedIdes: DetectedIde[];
  defaultIde: IdeId | null;
  /**
   * Second row line under the label — the owning project's name. Set on rows
   * whose group doesn't already name the project (Priority, Pinned, date
   * view) while the Priority section is enabled.
   */
  subtitle?: string | null;
  /** Provider name shown as a small marker when this session was synced from
   *  that agent's own history rather than started in Argmax. */
  importedProvider?: string | null;
  /** Task label of the chat whose agent launched this one, when that chat is
   *  still in the snapshot. Delegated work says who delegated it instead of
   *  reading as something the user started. */
  launchedByLabel?: string | null;
  /** Name of the arc this chat is a member of, when it has one. Renders a
   *  small marker so a chat inside a larger body of work reads as part of
   *  it rather than a stray one-off. */
  arcLabel?: string | null;
  /** Set when the row renders inside the Priority section: why it floated up. */
  priorityReason?: PriorityReasonKind;
  /** A turn in flight on this workspace, or in a multitask its chat dispatched.
   *  A multitask has no row of its own, so this row carries its motion too —
   *  work in the checkout does not stop being work because a sibling is doing
   *  it (lib/priority.ts). */
  isWorking?: boolean;
  hasUnreadResponse?: boolean;
  /** Priority rows only — right-click "Mark Done" drops the row back to its group. */
  onRemoveFromPriority?: (workspaceId: string) => void;
  /** Non-priority rows — right-click "Add to Priority" floats the row manually. */
  onAddToPriority?: (workspaceId: string) => void;
  /** Right-click "Snooze …" — moves the row to the snooze shelf until `until`. */
  onSnooze?: (workspaceId: string, until: string) => void;
  /** Right-click "Unsnooze" on a shelved row — returns it to its section now. */
  onUnsnooze?: (workspaceId: string) => void;
  /** Right-click "Edit Icon" — both values null clears the custom glyph. */
  onSetIcon?: (workspaceId: string, icon: string | null, iconColor: string | null) => void;
  /** Right-click "Copy IDs" puts this block on the clipboard: the session,
   *  provider-conversation, and workspace ids a user hands to another agent
   *  ("message session …") or pastes into a bug report. */
  copyableIds?: string;
  /** Right-click "Sync Now" on an imported row — runs one session-sync sweep
   *  so continuations made in the provider CLI appear immediately. */
  onSyncNow?: () => void;
};

// Leading glyph for a session row, rendered only when the row carries a live
// signal (see statusOverlayFor). A turn in flight takes precedence over
// everything: the marker becomes a nest of four dots cycling out of phase so
// live agent activity reads at a glance, then reverts to the icons below when
// the turn ends. Otherwise a live pull request wins over session state: a
// merged PR shows a violet merge glyph, an open PR a green pull-request glyph.
// With no PR (or a closed one) a failed session shows a red cross.
function StatusMarker({
  working,
  prState,
  priorityReason,
  phaseKey,
}: {
  working: boolean;
  prState?: string | null;
  priorityReason?: PriorityReasonKind;
  phaseKey: string;
}): JSX.Element {
  // In the Priority section an input-starved session outranks everything —
  // the whole point of the row is "the agent is stalled on you". The "…"
  // ring (a typing indicator's idiom: the conversation awaits your reply, no
  // alarm implied) wins even over the working ring, since approvals arrive
  // mid-turn. It keeps the default muted marker color on purpose — the
  // fallback check ring would read "done", but this isn't a warning either.
  if (isAwaitingReply(priorityReason)) {
    return (
      <CircleEllipsis
        size={14}
        aria-hidden
        className="status-marker"
        data-testid="status-marker"
        data-attention={priorityReason}
      />
    );
  }
  if (working) {
    // The shared working nest, sized to the 14px marker box. It is the same mark
    // and motion an agent tab and a sub-agent launch row show while they run.
    return <WorkingNest active className="status-marker" size={14} phaseKey={phaseKey} />;
  }
  if (prState === "MERGED") {
    return (
      <GitMerge
        size={14}
        aria-hidden
        className="status-marker"
        data-testid="status-marker"
        data-pr="merged"
      />
    );
  }
  if (prState === "OPEN") {
    return (
      <GitPullRequest
        size={14}
        aria-hidden
        className="status-marker"
        data-testid="status-marker"
        data-pr="open"
      />
    );
  }
  if (prState === "CLOSED") {
    return (
      <GitPullRequestClosed
        size={14}
        aria-hidden
        className="status-marker"
        data-testid="status-marker"
        data-pr="closed"
      />
    );
  }
  return <CircleX size={14} aria-hidden className="status-marker" data-testid="status-marker" />;
}

/**
 * Which live signal the row has to keep showing, in the same precedence order
 * StatusMarker uses. `null` means the row is calm: a custom icon stands alone,
 * and a row without one shows no leading glyph at all.
 */
type StatusOverlay = "awaiting" | "working" | "pr-merged" | "pr-open" | "pr-closed" | "failed";

function statusOverlayFor({
  working,
  state,
  prState,
  priorityReason,
}: {
  working: boolean;
  state: WorkspaceSummary["state"];
  prState?: string | null;
  priorityReason?: PriorityReasonKind;
}): StatusOverlay | null {
  if (isAwaitingReply(priorityReason)) return "awaiting";
  if (working) return "working";
  if (prState === "MERGED") return "pr-merged";
  if (prState === "OPEN") return "pr-open";
  if (prState === "CLOSED") return "pr-closed";
  // "archive-failed" borrows the failed cross: the row survived an archive
  // attempt (a process refused to terminate) and needs a retry.
  return state === "failed" || state === "archive-failed" ? "failed" : null;
}

/**
 * A user-chosen icon replaces the status marker as the row's leading glyph, so
 * live state moves to a small corner dot on the icon. Nothing is lost: the dot
 * carries the same awaiting / failed / PR signal in the same colors. A turn in
 * flight is the exception. The row hands the cell back to StatusMarker's
 * working nest rather than stacking a pulsing dot on the glyph.
 */
function CustomIconMarker({
  icon,
  iconColor,
  overlay,
}: {
  icon: string;
  iconColor: string | null | undefined;
  overlay: Exclude<StatusOverlay, "working"> | null;
}): JSX.Element | null {
  const Glyph = resolveSessionIcon(icon);
  if (!Glyph) return null;
  return (
    <span
      className="session-custom-icon"
      data-testid="session-custom-icon"
      data-icon-color={resolveSessionIconColor(iconColor)}
      aria-hidden="true"
    >
      <Glyph size={14} data-testid="session-custom-icon-glyph" />
      {overlay ? (
        <span
          className="session-custom-icon-overlay"
          data-testid="session-custom-icon-overlay"
          data-overlay={overlay}
        />
      ) : null}
    </span>
  );
}

function SessionAge({ lastActivityAt }: { lastActivityAt: string }): JSX.Element | null {
  const age = formatRowAge(lastActivityAt, useMinuteClock());
  return age ? (
    <span className="session-link-age" aria-hidden="true">
      {age}
    </span>
  ) : null;
}

function SidebarSessionRowInner({
  showTimestamp,
  workspace,
  childrenExpanded,
  childCount,
  childActivity,
  onToggleChildren,
  onDetach,
  isSelected,
  isOpenInGrid,
  canDragToGrid,
  onOpenWorkspaceChat,
  onArchiveWorkspace,
  onOpenInIde,
  onOpenInWindow,
  onTogglePin,
  onRename,
  onFork,
  detectedIdes,
  defaultIde,
  subtitle,
  importedProvider,
  launchedByLabel,
  arcLabel,
  priorityReason,
  isWorking,
  hasUnreadResponse,
  onRemoveFromPriority,
  onAddToPriority,
  onSnooze,
  onUnsnooze,
  onSetIcon,
  onSyncNow,
  copyableIds,
}: SidebarSessionRowProps): JSX.Element {
  // Right-click "Rename" → inline edit. The context menu is portaled at the
  // cursor; committing writes the new label through onRename.
  const [contextMenuPoint, setContextMenuPoint] = useState<AnchorPoint | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [draftLabel, setDraftLabel] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const contextMenu = useAnchoredPopover({
    open: contextMenuPoint !== null,
    gutter: 0,
    capHeight: true,
  });
  const { anchorToPoint: anchorContextMenu } = contextMenu;
  const closeContextMenu = (): void => setContextMenuPoint(null);
  const [, copyIds] = useCopyToClipboard();
  useDismissOnOutsideOrEscape(contextMenu.popoverRef, contextMenuPoint !== null, closeContextMenu);

  useEffect(() => {
    anchorContextMenu(contextMenuPoint);
  }, [anchorContextMenu, contextMenuPoint]);

  // Right-click "Edit Icon" → the icon picker replaces the menu at the same
  // point. The picker positions itself against it.
  const [iconPickerPoint, setIconPickerPoint] = useState<AnchorPoint | null>(null);
  const closeIconPicker = useCallback((): void => setIconPickerPoint(null), []);

  // Focus + select the input once it mounts so the user can type immediately.
  useEffect(() => {
    if (isEditing) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [isEditing]);

  const showArchive =
    workspace.state === "complete" ||
    workspace.state === "failed" ||
    workspace.state === "archive-failed" ||
    workspace.state === "cancelled" ||
    workspace.state === "kept" ||
    // A merged chat whose checkout is gone: archiving it only moves it to
    // the Archived section.
    (workspace.state === "archived" && Boolean(workspace.checkoutRemovedAt));

  const hasPath = Boolean(workspace.path);
  const guiIdes = useMemo(
    () => detectedIdes.filter((entry) => entry.id !== "terminal" && entry.id !== "iterm"),
    [detectedIdes],
  );
  const hasIdes = detectedIdes.length > 0;
  const effectiveDefault: IdeId | null =
    defaultIde && detectedIdes.some((entry) => entry.id === defaultIde)
      ? defaultIde
      : guiIdes.length === 1 && guiIdes[0]
        ? guiIdes[0].id
        : null;

  const ideDisabled =
    workspace.state === "archived" || !hasPath || !hasIdes || effectiveDefault === null;
  // Surfaced on the (disabled) menu item so the user learns why it's inert.
  const disabledReason =
    workspace.state === "archived"
      ? workspace.checkoutRemovedAt
        ? "This chat's PR merged and its worktree was removed"
        : "This chat is archived"
      : !hasPath
        ? "Worktree not ready yet"
        : !hasIdes
          ? "No supported IDEs found. Install VS Code, Cursor, Windsurf, or Zed."
          : effectiveDefault === null
            ? "Set a default IDE in Settings → Handoff"
            : null;
  const defaultIdeLabel =
    effectiveDefault != null
      ? (detectedIdes.find((entry) => entry.id === effectiveDefault)?.label ?? effectiveDefault)
      : null;

  const displayLabel = workspace.taskLabel.trim() || workspace.branch || "Untitled chat";
  // The marker and title name the session's primary PR — the same one the
  // card header and the git menu act on — so pinning a PR there moves this
  // glyph too.
  const primaryPrState = workspacePrimaryPrState(workspace);
  const verifiedPrs = verifiedWorkspacePrs(workspace);
  const primaryPr = verifiedPrs.find((pr) => pr.isPrimary) ?? verifiedPrs[0] ?? null;
  const prCountLabel = workspacePrCountLabel(workspace);
  const prCountBadge =
    verifiedPrs.length > 1 && prCountLabel ? (
      <span
        className="session-pr-count"
        aria-label={`${verifiedPrs.length} pull requests: ${prCountLabel}`}
        title={prCountLabel}
      >
        {verifiedPrs.length}
      </span>
    ) : null;
  // Surface the PR in the accessible row title so the marker icon has a name —
  // matched on by the sidebar tests and read aloud by screen readers.
  const prTitle =
    verifiedPrs.length > 1 && prCountLabel
      ? ` — pull requests: ${prCountLabel}`
      : primaryPrState && (primaryPr?.prNumber ?? workspace.prNumber) != null
        ? ` — ${primaryPrState.toLowerCase()} pull request #${primaryPr?.prNumber ?? workspace.prNumber}`
        : "";
  const priorityTitle = priorityReason ? ` — ${PRIORITY_TITLE[priorityReason]}` : "";
  // A turn in flight takes the marker cell; unread waits until it ends.
  const working = isWorking ?? workspace.state === "running";
  const unread = Boolean(hasUnreadResponse) && !working;
  const title = `${displayLabel} — ${workspace.state}${priorityTitle}${prTitle}${isOpenInGrid ? " — in view" : ""}${unread ? " — unread response" : ""}`;

  // "Sync Now" only makes sense on a row imported from a provider store —
  // Argmax-owned sessions have nothing to re-read.
  const canSyncNow = Boolean(onSyncNow && importedProvider);
  const handleContextMenu = (event: ReactMouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenuPoint({ x: event.clientX, y: event.clientY });
  };

  const startOpenInIde = (): void => {
    closeContextMenu();
    if (ideDisabled || effectiveDefault === null) return;
    onOpenInIde(workspace.id, effectiveDefault);
  };

  const startEditIcon = (): void => {
    const point = contextMenuPoint;
    closeContextMenu();
    if (!point) return;
    setIconPickerPoint(point);
  };

  const startRename = (): void => {
    closeContextMenu();
    setDraftLabel(workspace.taskLabel.trim() || workspace.branch || "");
    setIsEditing(true);
  };

  const commitRename = (): void => {
    if (!isEditing) return;
    setIsEditing(false);
    const next = draftLabel.trim();
    // Skip empty or unchanged values — the label column is NOT NULL and the
    // backend rejects blanks anyway.
    if (next && next !== workspace.taskLabel.trim()) {
      onRename?.(workspace.id, next);
    }
  };

  const cancelRename = (): void => {
    setIsEditing(false);
  };

  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelRename();
    }
  };

  const handleSessionLinkKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    // Walk the live DOM rather than threading focus state through the
    // parent. ".session-link" is the per-row button across every project
    // group; ordering follows visual order. Hidden (collapsed-project) rows
    // are not in the DOM so they're naturally skipped.
    const allLinks = Array.from(document.querySelectorAll<HTMLButtonElement>(".session-link"));
    const currentIndex = allLinks.indexOf(event.currentTarget);
    if (currentIndex === -1 || allLinks.length === 0) return;
    let nextIndex = currentIndex;
    if (event.key === "ArrowDown") {
      nextIndex = Math.min(currentIndex + 1, allLinks.length - 1);
    } else if (event.key === "ArrowUp") {
      nextIndex = Math.max(currentIndex - 1, 0);
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = allLinks.length - 1;
    }
    allLinks[nextIndex]?.focus();
  };

  // Unread (a response landed while this row wasn't open) replaces every
  // leading glyph except a turn in flight: the working nest stays so live
  // activity still reads, and the accent dot takes the cell the moment it
  // ends. Opening the chat clears unread and the icon or status marker
  // returns. Without a custom icon, a calm row draws the muted resting dot and
  // only a live signal (running, awaiting input, failed, open or merged PR)
  // earns a glyph. The marker column is the same width either way so every
  // title lines up.
  const statusOverlay = statusOverlayFor({
    working,
    state: workspace.state,
    prState: primaryPrState,
    priorityReason,
  });
  const hasCustomIcon = workspace.icon ? resolveSessionIcon(workspace.icon) !== null : false;
  const leadingGlyph = unread ? (
    <span
      className="session-unread-marker"
      data-testid="session-unread-marker"
      aria-hidden="true"
    />
  ) : workspace.icon && hasCustomIcon && statusOverlay !== "working" ? (
    <CustomIconMarker
      icon={workspace.icon}
      iconColor={workspace.iconColor}
      overlay={statusOverlay}
    />
  ) : statusOverlay ? (
    <StatusMarker
      working={working}
      prState={primaryPrState}
      priorityReason={priorityReason}
      phaseKey={workspace.id}
    />
  ) : null;

  return (
    // The workspace id is on the row so ⌘1..9 can read the on-screen order
    // straight off the list (lib/sidebarOrder.ts).
    <div
      className="session-row"
      data-testid="session-row"
      data-workspace-id={workspace.id}
      data-active={isSelected ? "true" : undefined}
      data-open={isOpenInGrid ? "true" : undefined}
      data-icon-color={hasCustomIcon ? resolveSessionIconColor(workspace.iconColor) : undefined}
      onClick={(event) => {
        if (
          event.target === event.currentTarget ||
          (event.target as HTMLElement).classList.contains("session-row-actions")
        ) {
          if (consumeWorkspaceDragClick(workspace.id)) return;
          onOpenWorkspaceChat(workspace.id, {
            ctrlOrMeta: event.metaKey || event.ctrlKey,
            alt: event.altKey,
          });
        }
      }}
      onContextMenu={isEditing ? undefined : handleContextMenu}
    >
      {isEditing ? (
        // The row keeps its glyph, layout, and subtitle; only the title text
        // swaps for an unboxed input, so renaming edits the label in place
        // instead of replacing the row with a form field.
        <div
          className={`session-link session-link-renaming${subtitle ? " session-link-stacked" : ""}`}
          data-status={workspace.state}
        >
          {leadingGlyph ?? (
            <span
              className="session-link-lead-dot"
              data-testid="session-lead-dot"
              aria-hidden="true"
            />
          )}
          <span className={subtitle ? "session-link-text" : undefined}>
            <input
              ref={renameInputRef}
              className="session-rename-input"
              value={draftLabel}
              aria-label="Rename chat"
              maxLength={200}
              onChange={(event) => setDraftLabel(event.target.value)}
              onKeyDown={handleRenameKeyDown}
              onBlur={commitRename}
            />
            {subtitle ? <span className="session-link-subtitle">{subtitle}</span> : null}
          </span>
          {prCountBadge}
        </div>
      ) : (
        <>
          <button
            aria-current={isSelected ? "true" : undefined}
            className={`session-link${isSelected ? " active" : ""}${
              subtitle || importedProvider || launchedByLabel || arcLabel
                ? " session-link-stacked"
                : ""
            }`}
            data-open={isOpenInGrid ? "true" : undefined}
            data-status={workspace.state}
            type="button"
            title={title}
            // The underline sweep's phase. Rows start their turns at different
            // times, so a shared beat would make a column of running sessions
            // strobe together; the same stable hash the marker uses keeps them
            // apart. A pseudo-element cannot inherit `animation-delay`, so it
            // travels as a custom property (styles/shell-sessions.css).
            style={{ "--row-phase": `-${stableHash32(workspace.id) % 1800}ms` } as CSSProperties}
            onKeyDown={handleSessionLinkKeyDown}
            onContextMenu={handleContextMenu}
            onClick={(event) => {
              if (consumeWorkspaceDragClick(workspace.id)) return;
              onOpenWorkspaceChat(workspace.id, {
                ctrlOrMeta: event.metaKey || event.ctrlKey,
                alt: event.altKey,
              });
            }}
            onPointerDown={(event) => {
              if (!canDragToGrid || event.button !== 0) return;
              // In project view the surrounding wrapper remains natively
              // draggable for sidebar reordering. Disable it for this pointer
              // session so the chat-title gesture cannot open WebKit's HTML
              // drag machinery before the grid path takes over.
              const wrapper = event.currentTarget.closest<HTMLElement>(".session-row-wrap");
              const restoreWrapperDrag = wrapper?.draggable
                ? () => {
                    wrapper.draggable = true;
                  }
                : undefined;
              if (wrapper) wrapper.draggable = false;
              beginWorkspacePointerDrag(workspace.id, {
                pointerId: event.pointerId,
                button: event.button,
                clientX: event.clientX,
                clientY: event.clientY,
                onFinish: restoreWrapperDrag,
              });
            }}
          >
            {leadingGlyph ?? (
              <span
                className="session-link-lead-dot"
                data-testid="session-lead-dot"
                aria-hidden="true"
              />
            )}
            {subtitle || importedProvider || launchedByLabel || arcLabel ? (
              <span className="session-link-text">
                <span>{displayLabel}</span>
                <span className="session-link-subtitle">
                  {subtitle}
                  {importedProvider ? (
                    <span
                      className="session-imported-badge"
                      title={`Synced from ${importedProvider}`}
                    >
                      {importedProvider}
                    </span>
                  ) : null}
                  {launchedByLabel ? (
                    <span className="session-launched-by" title={`Launched by ${launchedByLabel}`}>
                      launched by {launchedByLabel}
                    </span>
                  ) : null}
                  {arcLabel ? (
                    <span
                      className="session-arc-badge"
                      title={`Part of arc ${arcLabel}`}
                      aria-label={`Part of arc ${arcLabel}`}
                    >
                      <Workflow size={10} aria-hidden="true" />
                    </span>
                  ) : null}
                </span>
              </span>
            ) : (
              <span>{displayLabel}</span>
            )}
            {prCountBadge}
            {showTimestamp ? <SessionAge lastActivityAt={workspace.lastActivityAt} /> : null}
          </button>
          <div className="session-row-actions" data-testid="session-row-actions">
            {onTogglePin ? (
              <button
                className="session-row-action session-pin-btn"
                title={workspace.pinned ? "Unpin chat" : "Pin chat"}
                aria-label={workspace.pinned ? "Unpin chat" : "Pin chat"}
                aria-pressed={workspace.pinned}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePin(workspace.id, !workspace.pinned);
                }}
              >
                {workspace.pinned ? <PinOff size={12} /> : <Pin size={12} />}
              </button>
            ) : null}
            {showArchive && (
              <button
                className="session-row-action session-archive-btn"
                title="Archive chat"
                aria-label="Archive chat"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onArchiveWorkspace(workspace.id);
                }}
              >
                <Archive size={12} />
              </button>
            )}
          </div>
        </>
      )}
      {contextMenuPoint
        ? createPortal(
            <ul
              ref={contextMenu.setPopover}
              className="project-picker-popover session-context-menu"
              role="menu"
              aria-label="Chat actions"
              style={contextMenu.floatingStyles}
            >
              {/* Priority and snooze sit last, away from Rename: a mis-click
                  there moves the row immediately. */}
              <MenuSections
                sections={[
                  [
                    onToggleChildren ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          aria-label={`${childrenExpanded ? "Collapse" : "Expand"} chats launched from ${workspace.taskLabel || workspace.branch}`}
                          title={`${childCount ?? 0} launched chats${childActivity ? ` · ${childActivity}` : ""}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onToggleChildren(workspace.id);
                          }}
                        >
                          <MessageCircle size={13} aria-hidden="true" />
                          {childrenExpanded ? "Hide Launched Chats" : "Show Launched Chats"}
                        </button>
                      </li>
                    ) : null,
                    onDetach ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onDetach(workspace.id);
                          }}
                        >
                          <CornerUpLeft size={13} aria-hidden="true" />
                          Detach to Top Level
                        </button>
                      </li>
                    ) : null,
                  ],
                  [
                    onRename ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            startRename();
                          }}
                        >
                          <Pencil size={13} aria-hidden="true" />
                          Rename
                        </button>
                      </li>
                    ) : null,
                    onSetIcon ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            startEditIcon();
                          }}
                        >
                          <Palette size={13} aria-hidden="true" />
                          Edit Icon
                        </button>
                      </li>
                    ) : null,
                  ],
                  [
                    onFork ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onFork(workspace.id);
                          }}
                        >
                          <GitFork size={13} aria-hidden="true" />
                          Fork
                        </button>
                      </li>
                    ) : null,
                    <li role="none">
                      <button
                        type="button"
                        role="menuitem"
                        className="project-picker-item"
                        disabled={ideDisabled}
                        title={disabledReason ?? undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          startOpenInIde();
                        }}
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        {defaultIdeLabel ? `Open in ${defaultIdeLabel}` : "Open in IDE"}
                      </button>
                    </li>,
                    onOpenInWindow ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onOpenInWindow(workspace.id);
                          }}
                        >
                          <AppWindow size={13} aria-hidden="true" />
                          Open in New Window
                        </button>
                      </li>
                    ) : null,
                  ],
                  [
                    copyableIds ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            void copyIds(copyableIds);
                          }}
                        >
                          <Copy size={13} aria-hidden="true" />
                          Copy IDs
                        </button>
                      </li>
                    ) : null,
                    canSyncNow && onSyncNow ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onSyncNow();
                          }}
                        >
                          <RefreshCw size={13} aria-hidden="true" />
                          Sync Now
                        </button>
                      </li>
                    ) : null,
                  ],
                  [
                    onRemoveFromPriority ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onRemoveFromPriority(workspace.id);
                          }}
                        >
                          <Check size={13} aria-hidden="true" />
                          Mark Done
                        </button>
                      </li>
                    ) : null,
                    onAddToPriority ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onAddToPriority(workspace.id);
                          }}
                        >
                          <ListPlus size={13} aria-hidden="true" />
                          Add to Priority
                        </button>
                      </li>
                    ) : null,
                    onUnsnooze ? (
                      <li role="none">
                        <button
                          type="button"
                          role="menuitem"
                          className="project-picker-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeContextMenu();
                            onUnsnooze(workspace.id);
                          }}
                        >
                          <AlarmClockOff size={13} aria-hidden="true" />
                          Unsnooze
                        </button>
                      </li>
                    ) : null,
                    onSnooze
                      ? snoozeChoices(new Date()).map((choice) => (
                          <li role="none" key={choice.key}>
                            <button
                              type="button"
                              role="menuitem"
                              className="project-picker-item"
                              onClick={(event) => {
                                event.stopPropagation();
                                closeContextMenu();
                                onSnooze(workspace.id, choice.until);
                              }}
                            >
                              <AlarmClock size={13} aria-hidden="true" />
                              {choice.label}
                            </button>
                          </li>
                        ))
                      : null,
                  ],
                ]}
              />
            </ul>,
            document.body,
          )
        : null}
      {iconPickerPoint && onSetIcon
        ? createPortal(
            <SessionIconPicker
              icon={workspace.icon ?? null}
              iconColor={workspace.iconColor ?? null}
              anchorPoint={iconPickerPoint}
              onApply={(icon, iconColor) => onSetIcon(workspace.id, icon, iconColor)}
              onClose={closeIconPicker}
            />,
            document.body,
          )
        : null}
    </div>
  );
}

// Memoize on the per-row fields that actually affect rendering. The parent
// (Sidebar) re-creates a new `workspace` object on every `dashboard:delta`
// even when nothing on the row changed; without this comparator each row
// would re-render on every token tick (ralph C1).
//
// Callback identities (onOpenWorkspaceChat, etc.) flow from App.tsx via
// useCallback so === holds across renders unless the dep list shifts.
// `detectedIdes` and `defaultIde` are state values in App that only
// change when discovery runs, so === also holds during normal use.
// oxlint-disable-next-line react/only-export-components
export function sidebarSessionRowEqual(
  prev: SidebarSessionRowProps,
  next: SidebarSessionRowProps,
): boolean {
  if (prev.showTimestamp !== next.showTimestamp) return false;
  if (prev.childrenExpanded !== next.childrenExpanded) return false;
  if (prev.childCount !== next.childCount) return false;
  if (prev.childActivity !== next.childActivity) return false;
  if (prev.onToggleChildren !== next.onToggleChildren) return false;
  if (prev.onDetach !== next.onDetach) return false;
  if (prev.isSelected !== next.isSelected) return false;
  if (prev.isOpenInGrid !== next.isOpenInGrid) return false;
  if (prev.canDragToGrid !== next.canDragToGrid) return false;
  if (prev.defaultIde !== next.defaultIde) return false;
  if (prev.detectedIdes !== next.detectedIdes) return false;
  if (prev.onOpenWorkspaceChat !== next.onOpenWorkspaceChat) return false;
  if (prev.onArchiveWorkspace !== next.onArchiveWorkspace) return false;
  if (prev.onOpenInIde !== next.onOpenInIde) return false;
  if (prev.onTogglePin !== next.onTogglePin) return false;
  if (prev.onRename !== next.onRename) return false;
  if (prev.onFork !== next.onFork) return false;
  if (prev.subtitle !== next.subtitle) return false;
  if (prev.importedProvider !== next.importedProvider) return false;
  if (prev.launchedByLabel !== next.launchedByLabel) return false;
  if (prev.arcLabel !== next.arcLabel) return false;
  if (prev.priorityReason !== next.priorityReason) return false;
  if (prev.isWorking !== next.isWorking) return false;
  if (prev.hasUnreadResponse !== next.hasUnreadResponse) return false;
  if (prev.onRemoveFromPriority !== next.onRemoveFromPriority) return false;
  if (prev.onAddToPriority !== next.onAddToPriority) return false;
  if (prev.onSnooze !== next.onSnooze) return false;
  if (prev.onUnsnooze !== next.onUnsnooze) return false;
  if (prev.onSetIcon !== next.onSetIcon) return false;
  if (prev.onSyncNow !== next.onSyncNow) return false;
  if (prev.copyableIds !== next.copyableIds) return false;
  const pw = prev.workspace;
  const nw = next.workspace;
  if (pw === nw) {
    // Reference equality short-circuit — happens when Sidebar's memo skips
    // recomputing the workspace array slice. Skip the per-field compare.
  } else if (
    pw.id !== nw.id ||
    pw.state !== nw.state ||
    pw.taskLabel !== nw.taskLabel ||
    pw.branch !== nw.branch ||
    pw.path !== nw.path ||
    pw.lastActivityAt !== nw.lastActivityAt ||
    pw.pinned !== nw.pinned ||
    pw.snoozedUntil !== nw.snoozedUntil ||
    pw.prState !== nw.prState ||
    pw.prNumber !== nw.prNumber ||
    !sidebarPrsEqual(verifiedWorkspacePrs(pw), verifiedWorkspacePrs(nw)) ||
    pw.icon !== nw.icon ||
    pw.iconColor !== nw.iconColor
  ) {
    return false;
  }
  return true;
}

function sidebarPrsEqual(
  prev: ReturnType<typeof verifiedWorkspacePrs>,
  next: ReturnType<typeof verifiedWorkspacePrs>,
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  return prev.every((pr, index) => {
    const candidate = next[index];
    return Boolean(
      candidate &&
      pr.prNumber === candidate.prNumber &&
      pr.prState === candidate.prState &&
      pr.relationship === candidate.relationship &&
      pr.isPrimary === candidate.isPrimary,
    );
  });
}

export const SidebarSessionRow = memo(SidebarSessionRowInner, sidebarSessionRowEqual);
