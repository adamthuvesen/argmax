import { ChevronRight } from "lucide-react";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import type {
  NativeAgentIdentity,
  SessionSummary,
  TimelineEvent,
  WorkspaceSummary,
} from "../../shared/types.js";
import { useWorkInspection } from "../hooks/useWorkInspection.js";
import { useRestoreWithoutMotion } from "../hooks/useRestoreWithoutMotion.js";
import { useConversationScroll } from "../hooks/useConversationScroll.js";
import { ScrollToLatestButton } from "./ScrollToLatestButton.js";
import {
  buildAgentActivity,
  persistentAgentRuns,
  type AgentActivity as AgentActivityModel,
  type AgentModel,
} from "../lib/agentActivity.js";
import { decodeTimelineEvent } from "../lib/canonicalTimeline.js";
import { importChunk } from "../lib/importChunk.js";
import { VisualizationSessionContext } from "../lib/visualizationSession.js";
import { foldConversationItems } from "../lib/foldConversation.js";
import {
  assistantGroupHasVisibleChat,
  coalesceAssistantGroups,
  lastThinkingGroupId,
  isProgressNarration,
  preToolNarrationGroupIds,
  type AssistantGroup,
} from "../lib/sessionTurnView.js";
import {
  buildToolCallGroup,
  isAgentToolName,
  type ToolCall,
  type TurnToolItem,
} from "../lib/toolCalls.js";
import { collectTurnFileChanges } from "../lib/turnFileChanges.js";
import {
  foldActivityRunsToSummaries,
  foldToolRunsToSummaries,
  type ActivityRun,
  type TurnBodyChild,
} from "../lib/turnChildren.js";
import { foldTurnToolItems, latestToolCreatedAt } from "../lib/turnToolItems.js";
import type { ThinkingDisplay, ToolCallsDisplay } from "../lib/uiPreferences.js";
import { thoughtDurationMs } from "../formatElapsed.js";
import { ChatBubble } from "./ChatBubble.js";
import type { FileChipOpenOptions } from "./FileChip.js";
import { LogBlock } from "./LogBlock.js";
import { StreamingMarkdown } from "./StreamingMarkdown.js";
import { useThinkingCue } from "../hooks/useThinkingCue.js";
import { ThinkingLabel } from "./ThinkingLabel.js";
import { ThoughtBlock } from "./ThoughtBlock.js";
import { ToolCallGroupBubble } from "./ToolCallGroupBubble.js";
import { ToolCallRow } from "./ToolCallRow.js";
import { TurnChangesCard } from "./TurnChangesCard.js";
import { TodoCard } from "./TodoCard.js";
import { TurnBlock } from "./TurnBlock.js";

const HtmlVisualization = lazy(() =>
  importChunk(
    async () => ({ default: (await import("./HtmlVisualization.js")).HtmlVisualization }),
    "html-visualization",
  ),
);

function AgentHeader({
  title,
  status,
  codename,
  subagentType,
  model,
  paused,
  hasRun,
}: {
  title: string;
  status: AgentActivityModel["status"];
  codename: string | undefined;
  subagentType: string | null;
  model: AgentModel | null;
  paused: boolean;
  hasRun: boolean;
}): JSX.Element {
  // Roles arrive as the identifiers agents are launched with (`implementer`,
  // `general-purpose`); the line reads as prose, so they get a capital.
  const role = subagentType ? subagentType.charAt(0).toUpperCase() + subagentType.slice(1) : null;
  const facts = [codename, role, model?.label, model?.effort].filter(
    (fact): fact is string => typeof fact === "string" && fact.length > 0,
  );
  const statusLabel = paused ? "Waiting" : AGENT_STATUS_LABEL[status];
  const [expanded, setExpanded] = useState(false);
  return (
    <header className="agent-activity-header">
      <div className="agent-activity-heading">
        <h2 className="agent-activity-title" title={title}>
          {facts.length ? (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              <span>{title}</span>
              <ChevronRight size={12} aria-hidden="true" />
            </button>
          ) : (
            title
          )}
        </h2>
        {expanded && (
          <p className="agent-activity-facts" aria-label="Agent details">
            {facts.join(" · ")}
          </p>
        )}
      </div>
      <span
        className={status === "error" || (paused && !hasRun) ? "agent-activity-status" : "sr-only"}
        data-status={status}
        role="status"
      >
        {statusLabel}
      </span>
    </header>
  );
}

const AGENT_STATUS_LABEL: Record<AgentActivityModel["status"], string | null> = {
  running: "Working",
  done: "Done",
  error: "Failed",
  missing: null,
};

function renderAssistantGroup({
  group,
  thinkingLive,
  thoughtExpanded,
  autoExpandWhileLive,
  thinkingDisplay,
  holdThoughtOpen,
  agentKey,
  workspace,
  onOpenFile,
  restoring,
}: {
  group: AssistantGroup;
  thinkingLive: boolean;
  thinkingDisplay: ThinkingDisplay | undefined;
  /** The pane chip's explicit disclosure override. */
  thoughtExpanded: boolean | undefined;
  autoExpandWhileLive: boolean;
  holdThoughtOpen: boolean;
  /** Namespaces this pane's group ids, which only count within one agent run. */
  agentKey: string | null;
  workspace: WorkspaceSummary | null;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
  restoring?: boolean;
}): JSX.Element | null {
  if (group.visualization)
    return (
      <Suspense fallback={<p role="status">Loading visualization</p>}>
        <HtmlVisualization
          sessionId={group.visualization.sessionId}
          artifactId={group.visualization.artifactId}
          title={group.visualization.title}
          mode={group.visualization.mode ?? undefined}
        />
      </Suspense>
    );
  if (group.thinking) {
    return (
      <ThoughtBlock
        key={group.id}
        display={thinkingDisplay}
        previewText={group.text}
        defaultExpanded={thoughtExpanded}
        autoExpandWhileLive={autoExpandWhileLive}
        live={thinkingLive}
        // The newest burst never folds in place: the pane follows its own
        // scroll to the bottom, so losing the reasoning's height the moment the
        // answer starts would yank the view up. A burst that a later one has
        // superseded is history and folds. An explicit fold from the pane chip
        // still wins over both.
        holdOpen={holdThoughtOpen}
        durationMs={thoughtDurationMs(group.createdAt, group.lastActivityAt)}
      >
        {/* Same as the chat surface: a live thought streams so the committed
            prefix stops being re-parsed on every reasoning delta. */}
        <StreamingMarkdown
          text={group.text}
          sourceEventId={group.sourceEventId}
          streaming={thinkingLive}
          paced={false}
          workspace={workspace}
          onOpenFile={onOpenFile}
        />
      </ThoughtBlock>
    );
  }
  if (group.error) {
    if (!assistantGroupHasVisibleChat(group)) return null;
    return <LogBlock key={group.id} text={group.text} tone="error" />;
  }
  if (!assistantGroupHasVisibleChat(group)) return null;
  return (
    <ChatBubble key={group.id} kind="assistant" rawMarkdown={group.text}>
      <StreamingMarkdown
        text={group.text}
        sourceEventId={group.sourceEventId}
        streaming={group.streaming}
        restoring={restoring}
        revealKey={agentKey ? `${agentKey}:${group.createdAt}:${group.id}` : null}
        workspace={workspace}
        onOpenFile={onOpenFile}
      />
    </ChatBubble>
  );
}

function AgentResult({
  finalOutput,
  workspace,
  onOpenFile,
}: {
  finalOutput: string;
  workspace: WorkspaceSummary | null;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
}): JSX.Element {
  return (
    // No eyebrow: the brighter panel, the stronger border, and being last in
    // the pane already say "this is the answer", and subagent output usually
    // opens with its own heading. `aria-label` carries the name instead.
    <section className="agent-activity-final" aria-label="Agent result">
      <StreamingMarkdown
        text={finalOutput}
        streaming={false}
        workspace={workspace}
        onOpenFile={onOpenFile}
      />
    </section>
  );
}

/**
 * The launch prompt, quoted back above the run it produced.
 *
 * It is reference material, not the agent's answer, so it reads as a
 * quotation — a left rule and muted `--text-sm` prose — rather than a panel:
 * a bordered, filled card is this app's vocabulary for *output*, and dressing
 * the input in it made a forty-line brief outweigh the work it asked for. It
 * shows by default, capped at `--agent-brief-lines`, and says how much it is
 * holding back. While clipped the quote itself lifts the cap, so the fading
 * text is the affordance; a click that ends a text selection is a read, not a
 * request to expand, and is left alone.
 */
function AgentBrief({
  prompt,
  expanded,
  onExpand,
  workspace,
  onOpenFile,
}: {
  prompt: string;
  expanded: boolean;
  onExpand: () => void;
  workspace: WorkspaceSummary | null;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
}): JSX.Element {
  const quoteRef = useRef<HTMLDivElement | null>(null);
  const [hiddenLines, setHiddenLines] = useState(0);
  // Measured, not counted from the source: what the reader cannot see is
  // rendered lines after wrapping, and a brief of three long paragraphs hides
  // far more than three lines.
  useLayoutEffect(() => {
    const node = quoteRef.current;
    if (!node) return;
    const measure = (): void => {
      if (expanded) {
        setHiddenLines(0);
        return;
      }
      const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
      const overflow = node.scrollHeight - node.clientHeight;
      setHiddenLines(
        overflow > 1 && lineHeight > 0 ? Math.max(1, Math.round(overflow / lineHeight)) : 0,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    // The quote is capped, so its own box stops changing once the content
    // overflows it — watch the prose inside as well, or a late web font or a
    // loaded image reflows the brief without ever re-measuring it.
    observer.observe(node);
    const content = node.firstElementChild;
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [expanded, prompt]);

  const clipped = !expanded && hiddenLines > 0;
  return (
    <div
      className="agent-activity-brief"
      data-expanded={expanded ? "true" : undefined}
      data-clipped={clipped ? "true" : undefined}
    >
      <div
        className="agent-activity-brief-quote"
        ref={quoteRef}
        onClick={
          clipped
            ? (event) => {
                // A click that lands at the end of a drag-select is the reader
                // copying a line out of the brief, not asking for the rest of it.
                if (!document.getSelection()?.isCollapsed) return;
                // Links and file chips inside the brief keep their own click.
                if ((event.target as HTMLElement).closest("a, button")) return;
                onExpand();
              }
            : undefined
        }
      >
        <StreamingMarkdown
          text={prompt}
          streaming={false}
          workspace={workspace}
          onOpenFile={onOpenFile}
        />
      </div>
      {clipped ? (
        <button type="button" className="agent-activity-brief-more" onClick={onExpand}>
          Show all ({hiddenLines} more {hiddenLines === 1 ? "line" : "lines"})
        </button>
      ) : null}
    </div>
  );
}

function AgentActivityRun({
  events,
  codename,
  defaultToolCallsDisplay,
  defaultToolCallGroupsExpanded,
  thinkingDisplay,
  isFocused,
  visible = true,
  onLoadAgentEvents,
  onLoadSessionEvents,
  onOpenAgent,
  onOpenDiff,
  onOpenFile,
  onOpenReview,
  parentSession,
  parentToolUseId,
  workspace,
  agentRunId = null,
  providerInvocationId = null,
  nativeIdentity = null,
  historyHydrated,
  ownsScroll = true,
}: {
  events: TimelineEvent[];
  codename?: string;
  /** The same chat-verbosity settings the transcript reads, so a subagent's
   *  run is as quiet or as detailed as the chat that launched it. */
  defaultToolCallsDisplay?: ToolCallsDisplay;
  defaultToolCallGroupsExpanded?: boolean;
  thinkingDisplay?: ThinkingDisplay;
  isFocused?: boolean;
  /** False while the dock shows another tab. A hidden pane stops polling and
   *  reloads the moment it is shown again. */
  visible?: boolean;
  onLoadAgentEvents?: (
    sessionId: string,
    parentToolUseId: string,
    identity?: NativeAgentIdentity,
  ) => Promise<void | { hasMore: boolean }>;
  onLoadSessionEvents?: (sessionId: string) => Promise<void>;
  onOpenAgent?: (tool: ToolCall) => void;
  /** Open one file's diff in the review panel's Changes view. */
  onOpenDiff?: (path: string) => void;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
  /** Open the review panel on the workspace's changes. */
  onOpenReview?: () => void;
  parentSession: SessionSummary | null;
  parentToolUseId: string;
  workspace: WorkspaceSummary | null;
  agentRunId?: string | null;
  providerInvocationId?: string | null;
  nativeIdentity?: NativeAgentIdentity | null;
  /** Shared readiness for a backfill that can populate every persistent run. */
  historyHydrated?: boolean;
  ownsScroll?: boolean;
}): JSX.Element {
  const parentSessionId = parentSession?.id ?? null;
  const visibleEvents = useMemo(
    () => (parentSessionId ? events.filter((event) => event.sessionId === parentSessionId) : []),
    [events, parentSessionId],
  );
  const activity = useMemo(
    () =>
      buildAgentActivity({
        parentToolUseId,
        agentRunId,
        providerInvocationId,
        nativeIdentity,
        events: visibleEvents,
        sessionRunning: parentSession?.state === "running" || parentSession?.state === "waiting",
        sessionInterrupted:
          parentSession?.state === "failed" || parentSession?.state === "cancelled",
        provider: parentSession?.provider,
      }),
    [
      agentRunId,
      nativeIdentity,
      parentSession?.provider,
      parentSession?.state,
      parentToolUseId,
      providerInvocationId,
      visibleEvents,
    ],
  );
  const finalOutput = activity.finalOutput;
  // Per-agent state needs no reset when the run changes: the dock mounts one
  // pane per tab, keyed by this id, so an instance only ever shows one agent.
  // Resetting it in an effect instead cost the first click after the pane
  // opened — the mount's passive effects can still be queued when it lands, and
  // they then flush over the click's update.
  const [briefShown, setBriefShown] = useState(false);
  const [briefExpanded, setBriefExpanded] = useState(false);
  const agentKey = parentSessionId
    ? `${parentSessionId}:${parentToolUseId}:${agentRunId ?? "legacy"}`
    : null;
  const [loadedAgentKey, setLoadedAgentKey] = useState<string | null>(null);
  const [failedAgentKey, setFailedAgentKey] = useState<string | null>(null);
  const [loadingAgentKey, setLoadingAgentKey] = useState<string | null>(null);
  const [limitedHistoryKey, setLimitedHistoryKey] = useState<string | null>(null);
  const agentEventsInFlightKeysRef = useRef(new Set<string>());
  const followItems = useMemo(
    () => [...activity.items, finalOutput, activity.status],
    [activity.items, finalOutput, activity.status],
  );
  const paused = parentSession?.state === "waiting" && activity.status === "running";
  const active =
    activity.status === "running" &&
    parentSession?.state !== "cancelled" &&
    parentSession?.state !== "failed";
  const streaming = active && !paused && parentSession?.state === "running";
  // A subagent run is one turn, so it plays the part the chat's *latest* turn
  // plays: the pane chip governs the whole run's tools and reasoning at once,
  // and the saved verbosity decides where it starts. Minimal never expands —
  // the run reads as one self-updating line, and a finished one keeps only its
  // result until the chip is opened.
  const minimalActivity = defaultToolCallsDisplay === "single-line";
  const compactThinkingDisplay = thinkingDisplay ?? "collapsed";
  const compactToolSummaries =
    defaultToolCallsDisplay === "collapsed" && defaultToolCallGroupsExpanded !== true;
  const compactActivity = compactToolSummaries && compactThinkingDisplay === "collapsed";
  const summarizeWork =
    compactActivity &&
    (finalOutput !== null ||
      activity.items.some((item) => {
        if (item.kind !== "message") return false;
        const decoded = decodeTimelineEvent(item.event);
        return (
          decoded.kind === "message" &&
          decoded.content === "answer" &&
          item.event.message.trim().length > 0
        );
      }));
  const activityExpandedDefault =
    !minimalActivity && (defaultToolCallGroupsExpanded ?? defaultToolCallsDisplay === "expanded");
  const [activityExpandOverride, setActivityExpandOverride] = useState<boolean | null>(null);
  const { scrollRef, contentRef, follow, scrollToBottom } = useConversationScroll({
    sessionId: agentKey,
    items: followItems,
    enabled: ownsScroll,
  });
  const [inspected, inspect] = useWorkInspection(compactActivity && active, follow);
  const activityExpanded =
    activityExpandOverride ?? ((summarizeWork && inspected) || activityExpandedDefault);
  // Detailed opens individual rows as well as groups. A nested
  // launch row follows that rather than the group level, because what its
  // chevron reveals is the raw launch receipt, not the grandchild's work.
  const toolRowsExpanded =
    !minimalActivity &&
    !summarizeWork &&
    (activityExpandOverride ?? defaultToolCallsDisplay === "expanded");
  // `loadedAgentKey` is set in the load's `finally`, so this clears whether the
  // read succeeded or failed — a pane that never settled would keep motion
  // suppressed for good.
  const initialAgentEventsLoadPending = Boolean(
    agentKey && onLoadAgentEvents && loadedAgentKey !== agentKey,
  );
  // Restored turns must not replay their entrance animation on every reopen,
  // and the run's trace only arrives once `loadAgentEvents` has answered — so
  // the window runs from there, not from mount. Timed from mount it expired
  // first, and the whole run then animated and typed itself out as if it had
  // just happened.
  const restoringTranscript = useRestoreWithoutMotion(
    historyHydrated ?? !initialAgentEventsLoadPending,
  );
  const runBody = useMemo((): {
    hasNarration: boolean;
    activityChildren: TurnBodyChild[];
    toolItems: TurnToolItem[];
    assistantTimestamps: number[];
    silentSinceMs: number | null;
    thinkingLive: boolean;
  } => {
    const assistantEvents = activity.items.flatMap((item) =>
      item.kind === "message" ? [item.event] : [],
    );
    const tools = activity.items.flatMap((item) => (item.kind === "tool" ? [item.tool] : []));
    // Attach child calls before interleaving individual tools with prose.
    const folded = foldTurnToolItems(
      foldConversationItems([], tools).flatMap((item): TurnToolItem[] =>
        item.kind === "message" ? [] : [item],
      ),
    );
    const assistantGroups = coalesceAssistantGroups(assistantEvents, {
      splitAt: tools.map((tool) => tool.createdAt).sort(),
      streaming,
    });
    const hasAnswerText = assistantGroups.some(
      (group) => !group.thinking && assistantGroupHasVisibleChat(group),
    );

    const latestGroup = assistantGroups.at(-1);
    const latestToolAt = tools.reduce(
      (latest, tool) => Math.max(latest, Date.parse(tool.completedAt ?? tool.createdAt)),
      0,
    );
    const thinkingLive =
      streaming &&
      !hasAnswerText &&
      latestGroup?.thinking === true &&
      Date.parse(latestGroup.lastActivityAt) > latestToolAt;
    const latestAssistantEvent = assistantEvents.reduce<TimelineEvent | undefined>(
      (latest, event) => (!latest || event.createdAt >= latest.createdAt ? event : latest),
      undefined,
    );
    const latestMessage = latestAssistantEvent ? decodeTimelineEvent(latestAssistantEvent) : null;
    // Groups keep `streaming` for the text reveal after message.completed.
    // Only incoming answer deltas own the live progress cue.
    const answerStreaming =
      latestMessage?.kind === "message" &&
      latestMessage.content === "answer" &&
      latestMessage.phase === "delta" &&
      Date.parse(latestMessage.raw.createdAt) >= latestToolAt;
    // Reasoning deltas after narration belong to one continuous gap.
    const silentSinceMs =
      streaming &&
      !answerStreaming &&
      !tools.some((tool) => tool.status === "running" && !tool.backgroundLaunch) &&
      !(thinkingLive && assistantGroups.some((group) => group.thinking))
        ? Math.max(
            latestToolAt,
            latestGroup
              ? Date.parse(
                  latestGroup.thinking ? latestGroup.createdAt : latestGroup.lastActivityAt,
                )
              : 0,
          )
        : null;
    // Only the run's newest reasoning burst is live: tool boundaries flush a
    // fresh thinking group, so a run that never narrates holds one per call and
    // a turn-wide flag opened every one of them at once. See
    // `lastThinkingGroupId`.
    const liveThoughtGroupId = lastThinkingGroupId(assistantGroups);
    // When the final result has its own panel, only short progress remarks
    // can fold in Compact. Keep longer writing in its original order.
    const hiddenNarrationIds = preToolNarrationGroupIds(
      summarizeWork && !active && finalOutput !== null
        ? assistantGroups.filter((group) => isProgressNarration(group.text))
        : assistantGroups,
      (minimalActivity || summarizeWork) && !active ? latestToolCreatedAt(folded) : null,
      { separateAnswer: finalOutput !== null },
    );
    const assistantChildren = assistantGroups.flatMap<
      TurnBodyChild & { createdAt: string; sortAt: string }
    >((group) => {
      const groupLive = thinkingLive && group.id === liveThoughtGroupId;
      // Minimal folds settled Thought blocks away entirely — only the live
      // "Thinking" indicator survives.
      if (minimalActivity && group.thinking && !groupLive) return [];
      if (!activityExpanded && hiddenNarrationIds.has(group.id)) {
        return [
          {
            kind: "assistant" as const,
            id: `assistant-${group.id}`,
            createdAt: group.createdAt,
            sortAt: group.lastActivityAt,
            node: null,
          },
        ];
      }
      const node = renderAssistantGroup({
        group,
        thinkingLive: groupLive,
        thoughtExpanded: !summarizeWork && (activityExpandOverride ?? false),
        autoExpandWhileLive: !compactActivity && !minimalActivity,
        thinkingDisplay,
        // Keyed on the group, not on `groupLive`: the hold has to outlast live
        // so the newest block is still open when the answer lands under it.
        holdThoughtOpen: activityExpandOverride !== false && group.id === liveThoughtGroupId,
        agentKey,
        workspace,
        onOpenFile,
        restoring: restoringTranscript,
      });
      if (node === null) return [];
      return [
        {
          kind: "assistant" as const,
          id: `assistant-${group.id}`,
          createdAt: group.createdAt,
          sortAt: group.lastActivityAt,
          node,
          ...(compactActivity && group.thinking
            ? {
                activityMember: {
                  kind: "thought" as const,
                  id: group.id,
                  node,
                  live: groupLive,
                },
              }
            : {}),
        },
      ];
    });
    const toolChildren: (TurnBodyChild & {
      createdAt: string;
      sortAt: string;
      runTools?: ToolCall[];
    })[] = folded.map((item) => {
      return {
        kind: "tool" as const,
        id: `tool-${item.tool.id}`,
        createdAt: item.tool.createdAt,
        sortAt: item.tool.createdAt,
        keepVisible: isAgentToolName(item.tool.name),
        // A nested launch stays its own row at every verbosity, Compact
        // included: it is the pane's only handle on the grandchild's work.
        runTools: isAgentToolName(item.tool.name)
          ? undefined
          : [item.tool, ...(item.children ?? [])],
        node: (
          <ToolCallRow
            key={item.tool.id}
            tool={item.tool}
            childTools={item.children}
            defaultExpanded={toolRowsExpanded}
            workspaceCwd={workspace?.path ?? null}
            onOpenFile={onOpenFile}
            onOpenAgent={onOpenAgent}
          />
        ),
      };
    });
    const sorted = [...assistantChildren, ...toolChildren].sort((a, b) => {
      const cmp = a.sortAt.localeCompare(b.sortAt);
      if (cmp !== 0) return cmp;
      return (a.kind === "assistant" ? -1 : 0) - (b.kind === "assistant" ? -1 : 0);
    });
    const renderActivityGroup = ({ tools: runTools, members }: ActivityRun): JSX.Element => (
      <ToolCallGroupBubble
        group={buildToolCallGroup(runTools)}
        activityMembers={members}
        disclosureId={`agent-${agentKey ?? parentToolUseId}`}
        compact={compactToolSummaries}
        turnActive={streaming}
        minimal={minimalActivity}
        defaultExpanded={!minimalActivity && !summarizeWork && activityExpanded}
        defaultToolsExpanded={toolRowsExpanded}
        workspaceCwd={workspace?.path ?? null}
        onOpenFile={onOpenFile}
        onOpenAgent={onOpenAgent}
      />
    );
    const bodySource = (
      compactActivity
        ? foldActivityRunsToSummaries(sorted, renderActivityGroup)
        : foldToolRunsToSummaries(sorted, (runTools) =>
            renderActivityGroup({ tools: runTools, members: [] }),
          )
    ).filter((child) => child.node !== null);
    return {
      hasNarration: hiddenNarrationIds.size > 0,
      activityChildren: bodySource.map(({ kind, id, node, keepVisible }) => ({
        kind,
        id,
        node,
        keepVisible,
      })),
      toolItems: folded,
      silentSinceMs,
      thinkingLive,
      assistantTimestamps: assistantEvents
        .map((event) => Date.parse(event.createdAt))
        .filter((ms) => Number.isFinite(ms)),
    };
  }, [
    activity.items,
    active,
    activityExpandOverride,
    activityExpanded,
    compactActivity,
    summarizeWork,
    compactToolSummaries,
    agentKey,
    thinkingDisplay,
    finalOutput,
    minimalActivity,
    onOpenAgent,
    onOpenFile,
    parentToolUseId,
    restoringTranscript,
    streaming,
    toolRowsExpanded,
    workspace,
  ]);
  const { activityChildren, toolItems, assistantTimestamps, silentSinceMs, hasNarration } = runBody;
  const loadAgentEventsGuarded = useCallback(async (): Promise<void> => {
    const loadKey = agentKey;
    if (
      !parentSessionId ||
      !onLoadAgentEvents ||
      !loadKey ||
      agentEventsInFlightKeysRef.current.has(loadKey)
    ) {
      return;
    }
    agentEventsInFlightKeysRef.current.add(loadKey);
    setLoadingAgentKey(loadKey);
    try {
      const identity =
        nativeIdentity ??
        (activity.parentTool?.providerParentConversationId &&
        activity.parentTool.providerChildSessionId
          ? {
              providerParentConversationId: activity.parentTool.providerParentConversationId,
              providerChildSessionId: activity.parentTool.providerChildSessionId,
            }
          : undefined);
      const result = await onLoadAgentEvents(parentSessionId, parentToolUseId, identity);
      setLimitedHistoryKey(
        result?.hasMore ? loadKey : (currentKey) => (currentKey === loadKey ? null : currentKey),
      );
      setFailedAgentKey((currentKey) => (currentKey === loadKey ? null : currentKey));
    } catch {
      setFailedAgentKey(loadKey);
    } finally {
      agentEventsInFlightKeysRef.current.delete(loadKey);
      setLoadedAgentKey(loadKey);
      setLoadingAgentKey((currentKey) => (currentKey === loadKey ? null : currentKey));
    }
  }, [
    activity.parentTool?.providerChildSessionId,
    activity.parentTool?.providerParentConversationId,
    agentKey,
    nativeIdentity,
    onLoadAgentEvents,
    parentSessionId,
    parentToolUseId,
  ]);

  // Both load effects below run for *this agent*, not for whatever identity
  // the callbacks happen to have. Depending on the callbacks made the pane
  // feed itself: a load merges into the session timeline, the new `events`
  // array rebuilds `activity`, the rebuilt callback re-fired the effect, and
  // the dock then read `session:agent-events` and `session:events-since` as
  // fast as the IPC could answer (~46 and ~230 calls a second, measured) for
  // as long as the parent session was running. The refs keep the newest
  // callback without putting it in the dependency list.
  const loadAgentEventsRef = useRef(loadAgentEventsGuarded);
  const loadSessionEventsRef = useRef(onLoadSessionEvents);
  useEffect(() => {
    loadAgentEventsRef.current = loadAgentEventsGuarded;
    loadSessionEventsRef.current = onLoadSessionEvents;
  });

  useEffect(() => {
    if (!parentSessionId) return;
    void loadSessionEventsRef.current?.(parentSessionId);
    void loadAgentEventsRef.current();
  }, [agentKey, parentSessionId]);

  // Set when this pane stopped polling a live run because another tab was
  // shown. Codex and Cursor child traces are imported by the agent-events read
  // itself, so a run that finished out of sight would otherwise stay on
  // whatever it last loaded.
  const missedPollRef = useRef(false);
  const canLoadAgentEvents = Boolean(onLoadAgentEvents);
  const shouldPoll = parentSession?.state === "running" || activity.status === "running";
  useEffect(() => {
    if (!parentSessionId || !canLoadAgentEvents) return;
    if (!visible) {
      if (shouldPoll) missedPollRef.current = true;
      return;
    }
    if (missedPollRef.current) {
      missedPollRef.current = false;
      void loadAgentEventsRef.current();
    }
    if (!shouldPoll) return;
    const interval = window.setInterval(() => {
      // A backgrounded window resumes polling on refocus (dashboard deltas
      // keep state fresh meanwhile); skip ticks for invisible windows.
      if (document.hidden) return;
      void loadAgentEventsRef.current();
    }, 1500);
    return () => window.clearInterval(interval);
  }, [agentKey, canLoadAgentEvents, parentSessionId, shouldPoll, visible]);

  // The launch is when the run started, so the chip's clock counts from there
  // rather than from the subagent's first visible event.
  const launchedAtMs = useMemo(() => {
    const ms = Date.parse(activity.parentTool?.createdAt ?? "");
    return Number.isFinite(ms) ? ms : null;
  }, [activity.parentTool?.createdAt]);
  // Minimal collapses the whole body away, so a run with tools but no visible
  // child is still a rendered run, not a pane still waiting for one.
  const hasRenderedActivity =
    activityChildren.length > 0 || toolItems.length > 0 || finalOutput !== null;
  // Key on the agent's own status, not the parent's: a follow-up turn sets the
  // parent running again while an agent the cancelled turn left behind is dead.
  const waitingForRunningAgentActivity = activity.status === "running" && activity.limited;
  const showLoadFailureNotice = failedAgentKey === agentKey;
  const showAgentActivityThinking =
    (loadingAgentKey === agentKey ||
      initialAgentEventsLoadPending ||
      waitingForRunningAgentActivity) &&
    !paused &&
    streaming &&
    !activity.plan &&
    !hasRenderedActivity &&
    !showLoadFailureNotice;
  const cue = useThinkingCue(
    agentKey ?? parentToolUseId,
    !showLoadFailureNotice &&
      finalOutput === null &&
      (showAgentActivityThinking || (hasRenderedActivity && silentSinceMs !== null)),
    Math.max(silentSinceMs ?? 0, launchedAtMs ?? 0) || undefined,
    streaming &&
      !showLoadFailureNotice &&
      finalOutput === null &&
      activity.items.some(
        (item) =>
          item.kind === "tool" && item.tool.status === "running" && !item.tool.backgroundLaunch,
      ),
  );
  const showLimitedNotice =
    activity.limited && !showAgentActivityThinking && !showLoadFailureNotice;
  const hasRun =
    activityChildren.length > 0 || toolItems.length > 0 || activity.plan !== null || hasNarration;
  // The brief's toggle joins the run's header row rather than drawing a
  // second hairline above it: one band, the control on the left and the
  // elapsed on the right. See `TurnBlock`'s `brief` prop.
  const brief = activity.prompt
    ? {
        control: (
          <button
            type="button"
            className="turn-block-chip"
            aria-label={briefShown ? "Collapse instructions" : "Expand instructions"}
            title={briefShown ? "Collapse instructions" : "Expand instructions"}
            aria-expanded={briefShown}
            onClick={() => setBriefShown((shown) => !shown)}
          >
            <span>Instructions</span>
            <ChevronRight
              size={11}
              className={`turn-block-chevron${briefShown ? " expanded" : ""}`}
              aria-hidden="true"
            />
          </button>
        ),
        quote: briefShown ? (
          <AgentBrief
            prompt={activity.prompt}
            expanded={briefExpanded}
            onExpand={() => setBriefExpanded(true)}
            workspace={workspace}
            {...(onOpenFile ? { onOpenFile } : {})}
          />
        ) : null,
      }
    : null;
  const runChanges = useMemo(() => collectTurnFileChanges(toolItems), [toolItems]);

  return (
    <VisualizationSessionContext.Provider value={parentSession?.id ?? null}>
      <section
        className="agent-activity"
        aria-label={
          codename
            ? `Agent activity: ${codename} — ${activity.title}`
            : `Agent activity: ${activity.title}`
        }
        data-focused={isFocused ? "true" : undefined}
      >
        <AgentHeader
          title={activity.title}
          status={activity.status}
          codename={codename}
          subagentType={activity.subagentType}
          model={activity.model}
          paused={paused}
          hasRun={hasRun}
        />
        <div className="agent-activity-viewport">
          <div
            className="agent-activity-scroll"
            data-restoring={restoringTranscript ? "true" : undefined}
            ref={scrollRef}
            aria-label="Agent messages"
            tabIndex={ownsScroll ? 0 : undefined}
          >
            <div className="agent-activity-content" ref={contentRef}>
              {brief && !hasRun ? (
                // Before the first child event there is no turn to hang the
                // brief's control on, so it keeps its own row until one arrives.
                <section
                  className="agent-activity-summary"
                  data-compact={compactActivity || undefined}
                  aria-label="Agent instructions"
                >
                  <div className="turn-block-header" data-brief="true">
                    {brief.control}
                  </div>
                  {brief.quote}
                </section>
              ) : null}

              {showLoadFailureNotice ? (
                <div className="agent-activity-empty" role="alert">
                  Agent activity could not be loaded. Showing launch/result metadata.
                </div>
              ) : showLimitedNotice ? (
                <div className="agent-activity-empty" role="status">
                  This provider reported the agent launch, but did not stream child activity.
                </div>
              ) : null}

              {limitedHistoryKey === agentKey ? (
                <div className="agent-activity-empty" role="status">
                  Earlier agent activity is not shown.
                </div>
              ) : null}

              {hasRun ? (
                // The same block the transcript wraps a turn in, so the run carries
                // the same "Worked for Xs" chip: one control over every tool group
                // and Thought block below it, and the brief's toggle beside it.
                <TurnBlock
                  thinkingLive={runBody.thinkingLive}
                  toolItems={toolItems}
                  assistantTimestamps={assistantTimestamps}
                  {...(launchedAtMs !== null ? { turnStartedAtMs: launchedAtMs } : {})}
                  isTurnActive={active}
                  isTurnPaused={paused}
                  plan={activity.plan ? <TodoCard list={activity.plan} running={active} /> : null}
                  toolsExpanded={activityExpanded}
                  onToggleTools={() => setActivityExpandOverride(!activityExpanded)}
                  hasCollapsibleActivity={
                    compactActivity && activityChildren.some((child) => child.kind === "tool")
                  }
                  hasHiddenWork={hasNarration}
                  compact={compactActivity}
                  onInspect={inspect}
                  hideWorkingWhenCollapsed={minimalActivity || summarizeWork}
                  body={activityChildren}
                  {...(brief ? { brief } : {})}
                />
              ) : !showLimitedNotice && !showAgentActivityThinking ? (
                <div className="agent-activity-empty" role="status">
                  Waiting for agent activity.
                </div>
              ) : null}

              {streaming && finalOutput === null && !showLoadFailureNotice ? (
                <div className="conversation-tail">
                  {cue !== "hidden" ? <ThinkingLabel leaving={cue === "leaving"} /> : null}
                </div>
              ) : null}

              {finalOutput !== null ? (
                <AgentResult
                  finalOutput={finalOutput}
                  workspace={workspace}
                  onOpenFile={onOpenFile}
                />
              ) : null}
              {!active && runChanges.length > 0 ? (
                <TurnChangesCard
                  changes={runChanges}
                  workspaceCwd={workspace?.path ?? null}
                  {...(onOpenDiff ? { onOpenDiff } : {})}
                  {...(onOpenFile ? { onOpenFile } : {})}
                  {...(onOpenReview ? { onOpenReview } : {})}
                />
              ) : null}
            </div>
          </div>
          {ownsScroll ? <ScrollToLatestButton follow={follow} onClick={scrollToBottom} /> : null}
        </div>
      </section>
    </VisualizationSessionContext.Provider>
  );
}

export function AgentActivity(props: Parameters<typeof AgentActivityRun>[0]): JSX.Element {
  const onLoadAgentEventsProp = props.onLoadAgentEvents;
  const [historyHydrated, setHistoryHydrated] = useState(!onLoadAgentEventsProp);
  const loadAgentEvents = useCallback<NonNullable<typeof onLoadAgentEventsProp>>(
    async (...args) => {
      try {
        return await onLoadAgentEventsProp?.(...args);
      } finally {
        setHistoryHydrated(true);
      }
    },
    [onLoadAgentEventsProp],
  );
  const onLoadAgentEvents = onLoadAgentEventsProp ? loadAgentEvents : undefined;
  const parentSessionId = props.parentSession?.id ?? null;
  const visibleEvents = parentSessionId
    ? props.events.filter((event) => event.sessionId === parentSessionId)
    : [];
  const runs = persistentAgentRuns(
    visibleEvents,
    props.parentToolUseId,
    props.nativeIdentity ?? null,
  );
  const { scrollRef, contentRef, follow, scrollToBottom } = useConversationScroll({
    sessionId: `${parentSessionId}:${props.parentToolUseId}`,
    items: visibleEvents,
    enabled: runs.length > 1,
  });
  if (runs.length <= 1) {
    return (
      <AgentActivityRun
        {...props}
        agentRunId={runs[0]?.agentRunId ?? null}
        providerInvocationId={runs[0]?.providerInvocationId ?? null}
        onLoadAgentEvents={onLoadAgentEvents}
        historyHydrated={historyHydrated}
      />
    );
  }
  return (
    <div className="agent-activity-history-viewport">
      <div
        className="agent-activity-history"
        ref={scrollRef}
        tabIndex={0}
        aria-label={`Agent runs: ${props.codename ?? props.parentToolUseId}`}
      >
        <div className="agent-activity-history-content" ref={contentRef}>
          {runs.map((run, index) => (
            <AgentActivityRun
              key={run.key}
              {...props}
              agentRunId={run.agentRunId}
              providerInvocationId={run.providerInvocationId}
              onLoadAgentEvents={index === runs.length - 1 ? onLoadAgentEvents : undefined}
              onLoadSessionEvents={
                index === runs.length - 1 ? props.onLoadSessionEvents : undefined
              }
              historyHydrated={historyHydrated}
              ownsScroll={false}
            />
          ))}
        </div>
      </div>
      <ScrollToLatestButton follow={follow} onClick={scrollToBottom} />
    </div>
  );
}
