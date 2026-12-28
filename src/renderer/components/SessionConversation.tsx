import { usePrMilestone } from "../hooks/usePrMilestone.js";
import { arcActions, questionActions } from "../data/bridgeActions.js";
import { VisualizationSessionContext } from "../lib/visualizationSession.js";
import { TurnExhale } from "./TurnExhale.js";
import { showErrorToast } from "../state/toast.js";
import { GitBranch, MessageSquarePlus, MessagesSquare, X } from "lucide-react";
import {
  lazy,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import type {
  AgentMode,
  AgentReference,
  CheckRun,
  ComposerAttachment,
  DetectedIde,
  ForkSessionOptions,
  IdeId,
  PendingMessage,
  ProjectSummary,
  ProviderId,
  QueuedMessageDelivery,
  RawProviderOutput,
  SessionSummary,
  TimelineEvent,
  WorkspaceSummary,
} from "../../shared/types.js";
import type { SendInputResult } from "../../shared/bindings.js";
import { useRestoreWithoutMotion } from "../hooks/useRestoreWithoutMotion.js";
import { useTurnPaintReport } from "../hooks/useTurnPaintReport.js";
import { useConversationScroll } from "../hooks/useConversationScroll.js";
import { useSessionComposerState } from "../hooks/useSessionComposerState.js";
import type { ReviewState } from "../hooks/useReviewState.js";
import { isAutoTier, type ModelPickerSelection } from "../lib/models.js";
import { PROVIDER_DISPLAY_NAMES, resolveModelId } from "../../shared/providerModels.js";
import { repoNameFromPath } from "../lib/projects.js";
import { buildTerminalTranscript } from "../lib/rawProvider.js";
import type { FontSize } from "../lib/fonts.js";
import { summarizeChangedFiles } from "../lib/changedFiles.js";
import { decodeTimelineEvent } from "../lib/canonicalTimeline.js";
import {
  buildConversationEvents,
  buildSessionToolCalls,
  eventsAfterLatestClear,
  hasRenderableSessionContent,
  lastAgentResponseEvent,
  lastSignificantSessionEvent,
  latestClearEvent,
  openRunMarkerAt,
  outputsAfterClear,
  subAgentToolUseIds,
} from "../lib/sessionConversationModel.js";
import { assignAgentCodenames, nativeAgentReferences } from "../lib/agentNames.js";
import { multitaskTabId } from "../lib/agentTabs.js";
import { buildSubagentCluster } from "../lib/subagentSummary.js";
import { isCompacting } from "../lib/compaction.js";
import type { ToolCall } from "../lib/toolCalls.js";
import { ChangedFilesCard } from "./ChangedFilesCard.js";
import { ForkBar } from "./ForkBar.js";
import { PrWatchPill } from "./PrWatchPill.js";
import { CompactionNotice } from "./CompactionNotice.js";
import { multitaskDisplayStatus, type MultitaskChild } from "../lib/multitask.js";
import { ProjectMoveNotice } from "./ProjectMoveNotice.js";
import { ProviderSwitchNotice } from "./ProviderSwitchNotice.js";
import { ScrollToLatestButton } from "./ScrollToLatestButton.js";
import { ShowEarlier } from "./ShowEarlier.js";
import { SessionNote } from "./SessionNote.js";
import {
  foldConversationItems,
  foldRenderItems,
  type RenderItem,
} from "../lib/foldConversation.js";
import {
  collectAskUserQuestionState,
  hasOutstandingCardAsk as sessionHasOutstandingCardAsk,
  isAskUserQuestionToolName,
} from "../lib/turnInteractiveCards.js";
import { liveThoughtOwnsProgress } from "../lib/sessionTurnView.js";
import type { FollowUpDelivery, ThinkingDisplay, ToolCallsDisplay } from "../lib/uiPreferences.js";
import type { FileChipOpenOptions } from "./FileChip.js";
import type { DiffNoteInput } from "../lib/composerAnnotations.js";
import { buildDetailsSeed, buildSideChatSeed } from "../lib/sideChat.js";
import { SelectionToolbar, type ChatSelection } from "./SelectionToolbar.js";
import { QuestionDock } from "./QuestionDock.js";
import type { QuestionAnswers } from "../lib/questions.js";
import { SessionComposer, type NewSessionSeed } from "./SessionComposer.js";
import { importChunk } from "../lib/importChunk.js";
const GoalStatus = lazy(() =>
  importChunk(
    async () => ({ default: (await import("./GoalStatus.js")).GoalStatus }),
    "goal-status",
  ),
);
import { SessionActionsMenu } from "./SessionActionsMenu.js";
import { WorkingNest } from "./WorkingNest.js";
import { ActivityBeatContext } from "../lib/activityBeat.js";
import { WorkspaceCard } from "./WorkspaceCard.js";
import { ThinkingLabel } from "./ThinkingLabel.js";
import { MultitaskGroup, type MultitaskLive } from "./MultitaskGroup.js";
import { dismissMultitask, readDismissedMultitasks } from "../lib/multitaskDismissals.js";
import { recordChatCue, type ChatCueReason } from "../lib/chatCueLog.js";
import { uuidV4 } from "../lib/uuid.js";
import { sendAfterTerminate } from "./sessionConversationHelpers.js";
import {
  SessionConversationTurn,
  SessionConversationUserMessage,
} from "./SessionConversationTurn.js";
import type { TerminateSessionOptions } from "../hooks/useSessionCommands.js";
import { showPromoteArcDialog } from "../state/overlays.js";
import {
  readCheckpointUnavailableReason,
  useTurnCheckpoints,
} from "../hooks/useTurnCheckpoints.js";

// How many transcript items are mounted at once.
//
// Half the sessions in a real database hold ~53 events, but the tail is long:
// the largest holds 3,040 events and 3.3 MB of text, and every one of them was
// a live DOM subtree that React re-reconciled on each streaming delta. Mounting
// a window instead keeps a long session as cheap to render as a short one; the
// rest is one click away and stays in the snapshot either way.
const CONVERSATION_WINDOW = 120;
/// Items revealed per "Show earlier" click.
const CONVERSATION_WINDOW_STEP = 240;
/// Items an opened chat mounts in its first frame. Following places the latest
/// prompt at the top of the viewport, so the last few turns are all the first
/// paint can show. Mounting the whole window of the longest real chat made
/// ~8,500 nodes and one frame of about 250 ms.
const FIRST_PAINT_ITEMS = 8;
/// Items each later frame adds above them until the window is full. Steps of
/// 12 made 25–40 ms frames in WKWebView; 8 keep the fill under a 50 ms frame.
const MOUNT_GROWTH_STEP = 8;
/// How long the fill waits after the reader's last wheel, key, or touch input.
const SCROLL_INPUT_QUIET_MS = 150;

/// The pre-answer floor. A provider that says its first word inside this
/// window has announced itself better than the cue could, and a line that
/// appeared and left again inside it read as a flash rather than as a sign of
/// life. Longer than this and the pane is silent, which is the one stretch
/// that needs a cue: a relaunched provider can take ten to thirty seconds.
const THINKING_FIRST_BEAT_DELAY_MS = 600;
/// What a mid-turn gap has to clear before it is worth a line, until the turn
/// has shown a rhythm of its own to measure against.
const THINKING_GAP_DELAY_MS = 1000;
/// … and once it has: a fraction of the turn's own median gap, so a turn whose
/// tool calls land a second apart never shows the cue between two of them,
/// while a turn that genuinely stalls still does. The clamp keeps a burst of
/// same-millisecond calls from driving the threshold to nothing and a single
/// long stall from raising it past the point of usefulness.
const THINKING_GAP_MEDIAN_FACTOR = 0.8;
const THINKING_GAP_DELAY_MIN_MS = 900;
const THINKING_GAP_DELAY_MAX_MS = 2500;
/// How long a finished assistant message owns the beat it ended. The text is
/// the progress cue for this window, so the indicator stays down whether or
/// not it was already up when the message landed.
const THINKING_AFTER_ASSISTANT_COMPLETED_DELAY_MS = 1800;
/// How long the line takes to dissolve when a tool line takes the beat off it.
/// Matches `.thinking-indicator[data-leaving="true"]` in chat-turns.css: the
/// element has to outlive the state that put it up or there are no frames to
/// fade in.
const THINKING_FADE_OUT_MS = 140;

/// The wait a mid-turn gap has to serve, given the gaps this turn has already
/// shown. The median rather than the mean: a burst of calls that start in the
/// same millisecond contributes a pile of near-zero gaps, and an average would
/// let them drag the threshold under every real pause in the same turn.
function thinkingGapDelayMs(gaps: readonly number[]): number {
  if (gaps.length === 0) return THINKING_GAP_DELAY_MS;
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? THINKING_GAP_DELAY_MS;
  return Math.min(
    THINKING_GAP_DELAY_MAX_MS,
    Math.max(THINKING_GAP_DELAY_MIN_MS, median * THINKING_GAP_MEDIAN_FACTOR),
  );
}

interface OptimisticUserMessage {
  event: TimelineEvent;
  eventIdsAtSend: ReadonlySet<string>;
  acknowledgedByEventId: string | null;
}

/// How much of `fullMs` a beat that began at `startedAt` still has to serve.
/// The cue's delays smooth transitions in a pane that watches them land. A
/// pane that opens onto a gap already older than the delay — a session
/// reopened mid-turn — has nothing left to smooth, and counting from the mount
/// instead made the reader sit through the wait a second time.
function remainingDelayMs(fullMs: number, startedAtMs: number | null): number {
  if (startedAtMs === null) return fullMs;
  const elapsed = Date.now() - startedAtMs;
  if (!Number.isFinite(elapsed)) return fullMs;
  // Never longer than the full delay: a wall clock stepped backwards would
  // otherwise turn every already-ingested event into a future one and hold the
  // cue down for the rest of the session.
  return Math.min(fullMs, Math.max(0, fullMs - elapsed));
}

export function SessionConversation({
  checks,
  approvalSurface,
  chatFontSize,
  defaultToolCallsDisplay,
  defaultToolCallGroupsExpanded,
  thinkingDisplay,
  defaultTurnChangesExpanded,
  defaultFollowUpDelivery = "queue",
  events,
  eventsBackfilled = true,
  historyLoadFailed = false,
  onRetryHistoryLoad,
  fastModeEnabled = false,
  isFocused = true,
  isLogOpen,
  isTerminalOpen,
  onClose,
  onFastModeEnabledChange,
  onHideWorkspaceCard,
  onNewSession,
  onOpenSideChat,
  onOpenSession,
  onOpenDetails,
  onAttachToChat,
  headingLabel,
  floating = false,
  goalEnabled = true,
  goalMaxTurns,
  revertEnabled = true,
  registerAnnotationSink,
  defaultIde = null,
  detectedIdes = [],
  onOpenInIde,
  onSendSessionInput,
  onCancelQueuedMessage,
  onSendQueuedMessageNow,
  onMultitask,
  pendingMessages = [],
  onTerminateSession,
  onClearSession,
  onForkSession,
  onRunCheck,
  onToggleLog,
  onToggleTerminal,
  onToggleWorkspaceCard,
  onOpenFile,
  onOpenAgent,
  onOpenMultitask,
  onLoadSessionEvents,
  multitasks,
  onExpandToFullChat,
  project,
  rawOutputs,
  review,
  session,
  workspaceCardEnabled = true,
  contextIndicatorEnabled = false,
  workspace,
}: {
  checks?: CheckRun[];
  /** Settings → Appearance: the font scale shared by the transcript and composer. */
  approvalSurface?: JSX.Element | null;
  chatFontSize?: FontSize;
  defaultToolCallsDisplay?: ToolCallsDisplay;
  defaultToolCallGroupsExpanded?: boolean;
  thinkingDisplay?: ThinkingDisplay;
  defaultTurnChangesExpanded?: boolean;
  defaultFollowUpDelivery?: FollowUpDelivery;
  events: TimelineEvent[];
  /** The pane's backfill of this session's timeline has settled. Until it has,
      the transcript is whatever was left over from the last time the session
      was open, and restoring it must not read as new activity. */
  eventsBackfilled?: boolean;
  historyLoadFailed?: boolean;
  onRetryHistoryLoad?: () => void;
  fastModeEnabled?: boolean;
  isFocused?: boolean;
  isLogOpen: boolean;
  isTerminalOpen?: boolean;
  onFastModeEnabledChange?: (enabled: boolean) => void;
  onHideWorkspaceCard?: () => void;
  onToggleTerminal?: () => void;
  onToggleWorkspaceCard?: () => void;
  /** User preference for the workspace card. Visible when enabled and the
      conversation column is wide enough to hold it beside the transcript. */
  workspaceCardEnabled?: boolean;
  /** Settings → Appearance: show context-window usage in the active composer. */
  contextIndicatorEnabled?: boolean;
  /** When provided, a close (×) button is rendered in the header — used by the multi-pane grid. */
  onClose?: () => void;
  /** Opens a launcher pane beside this one, for a task in any repository. */
  onNewSession?: (seed?: NewSessionSeed) => void;
  /** Launches a repo-less side chat with the given first message. Enables the
      selection toolbar's "Ask in new chat" action when provided. */
  onOpenSideChat?: (seedPrompt: string) => Promise<void>;
  /** Focus another chat by session id — the origin bubble's "From <label>"
   *  link, and the actions menu's "Open launching chat". */
  onOpenSession?: (sessionId: string) => void;
  /** Opens the "More details" explainer popup with the given first message.
      Enables the selection toolbar's "More details" action when provided. */
  onOpenDetails?: (seedPrompt: string, context?: { attachToChat?: () => void }) => Promise<void>;
  /** Floating popup only: "Add to chat" header button wired back to the
   *  originating composer's annotation lane. */
  onAttachToChat?: () => void;
  /** Header title override — the popup labels itself instead of showing the
      backing scratch workspace's name. */
  headingLabel?: string;
  /** The floating "More details" popup: no window-drag header (it would move
      the whole app window), no session-actions menu (its actions are
      pane-bound), and popup-flavored close labels. */
  floating?: boolean;
  /** Settings → Agents → Conversation. Off hides the goal strip and the
      `/goal` command; off for revert hides "Revert to here" on a turn. */
  goalEnabled?: boolean;
  goalMaxTurns?: number;
  revertEnabled?: boolean;
  /** Lets the parent pane feed review-panel line comments into this
      conversation's annotation lane. Registered on mount, cleared on unmount. */
  registerAnnotationSink?: (sink: ((input: DiffNoteInput) => void) | null) => void;
  defaultIde?: IdeId | null;
  detectedIdes?: DetectedIde[];
  /** Opens this pane's workspace in the given IDE (session actions menu). */
  onOpenInIde?: (ide: IdeId) => void;
  onSendSessionInput: (
    sessionId: string,
    input: string,
    model: ModelPickerSelection,
    agentMode: AgentMode,
    attachments?: ComposerAttachment[],
    agentReferences?: AgentReference[],
    delivery?: FollowUpDelivery,
  ) => Promise<SendInputResult>;
  /** Follow-ups composed while the agent was running. Render as cancellable
      chips above the composer; cleared from the parent as the queue drains. */
  pendingMessages?: PendingMessage[];
  onCancelQueuedMessage?: (sessionId: string, messageId: string) => Promise<void>;
  onSendQueuedMessageNow?: (
    sessionId: string,
    messageId: string,
    delivery?: QueuedMessageDelivery,
  ) => Promise<void>;
  onMultitask?: (
    sessionId: string,
    prompt: string,
    provider: ProviderId,
    pendingMessageId?: string,
  ) => Promise<void>;
  onTerminateSession: (sessionId: string, options?: TerminateSessionOptions) => Promise<void>;
  onClearSession: (sessionId: string) => Promise<void>;
  onForkSession?: (sessionId: string, options?: ForkSessionOptions) => Promise<void>;
  onRunCheck?: (workspaceId: string, command: string) => Promise<void>;
  onToggleLog: () => void;
  /** Called when the user clicks a file reference inside agent text. When
      provided, the chip routes to the in-app right panel by default, with
      ⌘/Ctrl-click flagged via `preferIde` for the external IDE shortcut. */
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
  onOpenAgent?: (tool: ToolCall) => void;
  /** Opens a multitask's chat in this pane's dock, beside the subagents. */
  onOpenMultitask?: (sessionId: string) => void;
  /** Fills a multitask's transcript on demand, so its row can quote the
   *  question it is stopped on. */
  onLoadSessionEvents?: (sessionId: string) => Promise<void>;
  /** Multitasks dispatched from this session. Their rows read state from the
   *  session row rather than from the timeline, which only knows what was
   *  written. */
  multitasks?: MultitaskChild[];
  /** Docked chats only: promote this chat to the pane beside the panel. */
  onExpandToFullChat?: () => void;
  project: ProjectSummary | null;
  rawOutputs: RawProviderOutput[];
  review: ReviewState;
  session: SessionSummary | null;
  workspace: WorkspaceSummary | null;
}): JSX.Element {
  const sessionId = session?.id ?? null;
  const {
    status,
    setStatus,
    selectedModel,
    setSelectedModelForSession,
    inputRef,
    shouldRefocusInput,
    pendingAnnotations,
    addAnnotation,
    removeAnnotation,
    clearAnnotations,
    openFilePaths,
  } = useSessionComposerState({ session, isFocused, review, registerAnnotationSink });
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const [optimisticUserMessages, setOptimisticUserMessages] = useState<OptimisticUserMessage[]>([]);
  useEffect(() => {
    setOptimisticUserMessages([]);
  }, [sessionId]);
  // `events` is sorted descending upstream (mergeDashboardDelta), so a reverse
  // gives ascending order for free without a per-tick string comparator pass.
  const reconciledOptimisticUserMessages = useMemo(() => {
    let changed = false;
    const currentSessionMessages = optimisticUserMessages.filter((pending) => {
      const belongsToCurrentSession = pending.event.sessionId === sessionId;
      if (!belongsToCurrentSession) changed = true;
      return belongsToCurrentSession;
    });
    const acknowledgedEventIds = new Set(
      currentSessionMessages.flatMap(({ acknowledgedByEventId }) =>
        acknowledgedByEventId ? [acknowledgedByEventId] : [],
      ),
    );
    // Match oldest-first so one persisted row can acknowledge only the send
    // that produced it when identical follow-ups are submitted in sequence.
    const reconciledOldestFirst = [...currentSessionMessages].reverse().map((pending) => {
      if (pending.acknowledgedByEventId) return pending;
      const acknowledgement = [...events]
        .reverse()
        .find(
          (event) =>
            !acknowledgedEventIds.has(event.id) &&
            !pending.eventIdsAtSend.has(event.id) &&
            event.sessionId === pending.event.sessionId &&
            event.type === "user.message" &&
            event.message === pending.event.message,
        );
      if (!acknowledgement) return pending;
      changed = true;
      acknowledgedEventIds.add(acknowledgement.id);
      return { ...pending, acknowledgedByEventId: acknowledgement.id };
    });
    // Keep acknowledgements as tombstones while an identical send is still
    // pending. Otherwise the same persisted row would be reused on the next
    // render and briefly swallow the later bubble too.
    const unacknowledgedMessages = new Set(
      reconciledOldestFirst
        .filter(({ acknowledgedByEventId }) => acknowledgedByEventId === null)
        .map(({ event }) => event.message),
    );
    const retained = reconciledOldestFirst.filter(({ event, acknowledgedByEventId }) => {
      const keep = acknowledgedByEventId === null || unacknowledgedMessages.has(event.message);
      if (!keep) changed = true;
      return keep;
    });
    return changed ? retained.reverse() : optimisticUserMessages;
  }, [events, optimisticUserMessages, sessionId]);
  useEffect(() => {
    if (reconciledOptimisticUserMessages === optimisticUserMessages) return;
    setOptimisticUserMessages(reconciledOptimisticUserMessages);
  }, [optimisticUserMessages, reconciledOptimisticUserMessages]);
  const visibleOptimisticUserMessages = useMemo(
    () =>
      reconciledOptimisticUserMessages.filter(
        ({ acknowledgedByEventId }) => acknowledgedByEventId === null,
      ),
    [reconciledOptimisticUserMessages],
  );
  const liveEvents = useMemo(
    () => [
      ...visibleOptimisticUserMessages.map(({ event }) => event),
      ...eventsAfterLatestClear(events),
    ],
    [events, visibleOptimisticUserMessages],
  );
  const liveRawOutputs = useMemo(
    () => outputsAfterClear(rawOutputs, latestClearEvent(events)),
    [events, rawOutputs],
  );
  const conversationEvents = useMemo(() => buildConversationEvents(liveEvents), [liveEvents]);
  const openRunAt = useMemo(() => openRunMarkerAt(liveEvents), [liveEvents]);
  // Child session state and title by id: a multitask row believes these over
  // its own timeline, which knows only what was written at dispatch — not a
  // turn that ended while the app was shut, and not the short title minted a
  // second or two after the dispatch row landed.
  //
  // Keyed on the values themselves, not on the array: `multitasksByParentSession`
  // rebuilds its arrays on every snapshot delta, and this map is a prop of every
  // memoized turn — keying on the array identity re-rendered the whole
  // transcript each time any session row changed. A title is free text, so the
  // separators are control characters no label can contain.
  const multitaskLiveKey = (multitasks ?? [])
    .map((child) =>
      [
        child.session.id,
        child.session.state,
        child.workspace?.taskLabel ?? "",
        child.session.attention,
        child.pendingApproval?.command ?? "",
        child.session.startedAt ?? "",
      ].join("\u0000"),
    )
    .join("\u0001");
  const multitaskLive = useMemo(
    () =>
      new Map<string, MultitaskLive>(
        multitaskLiveKey
          .split("\u0001")
          .filter((entry) => entry.length > 0)
          .map((entry) => {
            const [id, state, taskLabel, attention, approvalCommand, startedAt] =
              entry.split("\u0000");
            return [
              id,
              {
                state,
                taskLabel,
                attention: attention as SessionSummary["attention"],
                approvalCommand: approvalCommand || null,
                startedAt: startedAt || null,
              },
            ] as const;
          }),
      ),
    [multitaskLiveKey],
  );
  const stopMultitask = useCallback(
    (sessionId: string): void => {
      void onTerminateSession(sessionId);
    },
    [onTerminateSession],
  );
  const askSideChat = useMemo(() => {
    if (!onOpenSideChat) return undefined;
    return (selection: ChatSelection): void => {
      void onOpenSideChat(buildSideChatSeed(selection.text, conversationEvents)).catch((error) => {
        showErrorToast(error instanceof Error ? error.message : "Could not open a chat.");
      });
    };
  }, [conversationEvents, onOpenSideChat]);
  const askDetails = useMemo(() => {
    if (!onOpenDetails) return undefined;
    return (selection: ChatSelection): void => {
      void onOpenDetails(buildDetailsSeed(selection.text, conversationEvents), {
        // The popup hides the seed excerpt; this closure lets its header
        // button attach that excerpt to this composer instead.
        attachToChat: () => addAnnotation(selection),
      }).catch((error) => {
        showErrorToast(
          error instanceof Error ? error.message : "Could not open the details popup.",
        );
      });
    };
  }, [addAnnotation, conversationEvents, onOpenDetails]);
  // Hide the raw-stdout fallback as soon as ANY renderable content exists —
  // a streamed message OR a tool call. Otherwise the agent's first beat (often
  // a tool_use before any text) flashes the raw provider JSONL through the
  // gray .chat-bubble.terminal-transcript pre while normalized events catch up.
  // `session.streaming` is the one-shot beacon the runtime fires on the first
  // byte from the child; counting it here suppresses the JSON dump that
  // otherwise leaks the 8 KB system-init payload into the chat while Claude
  // is still in its pre-answer thinking phase.
  const hasRenderableContent = hasRenderableSessionContent(conversationEvents, liveEvents);
  const terminalTranscript = useMemo(
    () =>
      hasRenderableContent ? "" : buildTerminalTranscript(liveRawOutputs, session?.id ?? null),
    [liveRawOutputs, session?.id, hasRenderableContent],
  );

  // A running session or one waiting on user input can hold a genuinely
  // in-flight tool. Passing this lets buildSessionToolCalls retire a tool whose
  // `command.completed` was dropped (e.g. an oversized image tool_result) once
  // the provider stops, instead of leaving a tool row spinning forever.
  const sessionRunning = session?.state === "running";
  const sessionProviderActive = sessionRunning || session?.state === "waiting";
  const toolCalls = useMemo(
    () =>
      buildSessionToolCalls(
        liveEvents,
        sessionProviderActive,
        session?.state === "failed" || session?.state === "cancelled",
      ),
    [liveEvents, session?.state, sessionProviderActive],
  );
  const agentCodenames = useMemo(() => assignAgentCodenames(toolCalls), [toolCalls]);
  // The workspace card's Subagents section reads the same tool list the agent
  // tabs do, so its avatars and counts can never disagree with the tabs.
  const subagentCluster = useMemo(
    () => buildSubagentCluster(toolCalls, agentCodenames, multitasks ?? []),
    [toolCalls, agentCodenames, multitasks],
  );

  // The card counts what the dock's tab strip counts, so opening it must show
  // those tabs — not just the empty dock. `review.openAgents` only reveals the
  // panel, which is why a multitask opened from Alongside landed on "Nothing
  // open here" until its row above the composer had been clicked once.
  const handleOpenAgents = useCallback((): void => {
    if (!subagentCluster || subagentCluster.entries.length === 0) {
      review.openAgents();
      return;
    }
    const tabIdFor = (entry: { toolUseId: string; multitask: boolean }): string =>
      entry.multitask ? multitaskTabId(entry.toolUseId) : entry.toolUseId;
    const clusterTabIds = new Set(subagentCluster.entries.map(tabIdFor));
    const preferred =
      subagentCluster.entries.find((entry) => entry.status === "running") ??
      subagentCluster.entries[0];
    if (!preferred) {
      review.openAgents();
      return;
    }
    const previousActive = review.agentTabs.activeTabId;
    const openIds = new Set(review.agentTabs.tabIds);
    // Open what the card counted but the dock never saw, preferred last so it
    // ends active when it is among the missing.
    const missing = subagentCluster.entries.filter((entry) => !openIds.has(tabIdFor(entry)));
    const orderedMissing = [...missing].sort((a, b) => {
      if (a.toolUseId === preferred.toolUseId) return 1;
      if (b.toolUseId === preferred.toolUseId) return -1;
      return 0;
    });
    for (const entry of orderedMissing) {
      if (entry.multitask) review.openMultitask(entry.toolUseId);
      else review.openAgent(entry.toolUseId);
    }
    if (missing.length === 0) {
      // Everything was already open: stay where the reader was when that is
      // one of these tabs, otherwise show the running one.
      if (previousActive && clusterTabIds.has(previousActive)) {
        review.openAgents();
      } else if (preferred.multitask) {
        review.openMultitask(preferred.toolUseId);
      } else {
        review.openAgent(preferred.toolUseId);
      }
      return;
    }
    // Missing tabs are open now. When the reader was already on one of these
    // tabs, opening the others stole it — hand it back. Otherwise, when the
    // preferred tab was already open, the opens above left another tab active.
    if (previousActive && clusterTabIds.has(previousActive)) {
      review.agentTabs.selectTab(previousActive);
      review.openAgents();
    } else if (!openIds.has(tabIdFor(preferred))) {
      if (preferred.multitask) review.openMultitask(preferred.toolUseId);
      else review.openAgent(preferred.toolUseId);
    } else {
      review.agentTabs.selectTab(tabIdFor(preferred));
      review.openAgents();
    }
  }, [review, subagentCluster]);

  const conversationItems = useMemo(
    () => foldConversationItems(conversationEvents, toolCalls),
    [conversationEvents, toolCalls],
  );

  const renderItems = useMemo(
    (): RenderItem[] => foldRenderItems(conversationItems, session),
    [conversationItems, session],
  );
  const { checkpointIds, refresh: refreshCheckpoints } = useTurnCheckpoints(
    revertEnabled ? workspace?.id : undefined,
    session?.state,
    workspace?.lastActivityAt,
  );
  // A fresh callback per row defeats the turn memo on every window fill step.
  const handleReverted = useCallback(() => {
    refreshCheckpoints();
    review.workspaceFiles.refreshList();
    review.openChangesPanel();
  }, [refreshCheckpoints, review]);
  // A turn whose before-turn checkpoint failed carries the reason on its own
  // user message, keyed the same way `checkpointIds` is. Without this the
  // Revert control simply never appeared for that turn, which reads as the
  // feature being broken rather than as the checkpoint being missing.
  const checkpointUnavailable = useMemo(() => {
    const reasons = new Map<string, string>();
    if (!revertEnabled) return reasons;
    for (const event of events) {
      if (event.type !== "user.message") continue;
      const reason = readCheckpointUnavailableReason(event.payload);
      if (reason) reasons.set(event.id, reason);
    }
    return reasons;
  }, [events, revertEnabled]);

  // Multitask events keep their launch-turn association in the fold so a
  // later finish still merges into the right notice. The visible rows live in
  // a card above the composer, where they stay in view after the parent turn
  // ends and the dispatch point has scrolled away.
  const [dismissedMultitasks, setDismissedMultitasks] = useState(readDismissedMultitasks);
  // A dismissed row stays gone unless its chat wants something again: answered
  // from the dock tab it is new work, and new work belongs in the card.
  const composerMultitaskNotices = useMemo(
    () =>
      renderItems
        .flatMap((item) => (item.kind === "turn" ? item.multitasks : []))
        .filter((notice) => {
          const childId = notice.childSessionId;
          if (!childId || !dismissedMultitasks.has(childId)) return true;
          const live = multitaskLive.get(childId);
          const status = multitaskDisplayStatus(live?.state ?? notice.state, live?.attention);
          return status === "running" || status === "needs-you";
        }),
    [renderItems, dismissedMultitasks, multitaskLive],
  );
  const dismissMultitaskRow = useCallback((sessionId: string): void => {
    setDismissedMultitasks((current) => dismissMultitask(current, sessionId));
  }, []);
  const transcriptRenderItems = useMemo(
    () =>
      renderItems.filter(
        (item) =>
          item.kind !== "turn" ||
          item.assistantEvents.length > 0 ||
          item.steerEvents.length > 0 ||
          item.todo !== undefined ||
          item.toolItems.length > 0,
      ),
    [renderItems],
  );
  const latestConversationIndex = useMemo(() => {
    for (let index = transcriptRenderItems.length - 1; index >= 0; index -= 1) {
      if (transcriptRenderItems[index]?.kind !== "session-note") return index;
    }
    return -1;
  }, [transcriptRenderItems]);
  // Compaction splits the transcript, but does not finish the provider's work.
  // Keep the preceding turn active until resumed output owns the next section.
  // Question-dock selection still uses the actual latest conversation item.
  const latestTurnIndex = useMemo(() => {
    for (let index = latestConversationIndex; index >= 0; index -= 1) {
      const item = transcriptRenderItems[index];
      if (item?.kind === "compaction" || item?.kind === "session-note") continue;
      return item?.kind === "turn" ? index : -1;
    }
    return -1;
  }, [latestConversationIndex, transcriptRenderItems]);
  const [visibleCount, setVisibleCount] = useState(CONVERSATION_WINDOW);
  // How many items are mounted while the window fills after the first paint;
  // null once it is full. Rows grow above the reader, and the scroll
  // controller keeps the bottom pinned or the reading anchor in place.
  const [mountLimit, setMountLimit] = useState<number | null>(FIRST_PAINT_ITEMS);
  // A different session starts from the bottom again. Reset during render: a
  // pane that changes session in place must not mount the full window first.
  const [windowSessionId, setWindowSessionId] = useState(sessionId);
  if (windowSessionId !== sessionId) {
    setWindowSessionId(sessionId);
    setVisibleCount(CONVERSATION_WINDOW);
    setMountLimit(FIRST_PAINT_ITEMS);
  }
  const windowTarget = Math.min(visibleCount, transcriptRenderItems.length);
  const windowFilling = mountLimit !== null && mountLimit < windowTarget;
  // A failed backfill loads nothing more, so it ends the fill too.
  const historySettled = eventsBackfilled || historyLoadFailed;
  // What Show earlier offers: items outside the full window, not the ones the
  // fill has yet to mount.
  const fullWindowStart = Math.max(0, transcriptRenderItems.length - visibleCount);
  const windowStart = windowFilling
    ? Math.max(0, transcriptRenderItems.length - mountLimit)
    : fullWindowStart;
  const windowedItems = useMemo(
    () => transcriptRenderItems.slice(windowStart),
    [transcriptRenderItems, windowStart],
  );
  const lastTurnPromptId = useMemo(() => {
    for (let i = transcriptRenderItems.length - 1; i >= 0; i -= 1) {
      const item = transcriptRenderItems[i];
      if (!item || item.kind !== "user-message") continue;
      // A steer adds guidance to the active turn. Keep its scroll anchor and
      // following/detached state instead of jumping to the guidance bubble.
      const canonical = decodeTimelineEvent(item.event);
      if (canonical.kind === "message" && canonical.delivery !== "steer") return item.event.id;
    }
    return null;
  }, [transcriptRenderItems]);

  // ↑ in an empty composer steps back through these for editing, newest
  // first: everything the user typed, steers included, since the last one is
  // where a typo or afterthought is. A repeat of the prompt before it is one
  // stop, not two.
  const sentPrompts = useMemo(() => {
    const prompts: string[] = [];
    for (const item of transcriptRenderItems) {
      if (item.kind !== "user-message") continue;
      const text = item.event.message.trim();
      if (text && text !== prompts[prompts.length - 1]) prompts.push(text);
    }
    return prompts;
  }, [transcriptRenderItems]);

  // The card floats in the right gutter whenever the conversation column is
  // wide enough to hold it without overlapping the transcript, regardless of
  // whether a right-hand panel is docked.
  // Only a mounted card earns the right gutter. The attribute says the card is
  // in the tree; the container queries in chat-workspace-card.css decide the
  // widths where it is on screen and the transcript slides left for it.
  const workspaceCardMounted = workspaceCardEnabled && workspace?.kind === "git";
  const conversationScrollRef = useRef<HTMLDivElement | null>(null);
  // The width gate lives in CSS (chat-workspace-card.css keeps the card
  // `display: none` until the pane can hold it beside the transcript), so
  // enabling it in a narrow pane changes nothing on screen. Asking the DOM
  // whether the card actually appeared keeps CSS the single source of truth
  // while turning the silent no-op into an explained one.
  const handleToggleWorkspaceCard = useMemo(() => {
    if (!onToggleWorkspaceCard) return undefined;
    return (): void => {
      const enabling = !workspaceCardEnabled;
      onToggleWorkspaceCard();
      if (!enabling || !workspace) return;
      requestAnimationFrame(() => {
        const card = conversationScrollRef.current?.querySelector('aside[aria-label="Workspace"]');
        if (!(card instanceof HTMLElement)) {
          // A side chat has no worktree, so the card has nothing to summarize
          // and never renders. Silence there is the same lie as silence in a
          // pane too narrow to hold it.
          setStatus({
            kind: "info",
            message: "Workspace card is on. It shows up on chats that have a git worktree.",
          });
          return;
        }
        if (getComputedStyle(card).display === "none") {
          setStatus({
            kind: "info",
            message:
              "Workspace card is on, but this pane is too narrow to show it. Widen the pane or pick a narrower chat width in Settings.",
          });
        }
      });
    };
  }, [onToggleWorkspaceCard, workspaceCardEnabled, workspace, setStatus]);
  const changeSummary = useMemo(() => {
    if (review.filesState !== "ready" || review.files.length === 0) {
      return null;
    }
    const totals = summarizeChangedFiles(review.files);
    return {
      fileCount: review.files.length,
      additions: totals.additions,
      deletions: totals.deletions,
      isOpen: review.isPanelOpen && review.layout.modes.includes("changes"),
      onOpen: review.toggleChangesPanel,
    };
  }, [
    review.files,
    review.filesState,
    review.isPanelOpen,
    review.layout.modes,
    review.toggleChangesPanel,
  ]);
  // Composer is enabled whenever the session is alive. During `running`,
  // typed messages get queued in main and drain when the current turn
  // finishes. `complete` and `cancelled` are also enabled because main's
  // sendInput re-launches the agent when no live handle exists, so the user
  // can keep chatting after a turn ends or they hit Stop. `failed` is enabled
  // for the same reason: a session marked failed (most commonly because its
  // provider process didn't survive an app restart — orphan recovery) has no
  // live handle, so sending input takes the same relaunch-with-resume path and
  // continues the conversation. An archived workspace can only be read.
  const canSend = Boolean(
    session &&
    workspace?.state !== "archived" &&
    ["complete", "waiting", "running", "cancelled", "failed"].includes(session.state),
  );
  // Currently running → the next submit goes onto the queue rather than
  // straight to the agent. Used to tweak placeholder and Send tooltip copy.
  const isQueueing = session?.state === "running";
  // Rows that belong to a launched subagent never render in the parent chat.
  // Letting them drive the parent's progress state made the Thinking label
  // blink on every child heartbeat while the parent was only waiting.
  const childToolUseIds = useMemo(() => subAgentToolUseIds(toolCalls), [toolCalls]);
  const lastSignificantEvent = useMemo(
    () => lastSignificantSessionEvent(liveEvents, childToolUseIds),
    [childToolUseIds, liveEvents],
  );
  const canonicalLastSignificantEvent = lastSignificantEvent
    ? decodeTimelineEvent(lastSignificantEvent)
    : null;
  // A send from this pane proves a turn is starting, whether or not the
  // backend has flipped the session to `running` and whether or not the new
  // `user.message` has reached the renderer yet. Without this the chat sat
  // blank for as long as the provider took to emit its first event: every
  // progress cue below is gated on `state === "running"`, and a relaunching
  // or queue-draining follow-up reaches the transcript before that flip does.
  // The baseline is the newest agent-response id at send time, so the local
  // state releases the instant the provider says anything of its own.
  const lastAgentResponseId = useMemo(
    () => lastAgentResponseEvent(liveEvents, childToolUseIds)?.id ?? null,
    [childToolUseIds, liveEvents],
  );
  const lastAgentResponseIdRef = useRef<string | null>(lastAgentResponseId);
  useEffect(() => {
    lastAgentResponseIdRef.current = lastAgentResponseId;
  }, [lastAgentResponseId]);
  // The state the session sat in when the send left this pane. A relaunching
  // follow-up is sent *from* a terminal state, so the terminal check below has
  // to ask whether the session fell into one after the send, not whether it was
  // already in one.
  const sessionStateRef = useRef<SessionSummary["state"] | null>(session?.state ?? null);
  useEffect(() => {
    sessionStateRef.current = session?.state ?? null;
  }, [session?.state]);
  const [turnStartBaseline, setTurnStartBaseline] = useState<{
    agentResponseId: string | null;
    state: SessionSummary["state"] | null;
    /** Wall-clock send time: the true start of the pre-first-event silent
     *  stretch, which the Thinking label's elapsed clock anchors on. */
    sentAtMs: number;
  } | null>(null);
  const sendSessionInput = useCallback(
    async (
      targetSessionId: string,
      text: string,
      model: ModelPickerSelection,
      mode: AgentMode,
      attachments?: ComposerAttachment[],
      _agentReferences?: AgentReference[],
      delivery: FollowUpDelivery = "queue",
    ): Promise<void> => {
      const optimisticId = `optimistic:${targetSessionId}:${uuidV4()}`;
      const echoed = sessionStateRef.current !== "running";
      if (echoed) {
        setOptimisticUserMessages((current) => [
          {
            event: {
              id: optimisticId,
              sessionId: targetSessionId,
              type: "user.message",
              message: text,
              payload: { source: "composer" },
              createdAt: new Date().toISOString(),
            },
            eventIdsAtSend: new Set(eventsRef.current.map((event) => event.id)),
            acknowledgedByEventId: null,
          },
          ...current,
        ]);
      }
      turnSawLiveStateRef.current = false;
      setTurnStartBaseline({
        agentResponseId: lastAgentResponseIdRef.current,
        state: sessionStateRef.current,
        sentAtMs: Date.now(),
      });
      const dropOptimisticSend = (): void => {
        setOptimisticUserMessages((current) =>
          current.filter(({ event }) => event.id !== optimisticId),
        );
        setTurnStartBaseline(null);
      };
      let result: SendInputResult;
      try {
        // An Auto selection describes the displayed route, not a user pin.
        // Keep that distinction across the async send so a stale dashboard
        // cannot overwrite a newer route or a pin from another window.
        const deliveryModel: ModelPickerSelection =
          targetSessionId === session?.id &&
          isAutoTier(session?.autoTier) &&
          model.provider === session?.provider &&
          model.modelId === resolveModelId(session?.provider, session?.modelId) &&
          (model.reasoningEffort ?? null) === (session?.reasoningEffort ?? null)
            ? { ...model, autoTier: session?.autoTier }
            : model;
        const mentionedNames = new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
        const references =
          (model.provider === "claude" ||
            model.provider === "codex" ||
            model.provider === "opencode" ||
            (model.provider === "cursor" && model.modelId !== "composer-2.5")) &&
          model.provider === session?.provider &&
          targetSessionId === session?.id
            ? nativeAgentReferences(
                toolCalls,
                agentCodenames,
                session?.providerConversationId,
              ).filter((reference) => mentionedNames.has(reference.name.toLowerCase()))
            : [];
        if (references.length > 0) {
          if (delivery === "steer") {
            result = await onSendSessionInput(
              targetSessionId,
              text,
              deliveryModel,
              mode,
              attachments,
              references,
              delivery,
            );
          } else {
            result = await onSendSessionInput(
              targetSessionId,
              text,
              deliveryModel,
              mode,
              attachments,
              references,
            );
          }
        } else {
          if (delivery === "steer") {
            result = await onSendSessionInput(
              targetSessionId,
              text,
              deliveryModel,
              mode,
              attachments,
              undefined,
              delivery,
            );
          } else {
            result = await onSendSessionInput(
              targetSessionId,
              text,
              deliveryModel,
              mode,
              attachments,
            );
          }
        }
      } catch (error) {
        dropOptimisticSend();
        throw error;
      }
      // The backend queued the input behind a turn it still holds, though the
      // session did not read as running (waiting on an approval). The queue
      // chip shows it, so the echo would duplicate it and the cue would count
      // for a turn this send did not start. Behind a running turn there was no
      // echo, and the cue stays because that turn is still working.
      if (result.queued && echoed) dropOptimisticSend();
    },
    [
      onSendSessionInput,
      session?.id,
      session?.provider,
      session?.providerConversationId,
      session?.autoTier,
      // oxlint-disable-next-line argmax/no-raw-model-id -- a dependency key, not a read of the model.
      session?.modelId,
      session?.reasoningEffort,
      toolCalls,
      agentCodenames,
    ],
  );
  const isTurnStarting = turnStartBaseline !== null;
  // Whether the session reached a live state after the send. A follow-up sent
  // from a terminal state relaunches, and the relaunched turn can end in the
  // SAME terminal state the send started from: cancelled → running → cancelled.
  // Reading the terminal state against the pre-send state alone would then call
  // it "no new terminal state" and strand the cue forever.
  const turnSawLiveStateRef = useRef(false);
  useEffect(() => {
    if (turnStartBaseline === null) return;
    if (
      session?.state === "running" ||
      session?.state === "waiting" ||
      session?.state === "blocked"
    ) {
      turnSawLiveStateRef.current = true;
    }
    const agentTookOver = lastAgentResponseId !== turnStartBaseline.agentResponseId;
    // A send that could not start a turn (stop, crash) must not leave the
    // pane pretending the agent is about to speak. Only a *new* terminal state
    // says that: sending to a `failed` session — an orphan the app adopted back
    // after a restart — or to a `cancelled` one is the ordinary relaunch path,
    // and reading its pre-send state as a dead turn dropped the cue half a
    // second after the send and left the pane blank until the provider spoke.
    // "New" therefore means either a terminal state the send did not start
    // from, or any terminal state after the session verifiably went live.
    const turnCannotStart =
      (session?.state === "failed" ||
        session?.state === "cancelled" ||
        session?.state === "complete") &&
      (session.state !== turnStartBaseline.state || turnSawLiveStateRef.current);
    if (agentTookOver || turnCannotStart) {
      turnSawLiveStateRef.current = false;
      setTurnStartBaseline(null);
    }
  }, [lastAgentResponseId, session?.state, turnStartBaseline]);
  // Show the "Thinking" indicator whenever the turn is running but nothing on
  // screen conveys live progress *right now*. The two things that already say
  // "work is happening" are:
  //   (a) assistant text actively streaming (the latest event is a delta), and
  //   (b) the running spinner on a visible tool row.
  // Note we key on a *streaming* delta, not on any completed message: after a
  // finished chunk ("now I'll edit the file"), silent work should still show
  // Thinking. AskUserQuestion tools are hidden behind the question dock, so a
  // running instance gives no on-screen indicator. Treat it as "no visible
  // tool running" and let Thinking show. Subagent
  // child rows fold under their launch row and never render in the parent
  // chat, so they are not visible progress either. While a turn is starting the
  // newest delta belongs to the *previous* turn, so it is history, not live
  // streaming.
  // Reasoning arrives as a `message.delta` too (`thinking: true`), and it is
  // not visible answer text: after an answer it renders as a collapsed Thought,
  // and at the lowest verbosity it is dropped from the turn. Counting it as
  // streaming let a model reason silently for 20 s behind no cue at all.
  const isStreamingText =
    !isTurnStarting &&
    canonicalLastSignificantEvent?.kind === "message" &&
    canonicalLastSignificantEvent.role === "assistant" &&
    canonicalLastSignificantEvent.phase === "delta" &&
    canonicalLastSignificantEvent.content === "answer";
  const anyVisibleToolRunning = useMemo(
    () =>
      toolCalls.some(
        (tool) =>
          tool.status === "running" &&
          tool.parentToolUseId === null &&
          // A backgrounded agent's launch row advances only when the child
          // reports its own terminal state. Reading the receipt itself as
          // visible progress silences this cue throughout the child's work.
          !tool.backgroundLaunch &&
          !isAskUserQuestionToolName(tool.name),
      ),
    [toolCalls],
  );
  // An outstanding question means the agent has
  // handed the turn over to the user — even if the probe is still alive
  // briefly emitting fallback text. From the user's perspective the agent
  // is *waiting*, not thinking. Suppress Thinking until the user submits
  // (which lands a new `user.message`, advancing `lastUserMessageTime` past
  // the tool's `createdAt`).
  const hasOutstandingCardAsk = useMemo(
    () => sessionHasOutstandingCardAsk(liveEvents, toolCalls),
    [liveEvents, toolCalls],
  );
  // The turn is live and nothing visible is progressing this instant. True both
  // for the pre-answer beat (nothing emitted yet) and for mid-turn pauses (the
  // agent finished a chunk and is silently working on the next step). The Codex
  // `session.streaming` first-byte beacon is raw bytes, not user-visible
  // progress; it still suppresses the raw-stdout transcript via
  // `hasRenderableContent`.
  // A pre-answer Thought block is already on screen, expanded and labelled
  // "Thinking", so the generic line would be a second cue for one beat. Once
  // the turn has answer text the block goes quiet and this releases.
  const liveThoughtVisible = useMemo(() => {
    if (isTurnStarting) return false;
    const latest = renderItems[renderItems.length - 1];
    if (latest?.kind !== "turn") return false;
    return liveThoughtOwnsProgress({
      assistantEvents: latest.assistantEvents,
      toolItems: latest.toolItems,
      isLatestTurn: true,
      sessionRunning,
      isPausedOnUserInput: hasOutstandingCardAsk,
    });
  }, [hasOutstandingCardAsk, isTurnStarting, renderItems, sessionRunning]);
  const agentWorkingSilently =
    sessionRunning &&
    !anyVisibleToolRunning &&
    !hasOutstandingCardAsk &&
    !liveThoughtVisible &&
    !isStreamingText;
  // The most recent visible call, which keeps the beat while the cue waits out
  // its adaptive gap. Three of the five providers report a call's start and its
  // finish in the same instant (see lib/activityBeat.ts), so a rule that only
  // lights a *running* call leaves their tool lines dead.
  const lastSettledVisibleToolId = useMemo(() => {
    let newest: { id: string; at: string } | null = null;
    for (const tool of toolCalls) {
      if (tool.parentToolUseId !== null || tool.backgroundLaunch) continue;
      if (isAskUserQuestionToolName(tool.name)) continue;
      const at = tool.completedAt ?? tool.createdAt;
      if (!at) continue;
      if (newest === null || at >= newest.at) newest = { id: tool.id, at };
    }
    return newest?.id ?? null;
  }, [toolCalls]);
  // Compaction is minutes of provider-side silence with its own live marker in
  // the transcript. A second "Thinking" line under it would say less, not more.
  const compacting = useMemo(() => isCompacting(liveEvents), [liveEvents]);
  // A finished assistant message ends the beat that produced it: the text now
  // on screen is the progress cue, so the indicator comes down and only claims
  // the *next* silent gap, once this window elapses. Suppressing at the source
  // rather than only delaying the first show is what makes it provider-shaped
  // rather than Claude-shaped: Codex and OpenCode deliver an answer as one
  // atomic `message.completed` with no answer deltas at all, so nothing ever
  // arrived afterwards to hide a label already up from the reasoning gap
  // before it, and it sat under the finished answer until the session state
  // flipped — a second or so later, since that flip waits for the provider
  // process to exit. Claude and Cursor stream deltas right up to their
  // completion and so were only ever exposed to the same tail on a turn that
  // ended silently.
  const answerBeatId =
    canonicalLastSignificantEvent?.kind === "message" &&
    canonicalLastSignificantEvent.role === "assistant" &&
    canonicalLastSignificantEvent.phase === "completed"
      ? canonicalLastSignificantEvent.raw.id
      : null;
  // Both waits below count from when the beat began, not from when this pane
  // first saw it, so a reopened session serves only what is left of them.
  const lastSignificantEventAt = lastSignificantEvent?.createdAt ?? null;
  const lastSignificantEventAtMs = useMemo(() => {
    if (lastSignificantEventAt === null) return null;
    const ms = Date.parse(lastSignificantEventAt);
    return Number.isFinite(ms) ? ms : null;
  }, [lastSignificantEventAt]);
  // Held as the id whose window has *expired*, not as a "settling" flag: a flag
  // starts false, so the first render after the message lands would still claim
  // the beat for one commit and flash the label before the effect could set it.
  const [settledAnswerId, setSettledAnswerId] = useState<string | null>(null);
  const isAnswerSettling = answerBeatId !== null && settledAnswerId !== answerBeatId;
  useEffect(() => {
    if (answerBeatId === null) return;
    const remaining = remainingDelayMs(
      THINKING_AFTER_ASSISTANT_COMPLETED_DELAY_MS,
      lastSignificantEventAtMs,
    );
    if (remaining === 0) {
      setSettledAnswerId(answerBeatId);
      return;
    }
    const timer = window.setTimeout(() => setSettledAnswerId(answerBeatId), remaining);
    return () => window.clearTimeout(timer);
  }, [answerBeatId, lastSignificantEventAtMs]);
  // Show the generic indicator for any silent gap in a running turn. It stays
  // hidden while text is actively streaming, a visible tool row is running, an
  // answer is still settling, or the agent is waiting on an interactive card.
  //
  // The window between a send and the provider's first visible event is a floor,
  // not one more case for those rules to weigh: it shows the cue outright. Every
  // suppressor above exists to stop this line doubling up with another live cue —
  // streaming text, a spinning tool row, a live Thought, an outstanding card — and
  // before the provider has said anything there is by definition none of that on
  // screen to double up with. Consulting them there only created ways for the
  // pane to go silent for the ten to thirty seconds a relaunched provider takes
  // to speak, which is the one stretch that most needs a sign of life.
  const isThinking = isTurnStarting || (agentWorkingSilently && !compacting && !isAnswerSettling);
  // When this silent stretch began, as far as the transcript can pin it: the
  // last significant event, but never earlier than the send that opened a
  // turn-start beat (that stretch began when the composer fired, not with the
  // previous turn's last word). The Thinking label's elapsed clock anchors on
  // this, so reopening the chat mid-gap keeps counting the real wait instead
  // of restarting from the remount.
  const thinkingAnchorMs = useMemo(() => {
    if (!isThinking) return undefined;
    let anchor: number | null = null;
    const eventMs = lastSignificantEvent ? Date.parse(lastSignificantEvent.createdAt) : NaN;
    if (Number.isFinite(eventMs)) anchor = eventMs;
    if (turnStartBaseline !== null && (anchor === null || turnStartBaseline.sentAtMs > anchor)) {
      anchor = turnStartBaseline.sentAtMs;
    }
    return anchor ?? undefined;
  }, [isThinking, lastSignificantEvent, turnStartBaseline]);
  // The anchor of the line that is on screen, kept past the beat that put it
  // there. A line leaving on a fade outlives its beat, and re-deriving the
  // anchor then would hand the dissolving line a fresh word and restart its
  // clock in the middle of the dissolve.
  const shownThinkingAnchorRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (thinkingAnchorMs !== undefined) shownThinkingAnchorRef.current = thinkingAnchorMs;
  }, [thinkingAnchorMs]);
  // Beats that have already served their wait: a turn the user just started,
  // and a settled answer — reaching here with the answer still newest means
  // its window is spent, so re-showing must not queue a second delay behind it.
  const isInitialThinkingBeat =
    isTurnStarting ||
    lastSignificantEvent === undefined ||
    (canonicalLastSignificantEvent?.kind === "message" &&
      (canonicalLastSignificantEvent.role === "user" ||
        canonicalLastSignificantEvent.phase === "completed"));
  const [isThinkingVisible, setIsThinkingVisible] = useState(false);
  /// The line on its way out, or null. It carries its own anchor so the
  /// dissolving line is the one that was just live rather than a remount.
  const [leavingThinking, setLeavingThinking] = useState<{ anchorMs: number | undefined } | null>(
    null,
  );
  const thinkingShowTimerRef = useRef<number | null>(null);
  /// Which beat the pending wait was scheduled for, so a beat that starts
  /// mid-countdown gets its own wait instead of the previous one's remainder.
  const thinkingShowBeatRef = useRef<string | null>(null);
  const thinkingHideTimerRef = useRef<number | null>(null);
  // This turn's own rhythm, learned as it plays: the gap between each pair of
  // consecutive significant events. Per turn, because a previous turn's pace
  // says nothing about this one's — a read-only question and a twelve-file
  // edit are not the same turn twice.
  const thinkingGapsRef = useRef<{
    turnId: string | null;
    previousAtMs: number | null;
    gaps: number[];
  }>({
    turnId: null,
    previousAtMs: null,
    gaps: [],
  });

  useEffect(() => {
    setIsThinkingVisible(false);
    setLeavingThinking(null);
    setTurnStartBaseline(null);
    turnSawLiveStateRef.current = false;
    thinkingShowBeatRef.current = null;
    thinkingGapsRef.current = { turnId: null, previousAtMs: null, gaps: [] };
    if (thinkingShowTimerRef.current !== null) {
      window.clearTimeout(thinkingShowTimerRef.current);
      thinkingShowTimerRef.current = null;
    }
    if (thinkingHideTimerRef.current !== null) {
      window.clearTimeout(thinkingHideTimerRef.current);
      thinkingHideTimerRef.current = null;
    }
  }, [sessionId]);

  // Declared before the effect that reads the gaps, so a new event is measured
  // on the same commit that decides whether its gap is worth a line.
  useEffect(() => {
    const rhythm = thinkingGapsRef.current;
    if (rhythm.turnId !== lastTurnPromptId) {
      rhythm.turnId = lastTurnPromptId;
      rhythm.previousAtMs = null;
      rhythm.gaps = [];
    }
    if (lastSignificantEventAtMs === null) return;
    // Only forward: the transcript is rebuilt from a set the backfill can
    // reorder, and a negative gap would be read as a burst.
    if (rhythm.previousAtMs !== null && lastSignificantEventAtMs > rhythm.previousAtMs) {
      rhythm.gaps.push(lastSignificantEventAtMs - rhythm.previousAtMs);
    }
    rhythm.previousAtMs = lastSignificantEventAtMs;
  }, [lastSignificantEventAtMs, lastTurnPromptId]);

  useEffect(() => {
    if (isThinking) {
      // A dissolve already under way is left to finish. The beat can come back
      // inside those 140ms — a tool that ends as fast as it started — and
      // yanking the node then cuts the very edge the fade is there to soften.
      // Its timer only clears the exit state; the live line wins the slot the
      // moment it is up.
      if (isThinkingVisible) return;
      // Which beat this is decides what it has to outlast. The pre-answer
      // window is a fixed floor; a mid-turn gap has to beat the rhythm this
      // turn has already established.
      const delayMs = isInitialThinkingBeat
        ? THINKING_FIRST_BEAT_DELAY_MS
        : thinkingGapDelayMs(thinkingGapsRef.current.gaps);
      // No anchor at all — a running session whose transcript is still empty,
      // sent from somewhere other than this pane — leaves nothing to smooth,
      // and serving the wait there is what made a reopened chat sit blank.
      const remaining =
        thinkingAnchorMs === undefined ? 0 : remainingDelayMs(delayMs, thinkingAnchorMs);
      if (remaining === 0) {
        setIsThinkingVisible(true);
        return;
      }
      const beat = `${isInitialThinkingBeat ? "first" : "gap"}:${thinkingAnchorMs}`;
      if (thinkingShowTimerRef.current !== null) {
        if (thinkingShowBeatRef.current === beat) return;
        window.clearTimeout(thinkingShowTimerRef.current);
      }
      thinkingShowBeatRef.current = beat;
      thinkingShowTimerRef.current = window.setTimeout(() => {
        thinkingShowTimerRef.current = null;
        thinkingShowBeatRef.current = null;
        setIsThinkingVisible(true);
      }, remaining);
      return;
    }

    if (thinkingShowTimerRef.current !== null) {
      window.clearTimeout(thinkingShowTimerRef.current);
      thinkingShowTimerRef.current = null;
      thinkingShowBeatRef.current = null;
    }
    if (!isThinkingVisible) return;
    // Down on this commit. Whatever superseded the cue is already on screen,
    // and holding a word on top of a running tool line — which a
    // minimum-visible window did for half a second — is the flash itself.
    setIsThinkingVisible(false);
    // A tool line taking the beat is a hand-off between two lines of the same
    // size and weight, so the outgoing one dissolves into the incoming one.
    // Answer text and a settled turn are the frame the reader has been waiting
    // for, so those cut: a dissolve there dissolves exactly that frame.
    if (!anyVisibleToolRunning) return;
    // A second exit inside the first one's 140ms restarts the fade, so the
    // earlier timer must go rather than cut the new one short.
    if (thinkingHideTimerRef.current !== null) window.clearTimeout(thinkingHideTimerRef.current);
    setLeavingThinking({ anchorMs: shownThinkingAnchorRef.current });
    thinkingHideTimerRef.current = window.setTimeout(() => {
      thinkingHideTimerRef.current = null;
      setLeavingThinking(null);
    }, THINKING_FADE_OUT_MS);
  }, [
    anyVisibleToolRunning,
    isInitialThinkingBeat,
    isThinking,
    isThinkingVisible,
    thinkingAnchorMs,
  ]);

  useEffect(() => {
    return () => {
      if (thinkingShowTimerRef.current !== null) window.clearTimeout(thinkingShowTimerRef.current);
      if (thinkingHideTimerRef.current !== null) window.clearTimeout(thinkingHideTimerRef.current);
    };
  }, []);

  // One breadcrumb per change in what the cue is doing, and why. A cue that
  // fails to show leaves a blank pane and no evidence: the derivation that
  // decided it is gone by the time anyone reads the transcript. Reading the
  // reason off the same values the render uses keeps the record honest — this
  // cannot drift from the behaviour it describes without the render changing
  // too. Debug panel → Logs, scope `renderer::chat`.
  const cueReason: ChatCueReason = isThinkingVisible
    ? "shown"
    : anyVisibleToolRunning
      ? "tool-running"
      : hasOutstandingCardAsk
        ? "card-ask"
        : liveThoughtVisible
          ? "live-thought"
          : isStreamingText
            ? "streaming-text"
            : compacting
              ? "compacting"
              : isAnswerSettling
                ? "answer-settling"
                : "show-delay";
  const lastCueRef = useRef<string | null>(null);
  useEffect(() => {
    // Only while a turn is live. An idle session has no cue to explain, and
    // logging its steady state would bury the transitions that matter.
    if (!sessionRunning && !isTurnStarting) {
      lastCueRef.current = null;
      return;
    }
    if (!sessionId) return;
    const key = `${isThinkingVisible ? "shown" : "hidden"}:${cueReason}`;
    if (lastCueRef.current === key) return;
    lastCueRef.current = key;
    recordChatCue({
      sessionId,
      provider: session?.provider ?? null,
      visible: isThinkingVisible,
      reason: cueReason,
    });
  }, [cueReason, isThinkingVisible, isTurnStarting, session?.provider, sessionId, sessionRunning]);

  // Restored turns must not replay their entrance animation on every reopen.
  // Rows that mount while the window fills are restored too.
  const restoringTranscript = useRestoreWithoutMotion(eventsBackfilled && !windowFilling);
  useTurnPaintReport(sessionId, events);
  const {
    scrollRef: conversationListRef,
    contentRef: conversationContentRef,
    follow: conversationFollow,
    scrollToBottom: scrollConversationToBottom,
    msSinceScrollInput: msSinceConversationScrollInput,
  } = useConversationScroll({ sessionId, items: conversationItems, resetKey: lastTurnPromptId });
  useEffect(() => {
    if (mountLimit === null) return;
    if (!windowFilling) {
      // A cold open backfills in pages, so a short window can still grow.
      if (historySettled) setMountLimit(null);
      return;
    }
    // A timeout queued from a frame callback runs after that frame paints.
    // Growth waits out the reader's scroll input: the anchor correction it
    // causes is a scrollTop write, which stops a WebKit momentum scroll.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const grow = (): void => {
      const quietFor = msSinceConversationScrollInput();
      if (quietFor < SCROLL_INPUT_QUIET_MS) {
        timeout = setTimeout(grow, SCROLL_INPUT_QUIET_MS - quietFor);
        return;
      }
      startTransition(() =>
        setMountLimit((limit) => (limit === null ? null : limit + MOUNT_GROWTH_STEP)),
      );
    };
    const frame = requestAnimationFrame(() => {
      timeout = setTimeout(grow);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
    };
  }, [historySettled, mountLimit, msSinceConversationScrollInput, windowFilling]);
  // The scroll controller preserves the reading anchor across this prepend.
  // During the fill the control finishes the window it already offers.
  const showEarlierItems = (): void => {
    if (windowFilling) {
      setMountLimit(null);
      return;
    }
    setVisibleCount((current) => current + CONVERSATION_WINDOW_STEP);
  };
  const floatingHeading =
    headingLabel ?? project?.name ?? repoNameFromPath(workspace?.path) ?? "Repository";

  const { milestone: prMilestone, finish: finishPrMilestone } = usePrMilestone(workspace);

  // The question the agent is waiting on right now. It can only be in the last
  // turn — answering it sends a user message, which starts a new one — so the
  // panel takes the composer's slot and that turn stops drawing its own card.
  const liveQuestion = useMemo(() => {
    const last = transcriptRenderItems[latestConversationIndex];
    if (!last || last.kind !== "turn") return null;
    const { tool } = collectAskUserQuestionState(last.toolItems);
    if (!tool) return null;
    return { tool, priorItem: transcriptRenderItems[latestConversationIndex - 1] ?? null };
  }, [transcriptRenderItems, latestConversationIndex]);
  // Closing the panel is not declining the question: the composer comes back so
  // the reader can answer in their own words. The question leaves the screen
  // with the panel — the agent's own prose above it is the record of the ask.
  const [dismissedQuestionId, setDismissedQuestionId] = useState<string | null>(null);
  const [composerDraftPresent, setComposerDraftPresent] = useState(false);
  // A blocking question (Codex `request_user_input`, OpenCode's `question`
  // tool) holds the provider's turn open until it is resolved. A plain send
  // would queue behind that turn and never drain, so its answer goes back
  // through the question request whatever the provider.
  const blockingQuestionRequest =
    liveQuestion?.tool.delivery === "blocking" && liveQuestion.tool.requestId
      ? liveQuestion.tool.requestId
      : null;
  const questionDocked =
    liveQuestion !== null &&
    liveQuestion.tool.id !== dismissedQuestionId &&
    (blockingQuestionRequest !== null || !composerDraftPresent);
  // A draft the reader typed outranks the dock, which would cover it. Composer
  // *focus* must not: sending refocuses the input and it keeps that focus for
  // the whole turn, so gating on focus hid almost every question until the
  // chat was reopened. Sticky by id, so clearing the draft cannot drop the
  // panel onto a composer the reader is mid-click in.
  useLayoutEffect(() => {
    if (composerDraftPresent && liveQuestion && !blockingQuestionRequest) {
      setDismissedQuestionId(liveQuestion.tool.id);
    }
  }, [blockingQuestionRequest, composerDraftPresent, liveQuestion]);
  const answerLiveQuestion = useCallback(
    async (answerText: string, answers: QuestionAnswers): Promise<boolean> => {
      if (!session || !liveQuestion) return Promise.resolve(false);
      setStatus(null);
      shouldRefocusInput.current = true;
      if (blockingQuestionRequest) {
        const resolveQuestion = questionActions()?.resolve;
        if (!resolveQuestion) {
          return false;
        }
        try {
          await resolveQuestion({
            sessionId: session.id,
            requestId: blockingQuestionRequest,
            answers,
          });
          setDismissedQuestionId(liveQuestion.tool.id);
          return true;
        } catch {
          return false;
        }
      }
      return sendAfterTerminate(
        session.id,
        session.state === "running",
        onTerminateSession,
        () => sendSessionInput(session.id, answerText, selectedModel, "auto"),
        () => undefined,
      );
    },
    [
      blockingQuestionRequest,
      liveQuestion,
      onTerminateSession,
      selectedModel,
      sendSessionInput,
      session,
      setStatus,
      shouldRefocusInput,
    ],
  );
  const dismissLiveQuestion = useCallback(async (): Promise<boolean> => {
    if (!liveQuestion) return false;
    setStatus(null);
    if (!blockingQuestionRequest || !session) {
      setDismissedQuestionId(liveQuestion.tool.id);
      return true;
    }
    const resolveQuestion = questionActions()?.resolve;
    if (!resolveQuestion) {
      return false;
    }
    try {
      await resolveQuestion({
        sessionId: session.id,
        requestId: blockingQuestionRequest,
        answers: {},
        dismissed: true,
      });
      setDismissedQuestionId(liveQuestion.tool.id);
      return true;
    } catch {
      return false;
    }
  }, [blockingQuestionRequest, liveQuestion, session, setStatus]);

  const goalStatus =
    !floating && session && workspace && goalEnabled ? (
      <Suspense fallback={null}>
        <GoalStatus key={`goal:${session.id}`} session={session} />
      </Suspense>
    ) : null;
  // Exactly one line is live: the cue if it is up, otherwise the call that just
  // landed, and nothing once the turn settles.
  const activityBeatToolId =
    sessionRunning && !isThinkingVisible && !anyVisibleToolRunning && agentWorkingSilently
      ? lastSettledVisibleToolId
      : null;

  return (
    <VisualizationSessionContext.Provider value={session?.id ?? null}>
      <ActivityBeatContext.Provider value={activityBeatToolId}>
        <section
          className="conversation-surface"
          aria-label="Conversation"
          data-workspace-card={workspaceCardMounted ? "true" : undefined}
        >
          <div className="section-heading" data-window-drag={floating ? undefined : true}>
            {floating ? (
              <div className="session-title">
                {workspace && workspace.kind !== "git" ? (
                  <MessagesSquare size={13} aria-hidden="true" className="session-title-icon" />
                ) : (
                  <GitBranch size={13} aria-hidden="true" className="session-title-icon" />
                )}
                <h2>{floatingHeading}</h2>
              </div>
            ) : workspace ? (
              <div className="conversation-path">
                {project && workspace.kind === "git" ? (
                  <span className="conversation-project" title={project.name}>
                    <span>{project.name}</span>
                    <span aria-hidden="true">/</span>
                  </span>
                ) : null}
                <h2 title={workspace.taskLabel || workspace.branch}>
                  {workspace.taskLabel || workspace.branch}
                </h2>
                {session ? (
                  <span className="conversation-provider">
                    {PROVIDER_DISPLAY_NAMES[session.provider]}
                  </span>
                ) : null}
              </div>
            ) : null}
            <div className="conversation-header-actions">
              {floating && onAttachToChat ? (
                <button
                  className="details-attach-chat"
                  type="button"
                  title="Attach the explained excerpt to the chat composer"
                  onClick={onAttachToChat}
                >
                  <MessageSquarePlus size={13} aria-hidden="true" />
                  <span>Add to chat</span>
                </button>
              ) : null}
              {floating ? null : (
                <SessionActionsMenu
                  defaultIde={defaultIde}
                  detectedIdes={detectedIdes}
                  onOpenInIde={onOpenInIde}
                  isLogOpen={isLogOpen}
                  isWorkspaceCardEnabled={workspaceCardEnabled}
                  onBrowseFiles={review.openPanelInFilesMode}
                  onNewSession={onNewSession ? () => onNewSession() : undefined}
                  onToggleLog={onToggleLog}
                  onToggleWorkspaceCard={handleToggleWorkspaceCard}
                  onOpenLaunchingChat={
                    session?.launchedBySessionId && onOpenSession
                      ? () => onOpenSession(session.launchedBySessionId as string)
                      : undefined
                  }
                  onStartArc={
                    session && !session.arcId && !session.imported && arcActions()
                      ? {
                          run: () => showPromoteArcDialog(session.id),
                          disabledReason: ["created", "running", "blocked"].includes(session.state)
                            ? "Wait for this turn to finish"
                            : null,
                        }
                      : undefined
                  }
                  session={session}
                  workspace={workspace}
                />
              )}
              {onClose ? (
                <button
                  className="small-icon session-pane-close"
                  type="button"
                  title={floating ? "Close popup" : "Close pane (⌘W)"}
                  aria-label={floating ? "Close popup" : "Close pane"}
                  onClick={onClose}
                >
                  <X size={16} />
                </button>
              ) : null}
            </div>
          </div>
          {historyLoadFailed ? (
            <div
              className="conversation-history-retry loading-line"
              role="status"
              aria-label="Chat history unavailable"
            >
              <span>Chat history could not load.</span>
              <button type="button" className="empty-state-retry" onClick={onRetryHistoryLoad}>
                Retry
              </button>
            </div>
          ) : null}
          {/* Wrapper for the scroll edges: `.scroll-fade` sits on this box,
          outside the scroller, so the sticky scroll-to-latest button
          inside the list never fades with the content passing under it. */}
          {/* The backlog lands in pages, each one growing the transcript and
          re-pinning it to the bottom, so a chat opened cold would show its
          first prompt at the top and then jump. Keep the list laid out but
          invisible until the last page is in; the scroll controller pins the
          bottom in the meantime and the reveal changes nothing it measured. */}
          <div
            className="conversation-scroll scroll-fade"
            data-testid="conversation-scroll"
            ref={conversationScrollRef}
            data-restoring={restoringTranscript ? "true" : undefined}
            data-loading={eventsBackfilled || historyLoadFailed ? undefined : "true"}
          >
            {eventsBackfilled || historyLoadFailed ? null : (
              <div
                className="conversation-loading loading-line"
                role="status"
                aria-label="Loading chat"
              >
                <WorkingNest active size={16} />
              </div>
            )}
            {prMilestone ? (
              <TurnExhale key={prMilestone} weight={1} onDone={finishPrMilestone} />
            ) : null}
            {workspaceCardMounted && workspace ? (
              <WorkspaceCard
                changeSummary={changeSummary}
                changesState={review.filesState}
                isTerminalOpen={isTerminalOpen ?? false}
                onBrowseFiles={review.openPanelInFilesMode}
                onHide={() => onHideWorkspaceCard?.()}
                onOpenChanges={() => {
                  review.projectFolderChanges?.clearSelection();
                  if (review.projectFolderChanges?.selection) review.openChangesPanel();
                  else review.toggleChangesPanel();
                }}
                workingFolderName={
                  repoNameFromPath(review.projectFolderChanges?.workingFolder?.rootPath) ??
                  review.projectFolderChanges?.workingFolder?.name
                }
                projectFolderChanges={review.projectFolderChanges?.groups}
                onOpenFolderChanges={(folderId, filePath) => {
                  review.projectFolderChanges?.selectFile(folderId, filePath);
                  review.openChangesPanel();
                }}
                onOpenAgents={handleOpenAgents}
                onToggleTerminal={() => onToggleTerminal?.()}
                session={session}
                setStatus={setStatus}
                subagents={subagentCluster}
                workspace={workspace}
              />
            ) : null}
            <div
              className="conversation-list"
              ref={conversationListRef}
              aria-label="Conversation messages"
              tabIndex={0}
            >
              <div className="conversation-content" ref={conversationContentRef}>
                {fullWindowStart > 0 ? (
                  <ShowEarlier noun="messages" count={fullWindowStart} onClick={showEarlierItems} />
                ) : null}
                {transcriptRenderItems.length > 0 ? (
                  windowedItems.map((item, windowIndex) => {
                    const index = windowStart + windowIndex;
                    if (item.kind === "user-message") {
                      return (
                        <SessionConversationUserMessage
                          key={item.event.id}
                          event={item.event}
                          isTurnAnchor={item.event.id === lastTurnPromptId}
                          onOpenSession={onOpenSession}
                        />
                      );
                    }
                    if (item.kind === "compaction") {
                      return <CompactionNotice key={item.id} notice={item.notice} />;
                    }
                    if (item.kind === "project-move") {
                      return <ProjectMoveNotice key={item.id} notice={item.notice} />;
                    }
                    if (item.kind === "provider-switch") {
                      return <ProviderSwitchNotice key={item.id} notice={item.notice} />;
                    }
                    if (item.kind === "session-note") {
                      return (
                        <SessionNote
                          key={item.id}
                          message={item.message}
                          sourceActivity={item.sourceActivity}
                        />
                      );
                    }
                    return (
                      <SessionConversationTurn
                        key={item.id}
                        item={item}
                        priorItem={index > 0 ? (transcriptRenderItems[index - 1] ?? null) : null}
                        isLatestTurn={index === latestTurnIndex}
                        openRunAt={openRunAt}
                        session={session}
                        workspace={workspace}
                        agentCodenames={agentCodenames}
                        onOpenFile={onOpenFile}
                        onOpenAgent={onOpenAgent}
                        onForkSession={onForkSession}
                        revertCheckpointIds={checkpointIds}
                        revertCheckpointUnavailable={checkpointUnavailable}
                        onReverted={handleReverted}
                        defaultToolCallsDisplay={defaultToolCallsDisplay}
                        defaultToolCallGroupsExpanded={defaultToolCallGroupsExpanded}
                        thinkingDisplay={thinkingDisplay}
                        defaultTurnChangesExpanded={defaultTurnChangesExpanded}
                        follow={conversationFollow}
                        restoringTranscript={restoringTranscript}
                        todo={item.todo ?? null}
                        onOpenDiff={review.openFile}
                        onOpenReview={review.openChangesPanel}
                      />
                    );
                  })
                ) : terminalTranscript ? (
                  <article
                    className="chat-bubble assistant terminal-transcript"
                    data-testid="terminal-transcript"
                  >
                    <pre>{terminalTranscript}</pre>
                  </article>
                ) : isThinking ? null : (
                  <p className="conversation-empty">Agent replies will appear here.</p>
                )}
                {terminalTranscript && conversationItems.length > 0 ? (
                  <article
                    className="chat-bubble assistant terminal-transcript"
                    data-testid="terminal-transcript"
                  >
                    <pre>{terminalTranscript}</pre>
                  </article>
                ) : null}
                {/* The Thinking line's slot stays in the layout whether the line is
                in it or not. It sits after the transcript, and it leaves at the
                moment the first answer token lands. Unmounting the row there
                would shorten the transcript under a reader pinned to the bottom
                and pull the view up by its height. */}
                <div className="conversation-tail" data-testid="conversation-tail">
                  {isThinkingVisible || leavingThinking !== null ? (
                    <ThinkingLabel
                      quiet={
                        defaultToolCallsDisplay === "collapsed" && !defaultToolCallGroupsExpanded
                      }
                      phaseKey={workspace?.id ?? session?.id}
                      startedAtMs={isThinkingVisible ? thinkingAnchorMs : leavingThinking?.anchorMs}
                      leaving={!isThinkingVisible}
                    />
                  ) : null}
                </div>
              </div>
            </div>
            <ScrollToLatestButton
              follow={conversationFollow}
              onClick={scrollConversationToBottom}
            />
          </div>
          <SelectionToolbar
            containerRef={conversationScrollRef}
            onAddToChat={addAnnotation}
            {...(askSideChat ? { onAskSideChat: askSideChat } : {})}
            {...(askDetails ? { onMoreDetails: askDetails } : {})}
          />
          <div className="session-meta-cards" data-testid="session-meta-cards">
            {session ? <ForkBar sessionId={session.id} onOpenSession={onOpenSession} /> : null}
            <ChangedFilesCard
              workspaceId={workspace?.id}
              checkCommands={workspace?.checkCommands ?? project?.settings.checkCommands ?? []}
              checks={checks ?? []}
              onRunCheck={onRunCheck}
            />
            {composerMultitaskNotices.length > 0 ? (
              <MultitaskGroup
                notices={composerMultitaskNotices}
                live={multitaskLive}
                onOpen={onOpenMultitask ?? onOpenSession}
                onStop={stopMultitask}
                onDismiss={dismissMultitaskRow}
                onLoadSessionEvents={onLoadSessionEvents}
              />
            ) : null}
            <PrWatchPill prs={workspace?.prs ?? []} chatFontSize={chatFontSize} />
          </div>
          {approvalSurface}
          {questionDocked && liveQuestion ? (
            <div
              className="session-composer-stack"
              data-testid="question-composer-stack"
              data-question
            >
              {goalStatus}
              <QuestionDock
                key={liveQuestion.tool.id}
                questions={liveQuestion.tool.questions}
                onAnswer={answerLiveQuestion}
                onDismiss={dismissLiveQuestion}
                {...(blockingQuestionRequest ? { dismissLabel: "Dismiss question" } : {})}
              />
            </div>
          ) : (
            <SessionComposer
              isFocused={isFocused}
              canSend={canSend}
              chatFontSize={chatFontSize}
              changeSummary={changeSummary}
              contextIndicatorEnabled={contextIndicatorEnabled}
              fastModeEnabled={fastModeEnabled}
              floating={floating}
              inputRef={inputRef}
              isQueueing={isQueueing}
              defaultFollowUpDelivery={defaultFollowUpDelivery}
              sentPrompts={sentPrompts}
              onFastModeEnabledChange={onFastModeEnabledChange}
              onDraftPresentChange={setComposerDraftPresent}
              onCancelQueuedMessage={onCancelQueuedMessage}
              onSendQueuedMessageNow={onSendQueuedMessageNow}
              onMultitask={onMultitask}
              onExpandToFullChat={onExpandToFullChat}
              onSendSessionInput={sendSessionInput}
              onStartNewSession={onNewSession}
              onTerminateSession={onTerminateSession}
              onClearSession={onClearSession}
              pendingAnnotations={pendingAnnotations}
              onRemoveAnnotation={removeAnnotation}
              onClearAnnotations={clearAnnotations}
              openFilePaths={openFilePaths}
              pendingMessages={pendingMessages}
              reviewPanelOpen={review.isPanelOpen}
              selectedModel={selectedModel}
              session={session}
              setSelectedModel={setSelectedModelForSession}
              setStatus={setStatus}
              shouldRefocusInput={shouldRefocusInput}
              status={status}
              workspace={workspace}
              goalEnabled={goalEnabled}
              goalMaxTurns={goalMaxTurns}
              goalStatus={goalStatus}
            />
          )}
        </section>
      </ActivityBeatContext.Provider>
    </VisualizationSessionContext.Provider>
  );
}
