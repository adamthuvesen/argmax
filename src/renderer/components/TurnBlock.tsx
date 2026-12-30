import { Check, ChevronRight, Copy, GitBranch, GitFork, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";
import { formatElapsedSeconds } from "../formatElapsed.js";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard.js";
import { registerLiveTimer } from "../lib/liveTimer.js";
import type { TurnToolItem } from "../lib/toolCalls.js";
import { ShowEarlier } from "./ShowEarlier.js";
import type { TurnBodyChild } from "../lib/turnChildren.js";
import type { TranscriptFollow } from "../hooks/useConversationScroll.js";
import { useStableTailWindow } from "../hooks/useStableTailWindow.js";

export type { TurnToolItem, TurnBodyChild };

// A provider can keep one turn open for hours. Bound its mounted body as well
// as the conversation's turn count, allowing explicit reveals to grow it.
const TURN_BODY_WINDOW = 16;
const TURN_BODY_WINDOW_STEP = 32;

interface Bounds {
  startedAt: number;
  // Null while any tool row is still open.
  endedAt: number | null;
  // The latest timestamp seen across every row, open or not. A finished turn
  // whose launch row never closes — a background agent the turn handed off to
  // and then ended without — still worked for as long as its last event says.
  lastSeenAt: number;
}

function turnBounds(toolItems: TurnToolItem[], assistantTimestamps: number[]): Bounds {
  let startedAt = Number.POSITIVE_INFINITY;
  let endedAt: number | null = 0;
  let lastSeenAt = 0;
  let sawAny = false;

  for (const item of toolItems) {
    sawAny = true;
    const toolStartedAt = Date.parse(item.tool.createdAt);
    const toolEndedAt = item.tool.completedAt ? Date.parse(item.tool.completedAt) : null;
    if (Number.isFinite(toolStartedAt)) {
      startedAt = Math.min(startedAt, toolStartedAt);
      lastSeenAt = Math.max(lastSeenAt, toolStartedAt);
    }
    if (toolEndedAt === null || !Number.isFinite(toolEndedAt)) {
      endedAt = null;
    } else {
      lastSeenAt = Math.max(lastSeenAt, toolEndedAt);
      if (endedAt !== null) endedAt = Math.max(endedAt, toolEndedAt);
    }
  }
  for (const ts of assistantTimestamps) {
    if (!Number.isFinite(ts)) continue;
    sawAny = true;
    startedAt = Math.min(startedAt, ts);
    lastSeenAt = Math.max(lastSeenAt, ts);
    if (endedAt !== null) endedAt = Math.max(endedAt, ts);
  }
  return {
    startedAt: sawAny && Number.isFinite(startedAt) ? startedAt : 0,
    endedAt,
    lastSeenAt,
  };
}

export function TurnBlock({
  toolItems,
  assistantTimestamps,
  body,
  turnStartedAtMs,
  isTurnActive,
  isTurnPaused = false,
  thinkingLive = false,
  pendingChild = false,
  toolsExpanded,
  onToggleTools,
  hasCollapsibleActivity = false,
  hasHiddenWork = false,
  compact = false,
  onInspect,
  plan,
  hideWorkingWhenCollapsed,
  follow,
  headerTimestampIso,
  turnMarkdown,
  brief,
  changes,
  onFork,
  onForkIsolated,
  revert,
}: {
  toolItems: TurnToolItem[];
  assistantTimestamps: number[];
  body: TurnBodyChild[];
  // When provided, the live ticker anchors here instead of the earliest
  // tool/assistant timestamp. The parent passes the preceding user.message
  // timestamp so the chip starts ticking from the moment the turn began —
  // including the thinking phase before any tools fire.
  turnStartedAtMs?: number;
  // Authoritative "agent is still working" signal from the parent. The parent
  // knows about session state, including thinking-only phases and pauses
  // that can resume without ending the turn.
  isTurnActive?: boolean;
  /** Waiting for approval or input is unfinished, but has no working ticker. */
  isTurnPaused?: boolean;
  thinkingLive?: boolean;
  pendingChild?: boolean;
  // Whether this turn's tool groups are expanded. Owned by the parent (which
  // builds the tool nodes) so the chip and the per-group toggles share one
  // source of truth; the chip reflects it and flips it via `onToggleTools`.
  // Collapsing usually folds groups to their headers. In minimal verbosity
  // (`hideWorkingWhenCollapsed`) a finished turn hides the working rows
  // entirely, leaving the chip and the answer.
  toolsExpanded?: boolean;
  onToggleTools?: () => void;
  /** True when a Compact thought-only activity run still has a disclosure. */
  hasCollapsibleActivity?: boolean;
  /** The turn hid content that only this chip can bring back. Minimal drops
   *  settled reasoning and pre-tool remarks before the body is built, so a
   *  turn made of nothing else arrives here empty — and without this it would
   *  render as a bare `turn-block` with no chip and no way back to what it
   *  hid. The parent knows what it dropped; `body` no longer does. */
  hasHiddenWork?: boolean;
  compact?: boolean;
  onInspect?: (() => void) | undefined;
  plan?: JSX.Element | null;
  hideWorkingWhenCollapsed?: boolean;
  /** Bound the conversation turn's body while preserving detached rows. */
  follow?: TranscriptFollow;
  // The canonical timestamp shown in the turn header (typically the earliest
  // assistant event in the turn). Per-paragraph timestamps inside the body
  // are visually suppressed once a turn-level one is available.
  headerTimestampIso?: string;
  // The turn's assistant prose, for the hover footer's Copy action. The
  // footer renders only after the turn finishes and only while hovered.
  turnMarkdown?: string;
  // What the turn was asked to do, when the surface has something to show.
  // Only a subagent run does: its brief is the launch prompt. `control` joins
  // the header row so the brief's toggle and the turn's elapsed share one
  // hairline instead of stacking two, and `quote` sits between them and the
  // body. A chat turn has no brief and renders exactly as before.
  brief?: { control: JSX.Element; quote: JSX.Element | null };
  // Summary of the files this turn wrote, rendered under the body once the
  // turn settles. A summary of a turn still in progress would be a moving
  // number, so the parent only supplies it for a finished turn.
  changes?: JSX.Element | null;
  // Fork the session at this turn (provider-gated by the parent).
  onFork?: () => void;
  // The same fork, in an isolated checkout that starts from the current files.
  onForkIsolated?: () => void;
  /** "Revert to here", when this turn has a before-turn checkpoint. */
  revert?: JSX.Element;
}): JSX.Element {
  const toolRunning = useMemo(
    () => toolItems.some((item) => item.tool.status === "running"),
    [toolItems],
  );
  // The parent's active flag is authoritative, including resumable pauses.
  // Only a finished turn may settle its activity and expose its footer.
  // Fall back to tool status for isolated component tests and narrow callers.
  const running = isTurnActive ?? toolRunning;
  const paused = running && isTurnPaused;
  const wasRunning = useRef(running);
  const [settling, setSettling] = useState(false);
  // Minimal keeps freshly finished activity readable for one brief beat.
  // Restored history starts collapsed, and the status settles immediately.
  useLayoutEffect(() => {
    const justFinished = wasRunning.current && !running;
    wasRunning.current = running;
    if (compact || !hideWorkingWhenCollapsed || running) {
      setSettling(false);
      return;
    }
    if (!justFinished) return;
    setSettling(true);
    const timeout = setTimeout(() => setSettling(false), 600);
    return () => clearTimeout(timeout);
  }, [compact, hideWorkingWhenCollapsed, running]);
  const bounds = useMemo(
    () => turnBounds(toolItems, assistantTimestamps),
    [toolItems, assistantTimestamps],
  );
  const startedAtMs =
    typeof turnStartedAtMs === "number" && turnStartedAtMs > 0 && Number.isFinite(turnStartedAtMs)
      ? turnStartedAtMs
      : bounds.startedAt;
  // A turn that has ended has an end even when a row inside it never closed:
  // Claude keeps a background agent's launch row open until the agent reports,
  // and the launching turn can finish first. Fall back to the last event seen
  // rather than read the open row as zero elapsed.
  const endedAtMs = running ? bounds.endedAt : (bounds.endedAt ?? bounds.lastSeenAt);
  const elapsedMs =
    endedAtMs !== null && startedAtMs > 0 ? Math.max(0, endedAtMs - startedAtMs) : 0;

  // Tool-group expansion is owned by the parent (it builds the tool nodes), so
  // the chip and the per-group chevrons stay in sync. The chip just reflects it
  // and flips it. Collapsing folds groups to their headers, except in minimal
  // verbosity where a finished turn drops the working rows from the body.
  const toolsAreExpanded = toolsExpanded ?? true;
  const visibleBody = (
    hideWorkingWhenCollapsed && !running && !toolsAreExpanded && !settling
      ? body.filter((child) => child.kind !== "tool" || (compact && child.keepVisible))
      : body
  ).filter((child) => child.node !== null);
  // Window only rows that can render. Retaining tool ids before Minimal's
  // delayed fold kept an answer outside a full window even after every
  // mounted tool disappeared.
  const {
    visibleItems: mountedBody,
    hiddenEarlierCount: hiddenEarlierBodyCount,
    showEarlier: showEarlierBody,
  } = useStableTailWindow(follow ? visibleBody : [], {
    initialCount: TURN_BODY_WINDOW,
    pageSize: TURN_BODY_WINDOW_STEP,
    follow,
    getId: (child) => child.id,
  });
  const renderedBody = follow ? mountedBody : visibleBody;

  const elapsedLabel = formatElapsedSeconds(elapsedMs);
  const hasTools = toolItems.length > 0;
  // Minimal hides a finished turn's work behind this chip, so the chip says how
  // much is there to open.
  const stepCount =
    !compact && hideWorkingWhenCollapsed && !running && hasTools
      ? ` · ${toolItems.length} ${toolItems.length === 1 ? "step" : "steps"}`
      : "";
  const staticChipLabel = running
    ? paused
      ? "Waiting"
      : "Working"
    : `${elapsedLabel ? `Worked for ${elapsedLabel}` : "Worked"}${stepCount}`;
  const headerTimestampLabel = useMemo(() => {
    if (!headerTimestampIso) return "";
    const ms = Date.parse(headerTimestampIso);
    if (!Number.isFinite(ms)) return "";
    const d = new Date(ms);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }, [headerTimestampIso]);
  // Compact only needs a header when work can be revealed or the turn
  // is waiting. Other verbosity levels retain their per-turn metadata.
  const showChip = running || hasTools || hasHiddenWork || body.length > 0;
  const hasDisclosure = compact
    ? body.some((child) => child.kind === "tool" && !child.keepVisible) || hasHiddenWork
    : hasTools || hasCollapsibleActivity || hasHiddenWork;
  // The first provider summary takes over the waiting line in place. Adding a
  // Working header above it would push the same word down a second time.
  const thoughtOnly = running && !paused && thinkingLive && !hasTools && !plan && body.length === 1;
  const showHeader =
    !thoughtOnly && (!compact || paused || (!running && !pendingChild && hasDisclosure));
  const failed =
    compact &&
    !running &&
    !toolsAreExpanded &&
    toolItems.some(
      ({ tool, children }) =>
        (tool.status === "error" && !tool.cancelled) ||
        children?.some((child) => child.status === "error" && !child.cancelled),
    );
  const interactiveChip = !compact ? running || hasDisclosure : !paused && hasDisclosure;

  const liveStartMs =
    showHeader && !compact && running && !paused && startedAtMs > 0 ? startedAtMs : null;
  const liveRef = useRef<HTMLSpanElement | null>(null);
  // Layout effect, not a passive one: the ticker's span renders empty and the
  // timer fills it. After a passive effect the browser has already painted the
  // empty span once, so the chip and its adjacent header hairline visibly
  // jump sideways every time the pane
  // mounts. Writing it in the commit phase means the first paint is correct.
  useLayoutEffect(() => {
    const node = liveRef.current;
    if (!node || liveStartMs === null) return;
    return registerLiveTimer(node, () => Date.now() - liveStartMs, formatElapsedSeconds);
  }, [liveStartMs]);

  // Thinking → answered transition. The very first time this turn's body
  // gains content (an assistant token or tool row), set `data-just-revealed`
  // for 280ms so the first child animates "landing" instead of popping in.
  // Subsequent additions stream normally — the animation is reserved for the
  // moment the indeterminate "Thinking" state becomes determinate.
  // Seeded from the body this turn mounts with: a reopened session remounts
  // every turn with its content already in place, and that is a restore, not
  // the thinking → answered moment this animation marks.
  const wasEmptyRef = useRef<boolean>(body.length === 0);
  const [justRevealed, setJustRevealed] = useState(false);
  // Keyed on `hasBody`, not `body.length`: a second child arriving inside the
  // 280ms window would re-run the effect, clear the pending reset timer, and
  // then bail on the ref guard — leaving `data-just-revealed` stuck on for the
  // rest of the turn and replaying the fade every time the first child is
  // replaced. `hasBody` flips false → true exactly once.
  const hasBody = body.length > 0;
  useEffect(() => {
    if (!wasEmptyRef.current) return;
    if (!hasBody) return;
    wasEmptyRef.current = false;
    setJustRevealed(true);
    const id = setTimeout(() => setJustRevealed(false), 280);
    return () => clearTimeout(id);
  }, [hasBody]);

  return (
    <div
      className="turn-block"
      data-testid="turn-block"
      data-compact={compact || undefined}
      data-thinking-only={thoughtOnly || undefined}
      data-paused={paused || undefined}
      data-running={running ? "true" : undefined}
    >
      {plan}
      {showHeader || brief ? (
        <div
          className="turn-block-header"
          data-testid="turn-block-header"
          data-brief={brief ? "true" : undefined}
        >
          {brief?.control ?? null}
          {!compact && headerTimestampLabel ? (
            <span
              className="turn-block-timestamp"
              title={headerTimestampIso ? new Date(headerTimestampIso).toISOString() : undefined}
            >
              {headerTimestampLabel}
            </span>
          ) : null}
          {showHeader && showChip && interactiveChip ? (
            <button
              type="button"
              className="turn-block-chip"
              aria-label={failed ? staticChipLabel + " · Tool failed" : staticChipLabel}
              title={staticChipLabel}
              {...(hasDisclosure ? { "aria-expanded": toolsAreExpanded } : {})}
              {...(hasDisclosure && onToggleTools
                ? {
                    onClick: () => {
                      onToggleTools();
                    },
                  }
                : {})}
            >
              {liveStartMs !== null ? (
                <span>
                  Working for{" "}
                  <span
                    className="turn-block-elapsed"
                    data-testid="turn-block-elapsed"
                    ref={liveRef}
                  />
                </span>
              ) : (
                <span>{staticChipLabel}</span>
              )}
              {failed ? <span className="turn-tool-error">Tool failed</span> : null}
              {hasDisclosure ? (
                <ChevronRight
                  size={11}
                  className={`turn-block-chevron${toolsAreExpanded ? " expanded" : ""}`}
                  aria-hidden="true"
                />
              ) : null}
            </button>
          ) : showHeader && showChip ? (
            <span
              role={paused ? "status" : undefined}
              className="turn-block-chip turn-block-chip-static"
            >
              {staticChipLabel}
            </span>
          ) : null}
        </div>
      ) : null}
      {brief?.quote ?? null}
      {renderedBody.length > 0 ? (
        <div
          className="turn-block-body"
          data-testid="turn-block-body"
          data-just-revealed={justRevealed && !thoughtOnly ? "true" : undefined}
        >
          {hiddenEarlierBodyCount > 0 ? (
            <ShowEarlier noun="activity" count={hiddenEarlierBodyCount} onClick={showEarlierBody} />
          ) : null}
          {/* Each row keeps its parent as neighboring activity arrives or
              moves. Regrouping runs here remounts open disclosures. */}
          {renderedBody.map((child) => (
            <div
              key={child.id}
              onFocusCapture={
                compact && (running || pendingChild) && child.kind === "tool" && !child.keepVisible
                  ? onInspect
                  : undefined
              }
              onClickCapture={
                compact && (running || pendingChild) && child.kind === "tool" && !child.keepVisible
                  ? onInspect
                  : undefined
              }
              className="turn-body-item"
              data-activity={child.kind === "tool" || child.activity ? "true" : undefined}
            >
              {child.node}
            </div>
          ))}
        </div>
      ) : null}
      {!running ? (changes ?? null) : null}
      {!running && (turnMarkdown || onFork || revert) ? (
        <TurnFooter
          {...(turnMarkdown ? { turnMarkdown } : {})}
          {...(onFork ? { onFork } : {})}
          {...(onForkIsolated ? { onForkIsolated } : {})}
          {...(revert ? { revert } : {})}
        />
      ) : null}
    </div>
  );
}

/** Hover-revealed actions under a finished turn: copy the reply, fork the session. */
function TurnFooter({
  turnMarkdown,
  onFork,
  onForkIsolated,
  revert,
}: {
  turnMarkdown?: string;
  onFork?: () => void;
  onForkIsolated?: () => void;
  /** "Revert to here", when this turn has a before-turn checkpoint. */
  revert?: JSX.Element;
}): JSX.Element {
  const [copyFlash, copy] = useCopyToClipboard();
  return (
    <div className="turn-block-footer">
      {turnMarkdown ? (
        <button
          type="button"
          className="turn-block-footer-action"
          aria-label="Copy reply"
          title={
            copyFlash === "copied"
              ? "Copied"
              : copyFlash === "failed"
                ? "Couldn't copy"
                : "Copy reply"
          }
          onClick={() => void copy(turnMarkdown)}
        >
          {/* The outcome has to be visible on the button: a tooltip nobody
              hovers long enough to read left a refused write looking exactly
              like a click that never landed. */}
          {copyFlash === "copied" ? (
            <Check size={13} aria-hidden />
          ) : copyFlash === "failed" ? (
            <X size={13} aria-hidden />
          ) : (
            <Copy size={13} aria-hidden />
          )}
        </button>
      ) : null}
      {onFork ? (
        <button
          type="button"
          className="turn-block-footer-action"
          aria-label="Fork from this turn"
          // The new chat opens with the history up to the end of this turn and
          // works in the same checkout. Files are not rewound.
          title="Fork from this turn — a new chat with the history up to here, in this checkout"
          onClick={onFork}
        >
          <GitFork size={13} aria-hidden />
        </button>
      ) : null}
      {onForkIsolated ? (
        <button
          type="button"
          className="turn-block-footer-action"
          aria-label="Fork from this turn into an isolated checkout"
          title="Fork from this turn into an isolated checkout — starts from the current files, not the files at this turn"
          onClick={onForkIsolated}
        >
          <GitBranch size={13} aria-hidden />
        </button>
      ) : null}
      {revert ?? null}
    </div>
  );
}
