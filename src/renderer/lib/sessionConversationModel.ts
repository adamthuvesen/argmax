import type { TimelineEvent } from "../../shared/types.js";
import { isPlainObject, stringValue } from "../../shared/typeGuards.js";
import { isInternalAgentLaunchMetadata } from "./agentLaunch.js";
import { decodeTimelineEvent } from "./canonicalTimeline.js";
import { mergeToolActivity } from "./toolActivity.js";
import {
  cleanToolInput,
  extractToolError,
  extractToolInput,
  extractToolInputPreview,
  extractToolOutput,
  getToolTypeBucket,
  isHiddenToolName,
  type ToolCall,
} from "./toolCalls.js";
import { supersededAnswerDeltaIds } from "./turnBoundaries.js";

function isPayloadTruncationMarker(event: TimelineEvent): boolean {
  const canonical = decodeTimelineEvent(event);
  return canonical.kind === "error" && canonical.isPayloadTruncation;
}

function isChildPlan(event: TimelineEvent): boolean {
  if (event.type !== "todo.updated") return false;
  const decoded = decodeTimelineEvent(event);
  return decoded.parentToolUseId !== null || decoded.agentRootToolUseId !== null;
}

function isConversationVisible(event: TimelineEvent): boolean {
  const canonical = decodeTimelineEvent(event);
  const isVisibleKind =
    event.type === "todo.updated" ||
    canonical.kind === "message" ||
    canonical.kind === "visualization" ||
    canonical.kind === "error" ||
    canonical.kind === "multitask" ||
    (canonical.kind === "lifecycle" &&
      (canonical.name === "compacting" ||
        canonical.name === "compacted" ||
        canonical.name === "moved" ||
        // A linked-repository read note is a durable record, not chat: the
        // agent's own `sources_read` row already shows the read, and a burst
        // of reads stacked one centred line per file under the turn.
        (canonical.name === "note" && canonical.operation !== "linked-repo") ||
        canonical.name === "provider-changed"));
  return (
    !canonical.isRaw &&
    !isPayloadTruncationMarker(event) &&
    !isChildPlan(event) &&
    !(canonical.kind === "message" && canonical.childProse) &&
    isVisibleKind &&
    event.message !== "turn.completed"
  );
}

function isToolBoundaryEvent(event: TimelineEvent): boolean {
  const canonical = decodeTimelineEvent(event);
  return canonical.kind === "tool" && canonical.phase === "started";
}

function isSupersededTraceEvent(event: TimelineEvent): boolean {
  return decodeTimelineEvent(event).traceSuperseded;
}

/** Persisted row order when both rows carry a cursor, wall-clock otherwise. */
function compareEventOrder(left: TimelineEvent, right: TimelineEvent): number {
  if (
    left.rowCursor !== undefined &&
    right.rowCursor !== undefined &&
    left.rowCursor !== right.rowCursor
  ) {
    return left.rowCursor - right.rowCursor;
  }
  return left.createdAt.localeCompare(right.createdAt);
}

function eventIsAfter(left: TimelineEvent, right: TimelineEvent): boolean {
  return compareEventOrder(left, right) > 0;
}

/**
 * Events after the latest `/clear`. The chat surface and the next prompt both
 * treat everything at or before that watermark as gone. The debug log still
 * reads the full timeline.
 */
export function eventsAfterLatestClear(events: readonly TimelineEvent[]): TimelineEvent[] {
  const clear = latestClearEvent(events);
  if (!clear) return [...events];
  return events.filter((event) => eventIsAfter(event, clear));
}

export function latestClearEvent(events: readonly TimelineEvent[]): TimelineEvent | null {
  let latest: TimelineEvent | null = null;
  for (const event of events) {
    const canonical = decodeTimelineEvent(event);
    if (canonical.kind !== "lifecycle" || canonical.name !== "cleared") continue;
    if (latest === null || compareEventOrder(event, latest) > 0) {
      latest = event;
    }
  }
  return latest;
}

export function outputsAfterClear<T extends { createdAt: string }>(
  outputs: readonly T[],
  clear: TimelineEvent | null,
): T[] {
  if (!clear) return [...outputs];
  return outputs.filter((output) => output.createdAt > clear.createdAt);
}

/** Snapshot events arrive newest-first; reverse before the stable sort so rows
 *  sharing a timestamp keep their persisted order. */
export function oldestFirst(events: readonly TimelineEvent[]): TimelineEvent[] {
  return [...events].reverse().sort(compareEventOrder);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    : [];
}

export function receiverThreadIds(tool: ToolCall): string[] {
  return [
    ...stringArray(tool.inputFull.receiver_thread_ids),
    ...stringArray(tool.inputFull.receiverThreadIds),
  ];
}

function hasReceiverOverlap(left: ToolCall, right: ToolCall): boolean {
  const leftIds = new Set(receiverThreadIds(left));
  if (leftIds.size === 0) return false;
  return receiverThreadIds(right).some((id) => leftIds.has(id));
}

function isCodexSpawnAgentTool(tool: ToolCall): boolean {
  return tool.name.toLowerCase() === "spawn_agent";
}

function hasReceiverThreads(tool: ToolCall): boolean {
  return receiverThreadIds(tool).length > 0;
}

function normalizedAgentLaunchText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function agentLaunchPrompt(tool: ToolCall): string | null {
  return (
    stringValue(tool.inputFull.prompt) ??
    stringValue(tool.inputFull.instructions) ??
    stringValue(tool.inputFull.description) ??
    stringValue(tool.inputFull.subagent_type) ??
    stringValue(tool.inputFull.subagentType) ??
    stringValue(tool.inputPreview)
  );
}

function agentLaunchSignature(tool: ToolCall): string | null {
  if (getToolTypeBucket(tool.name) !== "agent") return null;
  const prompt = agentLaunchPrompt(tool);
  if (prompt === null) return null;
  return `${tool.name.toLowerCase()}:${normalizedAgentLaunchText(prompt)}`;
}

function isNoOpCodexAgentLaunch(tool: ToolCall): boolean {
  if (!isCodexSpawnAgentTool(tool)) return false;
  const prompt = agentLaunchPrompt(tool);
  if (prompt === null) return false;
  const normalized = normalizedAgentLaunchText(prompt);
  return (
    /\b(ignore|disregard)\b/.test(normalized) &&
    /\bduplicate\b/.test(normalized) &&
    /\bno action (needed|required)\b/.test(normalized)
  );
}

function hasAgentLaunchLinkage(tool: ToolCall): boolean {
  if (hasReceiverThreads(tool)) return true;
  return (
    stringValue(tool.inputFull.agentId) !== null ||
    stringValue(tool.inputFull.agent_id) !== null ||
    stringValue(tool.inputFull.providerChildSessionId) !== null
  );
}

function hasRealToolCompletion(tool: ToolCall): boolean {
  return tool.completedAt !== null && tool.completedAt !== tool.createdAt;
}

function hasAgentLaunchEvidence(tool: ToolCall): boolean {
  return hasAgentLaunchLinkage(tool) || tool.output !== null || hasRealToolCompletion(tool);
}

// Providers can emit a launch-looking agent row before the real child link
// exists, then retry with the same prompt once the child is actually created.
// Hide only a terminal earlier row that produced no linkage, output, or real
// completion. A still-running row may be a legitimate parallel same-prompt
// agent, and hiding it would also force-close its open activity pane.
// Unpaired starts with no command.completed are protocol phantoms, not Failed
// agents. A launch that completed with a provider error has evidence and stays.
// Two completed same-prompt agents are legitimate separate work and must stay.
function isSupersededAgentLaunchAttempt(tool: ToolCall, allTools: readonly ToolCall[]): boolean {
  if (
    getToolTypeBucket(tool.name) !== "agent" ||
    tool.status === "running" ||
    hasAgentLaunchEvidence(tool)
  ) {
    return false;
  }
  const signature = agentLaunchSignature(tool);
  if (signature === null) return false;
  return allTools.some(
    (candidate) =>
      candidate !== tool &&
      candidate.createdAt > tool.createdAt &&
      agentLaunchSignature(candidate) === signature &&
      hasAgentLaunchEvidence(candidate),
  );
}

// Codex's multi-agent transport: the parent blocking on, messaging, or closing
// a child thread. None of it names work the user asked for, and its only input
// is internal thread ids, so it never renders as its own row. Require the
// thread plumbing so an unrelated MCP tool that happens to be called `wait`
// still shows.
function isCodexAgentControlTool(tool: ToolCall): boolean {
  const lower = tool.name.toLowerCase();
  if (
    lower !== "wait" &&
    lower !== "close_agent" &&
    lower !== "send_message_to_thread" &&
    lower !== "resume_agent" &&
    lower !== "send_input"
  ) {
    return false;
  }
  return (
    stringValue(tool.inputFull.sender_thread_id) !== null ||
    stringValue(tool.inputFull.senderThreadId) !== null ||
    tool.inputFull.receiver_thread_ids !== undefined ||
    tool.inputFull.receiverThreadIds !== undefined
  );
}

function hasMatchingCodexSender(spawn: ToolCall, control: ToolCall): boolean {
  const spawnSender =
    stringValue(spawn.inputFull.sender_thread_id) ?? stringValue(spawn.inputFull.senderThreadId);
  const controlSender =
    stringValue(control.inputFull.sender_thread_id) ??
    stringValue(control.inputFull.senderThreadId);
  return spawnSender !== null && spawnSender === controlSender;
}

function codexSpawnCandidates(spawns: readonly ToolCall[], control: ToolCall): ToolCall[] {
  return spawns.filter((spawn) => control.createdAt >= spawn.createdAt);
}

function matchingCodexSpawns(spawns: readonly ToolCall[], control: ToolCall): ToolCall[] {
  const candidates = codexSpawnCandidates(spawns, control);
  if (receiverThreadIds(control).length > 0) {
    const receiverMatches = candidates.filter((spawn) => hasReceiverOverlap(spawn, control));
    if (receiverMatches.length > 0) return receiverMatches;
  } else if (control.name.toLowerCase() === "wait" && control.status !== "running") {
    // A completed wait with no returned receiver ids is a timeout. Its start
    // may have targeted several children, but it did not complete any of them.
    return [];
  }
  const senderMatches = candidates.filter((spawn) => hasMatchingCodexSender(spawn, control));
  return senderMatches.length === 1 ? senderMatches : [];
}

function mergeCodexWaitIntoSpawn(spawn: ToolCall, wait: ToolCall): ToolCall {
  if (spawn.agentRunId && spawn.providerChildSessionId) return spawn;
  const waitIsAuthoritative =
    wait.status === "running" || wait.status === "error" || wait.completedAt !== null;
  if (!waitIsAuthoritative) return spawn;
  const status = wait.status;
  return {
    ...spawn,
    inputFull: {
      ...spawn.inputFull,
      ...Object.fromEntries(
        Object.entries(wait.inputFull).filter(([key, value]) => {
          if (key === "prompt") return false;
          // A spawn's `item.started` carries `receiver_thread_ids: []`; the
          // real ids may only exist on the wait row, so an empty array must
          // not block the backfill.
          const spawnValue = spawn.inputFull[key];
          if (spawnValue !== undefined && !(Array.isArray(spawnValue) && spawnValue.length === 0)) {
            return false;
          }
          return value !== null && value !== undefined;
        }),
      ),
    },
    output: wait.output ?? spawn.output,
    status,
    completedAt: status === "running" ? null : (wait.completedAt ?? spawn.completedAt),
    error: wait.error ?? spawn.error,
  };
}

// Control rows always disappear. Whether one can be matched to a spawn decides
// only whether its outcome settles that spawn, never whether the transport is
// worth showing: a launch Codex omitted from stdout used to leave the bare
// `wait` behind as the turn's only visible activity.
function foldCodexAgentControlTools(tools: readonly ToolCall[]): ToolCall[] {
  const controls = tools.filter(isCodexAgentControlTool);
  if (controls.length === 0) return [...tools];

  const spawns = tools.filter(isCodexSpawnAgentTool);
  const replacements = new Map<string, ToolCall>();
  for (const control of controls) {
    if (control.name.toLowerCase() !== "wait") continue;
    for (const spawn of matchingCodexSpawns(spawns, control)) {
      const current = replacements.get(spawn.id) ?? spawn;
      replacements.set(spawn.id, mergeCodexWaitIntoSpawn(current, control));
    }
  }
  return tools
    .filter((tool) => !isCodexAgentControlTool(tool))
    .map((tool) => replacements.get(tool.id) ?? tool);
}

// Cursor answers a backgrounded `task` with a dispatch receipt — a completion
// carrying `result: { durationMs, isBackground: true }` and no agent output —
// about a hundred milliseconds after the launch, and never completes that call
// again. The flag rides the result rather than the arguments, so unlike every
// other provider's background launch there is nothing on the request side to
// tell a dispatched agent apart from one that ran all the way to its answer.
function isBackgroundDispatchReceipt(completion: TimelineEvent): boolean {
  if (!isPlainObject(completion.payload)) return false;
  const result = completion.payload.result;
  return isPlainObject(result) && result.isBackground === true;
}

function isStillRunningAgentLaunch(
  name: string,
  input: Record<string, unknown>,
  output: string | null,
  completion: TimelineEvent | null,
): boolean {
  if (getToolTypeBucket(name) !== "agent") return false;
  if (!completion) return false;
  const canonical = decodeTimelineEvent(completion);
  if (canonical.kind !== "tool" || canonical.outcome === "failed") return false;
  // A trace-synthesized completion represents the child lifecycle itself,
  // unlike Codex's normal spawn completion, which only says the child started.
  if (canonical.traceSyntheticLaunch) return false;
  if (name.toLowerCase() === "spawn_agent" || name.toLowerCase() === "spawn_subagent") return true;
  if (canonical.running) return true;
  if (output && isInternalAgentLaunchMetadata(output)) return true;
  if (isBackgroundDispatchReceipt(completion)) return true;
  const runInBackground = input.run_in_background ?? input.runInBackground;
  if (runInBackground === true || runInBackground === "true") return true;
  return false;
}

/**
 * Normalize provider timeline events into oldest-first conversation events.
 * Dashboard events arrive newest-first; duplicate streaming deltas are dropped
 * once the completed answer for the same turn has arrived. A tool start between
 * a delta and that completion keeps the delta: providers like Cursor emit real
 * pre-tool narration before the final answer.
 */
export function buildConversationEvents(events: readonly TimelineEvent[]): TimelineEvent[] {
  const ascending = events
    .filter(
      (event) =>
        !isSupersededTraceEvent(event) &&
        (isConversationVisible(event) || isToolBoundaryEvent(event)),
    )
    .reverse();
  // The same rule the dashboard merge applies when pruning (see turnBoundaries.ts).
  const superseded = supersededAnswerDeltaIds(ascending);
  return ascending.filter((event) => !superseded.has(event.id) && !isToolBoundaryEvent(event));
}

export function hasRenderableSessionContent(
  conversationEvents: readonly TimelineEvent[],
  events: readonly TimelineEvent[],
): boolean {
  return (
    conversationEvents.some((event) => {
      const canonical = decodeTimelineEvent(event);
      return canonical.kind !== "message" || canonical.role !== "user";
    }) ||
    events.some((event) => {
      const canonical = decodeTimelineEvent(event);
      return (
        (canonical.kind === "tool" && canonical.phase === "started") ||
        (canonical.kind === "lifecycle" && canonical.name === "streaming")
      );
    })
  );
}

/** Lifecycle markers that close a provider run the `streaming` beacon opened. */
const RUN_CLOSING_LIFECYCLE = new Set(["completed", "cancelled", "recovered-from-crash"]);

/**
 * When the transcript's newest run marker is the `session.streaming` beacon —
 * the provider started writing and nothing has closed the run since — its
 * timestamp. Null once a completion, a cancellation or a real error lands.
 *
 * The session row says the same thing, but it travels a slower road: a
 * `dashboard:delta` carries no session rows (lib.rs strips them), so state
 * costs the renderer a `dashboard:list` round trip while transcript events
 * arrive on their own revision feed. On the phone that gap is seconds, and a
 * row still reading "complete" from before the turn began made the running
 * turn render as finished — chip settled, footer up, every file it had
 * written so far posted as a Changed-files card. The transcript is the
 * fresher source for "is this turn still going", on every client.
 *
 * Payload-truncation errors are not the turn failing, so they do not close it.
 */
export function openRunMarkerAt(events: readonly TimelineEvent[]): string | null {
  let newest: { createdAt: string; open: boolean } | null = null;
  for (const event of events) {
    const canonical = decodeTimelineEvent(event);
    const open = canonical.kind === "lifecycle" && canonical.name === "streaming";
    const closing =
      (canonical.kind === "lifecycle" && RUN_CLOSING_LIFECYCLE.has(canonical.name)) ||
      (canonical.kind === "error" && !canonical.isPayloadTruncation);
    if (!open && !closing) continue;
    if (newest && event.createdAt < newest.createdAt) continue;
    // A closing marker wins a tie: a run that ended on the same millisecond it
    // last wrote is over.
    if (newest && event.createdAt === newest.createdAt && !newest.open) continue;
    newest = { createdAt: event.createdAt, open };
  }
  return newest?.open ? newest.createdAt : null;
}

type StartedTool = {
  event: TimelineEvent;
  toolUseId: string;
  invocationId: string | null;
  completion: TimelineEvent | null;
};

/**
 * The latest still-unpaired start a completion can belong to. Invocation
 * identity is all-or-nothing: stamped rows pair only within their invocation,
 * while historical rows pair only with other unstamped rows.
 */
function findJoinIndex(pending: readonly StartedTool[], invocationId: string | null): number {
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const candidate = pending[index];
    if (!candidate) continue;
    if (candidate.invocationId === invocationId) {
      return index;
    }
  }
  return -1;
}

/**
 * Join `command.started` to `command.completed` in one oldest-first sweep.
 * Each completion consumes its start, so two invocations that reuse a
 * provider-native id stay two tools instead of collapsing into whichever row
 * happened to be written last.
 */
function correlateToolEvents(events: readonly TimelineEvent[]): StartedTool[] {
  const started: StartedTool[] = [];
  const pendingByToolUseId = new Map<string, StartedTool[]>();
  for (const event of oldestFirst(events)) {
    const canonical = decodeTimelineEvent(event);
    if (canonical.traceSuperseded || canonical.kind !== "tool") continue;
    if (canonical.phase === "started") {
      const toolUseId = canonical.toolUseId ?? event.id;
      const start: StartedTool = {
        event,
        toolUseId,
        invocationId: canonical.invocationId,
        completion: null,
      };
      started.push(start);
      const pending = pendingByToolUseId.get(toolUseId);
      if (pending) pending.push(start);
      else pendingByToolUseId.set(toolUseId, [start]);
      continue;
    }
    if (canonical.phase !== "completed") continue;
    const toolUseId = canonical.toolUseId;
    if (!toolUseId) continue;
    const pending = pendingByToolUseId.get(toolUseId);
    if (!pending) continue;
    const index = findJoinIndex(pending, canonical.invocationId);
    if (index === -1) continue;
    const [match] = pending.splice(index, 1);
    if (match) match.completion = event;
  }
  return started;
}

export function latestSessionEndAt(events: readonly TimelineEvent[]): string {
  let endedAt = "";
  for (const event of events) {
    const decoded = decodeTimelineEvent(event);
    if (
      decoded.kind === "lifecycle" &&
      !decoded.isRaw &&
      !decoded.parentToolUseId &&
      (decoded.name === "completed" ||
        decoded.name === "cancelled" ||
        decoded.name === "recovered-from-crash") &&
      event.createdAt > endedAt
    ) {
      endedAt = event.createdAt;
    }
  }
  return endedAt;
}

export function buildSessionToolCalls(
  events: readonly TimelineEvent[],
  sessionRunning = true,
  sessionInterrupted = false,
): ToolCall[] {
  const sessionEndAt = latestSessionEndAt(events);
  const nativeRunMetadata = new Map<string, Record<string, unknown>>();
  const nativeRunLifecycle = new Map<
    string,
    { phase: "started" | "completed"; createdAt: string; rowCursor?: number; status: string | null }
  >();
  for (const event of events) {
    const decoded = decodeTimelineEvent(event);
    if (decoded.kind !== "agent" || !decoded.agentRunId || !isPlainObject(event.payload)) continue;
    const key = `${decoded.providerInvocationId ?? ""}\u0000${decoded.agentRunId}`;
    nativeRunMetadata.set(key, {
      ...(nativeRunMetadata.get(key) ?? {}),
      ...Object.fromEntries(
        Object.entries(event.payload).filter(([, value]) => value !== null && value !== undefined),
      ),
    });
    const current = nativeRunLifecycle.get(key);
    const isLater =
      current && event.rowCursor !== undefined && current.rowCursor !== undefined
        ? event.rowCursor > current.rowCursor
        : !current ||
          event.createdAt > current.createdAt ||
          (event.createdAt === current.createdAt && decoded.phase === "completed");
    if (isLater) {
      nativeRunLifecycle.set(key, {
        phase: decoded.phase,
        createdAt: event.createdAt,
        rowCursor: event.rowCursor,
        status: decoded.status,
      });
    }
  }
  let latestProgressTimestamp = "";
  let latestCursorlessProgressTimestamp = "";
  let latestProgressCursor: number | undefined;
  let latestProgressCursorTimestamp = "";
  for (const event of events) {
    if (!isConversationVisible(event)) continue;
    if (event.createdAt.localeCompare(latestProgressTimestamp) > 0) {
      latestProgressTimestamp = event.createdAt;
    }
    if (event.rowCursor === undefined) {
      if (event.createdAt.localeCompare(latestCursorlessProgressTimestamp) > 0) {
        latestCursorlessProgressTimestamp = event.createdAt;
      }
    } else if (
      latestProgressCursor === undefined ||
      event.rowCursor > latestProgressCursor ||
      (event.rowCursor === latestProgressCursor &&
        event.createdAt.localeCompare(latestProgressCursorTimestamp) > 0)
    ) {
      latestProgressCursor = event.rowCursor;
      latestProgressCursorTimestamp = event.createdAt;
    }
  }
  const tools = correlateToolEvents(events)
    .filter(({ event }) => {
      const canonical = decodeTimelineEvent(event);
      return (
        canonical.kind === "tool" &&
        // A row that belongs to another surface is that surface's to show.
        canonical.surface !== "todo" &&
        (canonical.providerName === null || !isHiddenToolName(canonical.providerName))
      );
    })
    .map(({ event, toolUseId, completion }) => {
      const canonicalStart = decodeTimelineEvent(event);
      if (canonicalStart.kind !== "tool") {
        throw new Error("correlated tool start decoded as a non-tool event");
      }
      const providerName = canonicalStart.providerName;
      const lowerName = canonicalStart.name.toLowerCase();
      const acceptsNativeAgentLifecycle =
        getToolTypeBucket(canonicalStart.name) === "agent" ||
        lowerName === "sendmessage" ||
        lowerName === "send_input";
      const nativeRunKey = `${canonicalStart.invocationId ?? ""}\u0000${canonicalStart.toolUseId ?? toolUseId}`;
      const nativeMetadata = acceptsNativeAgentLifecycle
        ? nativeRunMetadata.get(nativeRunKey)
        : undefined;
      const nativeLifecycle = acceptsNativeAgentLifecycle
        ? nativeRunLifecycle.get(nativeRunKey)
        : undefined;
      const isNativeContinuation =
        (lowerName === "sendmessage" || lowerName === "send_input") && nativeMetadata !== undefined;
      const name = isNativeContinuation ? "Agent" : canonicalStart.name;
      const startInput = extractToolInput(event.payload);
      const metadataInput = nativeMetadata
        ? Object.fromEntries(
            ["description", "prompt", "instructions", "subagentType", "subagent_type"].flatMap(
              (key) => (nativeMetadata[key] === undefined ? [] : [[key, nativeMetadata[key]]]),
            ),
          )
        : {};
      const completionInput = completion ? extractToolInput(completion.payload) : {};
      const mergedInput = { ...startInput, ...completionInput, ...metadataInput };
      const input = cleanToolInput(name, mergedInput, providerName);
      const output = completion ? extractToolOutput(completion.payload) : null;
      const canonicalCompletion = completion ? decodeTimelineEvent(completion) : null;
      const isError =
        canonicalCompletion?.kind === "tool" && canonicalCompletion.outcome === "failed";
      const hasLaterVisibleProgress =
        event.rowCursor === undefined
          ? latestProgressTimestamp.localeCompare(event.createdAt) > 0
          : (latestProgressCursor !== undefined &&
              (latestProgressCursor > event.rowCursor ||
                (latestProgressCursor === event.rowCursor &&
                  latestProgressCursorTimestamp.localeCompare(event.createdAt) > 0))) ||
            latestCursorlessProgressTimestamp.localeCompare(event.createdAt) > 0;
      // A started tool with no matching `command.completed` is normally still
      // running — but a completion can be lost. An image `Read`'s tool_result
      // embeds a base64 blob that overflows the normalizer's per-line parse cap
      // (providers/normalizer/mod.rs JSON_PARSE_LINE_CAP), so the whole line —
      // and the `command.completed` it carried — is dropped, even though the
      // tool finished upstream. A later visible user/assistant/error event means
      // the turn has moved past that tool; without that, only a stopped session
      // can prove the unpaired tool is no longer in flight. Agent tools are the
      // exception: the parent model can narrate while a spawned agent is still
      // working, so keep them running until their own completion arrives.
      // A blocking question is the same: the question service always writes
      // its completion, and OpenCode streams the turn's reasoning after the
      // question starts, which must not settle it.
      const isAgent = getToolTypeBucket(name) === "agent";
      const isBlockingQuestion = input.delivery === "blocking";
      const inferredDone =
        !sessionRunning || (!isAgent && !isBlockingQuestion && hasLaterVisibleProgress);
      const status: ToolCall["status"] = completion
        ? isError
          ? "error"
          : "done"
        : inferredDone
          ? "done"
          : "running";
      // An async launch answers in milliseconds with a receipt, so the tool is
      // `done` while its agent has barely started. Keep the row running until
      // the provider's child lifecycle reports its own terminal state. This is
      // independent of the parent turn: a child may finish before or after it.
      const isBackgroundLaunch =
        nativeLifecycle === undefined &&
        status === "done" &&
        (sessionRunning || (completion !== null && isBackgroundDispatchReceipt(completion))) &&
        isStillRunningAgentLaunch(name, input, output, completion);
      // An exit ends unfinished native work even when the provider exits cleanly.
      // Use the persisted boundary so resuming the parent cannot revive old runs.
      const nativeRunEnded =
        nativeLifecycle?.phase === "started" && sessionEndAt >= nativeLifecycle.createdAt;
      // The same boundary settles a row with no lifecycle pair at all — a Codex
      // launch read back from the on-disk rollout trace, or any start whose
      // `command.completed` was lost. The process that owed the completion is
      // gone, so the row cannot still be in flight. A start after the last end
      // belongs to the live turn, and an empty boundary means never ended.
      const endedWithoutCompletion =
        completion === null &&
        !inferredDone &&
        sessionEndAt !== "" &&
        sessionEndAt >= event.createdAt;
      const renderedStatus: ToolCall["status"] = nativeLifecycle
        ? nativeLifecycle.phase === "started"
          ? sessionInterrupted || nativeRunEnded
            ? "error"
            : "running"
          : nativeLifecycle.status === "completed" || nativeLifecycle.status === "success"
            ? "done"
            : "error"
        : isBackgroundLaunch
          ? "running"
          : endedWithoutCompletion
            ? "error"
            : status;
      const parentToolUseId = canonicalStart.parentToolUseId;
      return {
        id: event.id,
        toolUseId,
        name,
        inputPreview: extractToolInputPreview(name, input),
        inputFull: input,
        output,
        status: renderedStatus,
        completionObserved: completion !== null,
        cancelled:
          canonicalCompletion?.kind === "tool" && canonicalCompletion.outcome === "cancelled",
        activity: mergeToolActivity(
          canonicalStart.activity,
          canonicalCompletion?.kind === "tool" ? canonicalCompletion.activity : null,
        ),
        createdAt: event.createdAt,
        // No real completion timestamp exists for a dropped completion; anchor
        // the inferred-done case at the start so the chip shows a check instead
        // of a stale, ever-climbing timer.
        completedAt:
          renderedStatus === "running"
            ? null
            : nativeRunEnded || endedWithoutCompletion
              ? sessionEndAt
              : nativeLifecycle?.phase === "completed"
                ? nativeLifecycle.createdAt
                : completion
                  ? completion.createdAt
                  : status === "done"
                    ? event.createdAt
                    : null,
        error: nativeRunEnded
          ? "Session ended before the agent reported completion."
          : endedWithoutCompletion
            ? "Session ended before the tool reported completion."
            : completion && isError
              ? extractToolError(completion.payload)
              : null,
        backgroundLaunch: isBackgroundLaunch,
        parentToolUseId,
        providerChildSessionId:
          canonicalStart.providerChildSessionId ??
          stringValue(nativeMetadata?.providerChildSessionId),
        agentRunId: canonicalStart.agentRunId ?? stringValue(nativeMetadata?.agentRunId),
        providerInvocationId: canonicalStart.invocationId,
        agentRootToolUseId:
          canonicalStart.agentRootToolUseId ??
          stringValue(nativeMetadata?.agentRootToolUseId) ??
          stringValue(nativeMetadata?.parentToolUseId),
        providerParentConversationId:
          canonicalStart.providerParentConversationId ??
          stringValue(nativeMetadata?.providerParentConversationId),
        agentCodename: canonicalStart.agentCodename ?? stringValue(nativeMetadata?.agentCodename),
      };
    });
  const folded = foldCodexAgentControlTools(tools);
  return folded.filter(
    (tool) =>
      !isHiddenToolName(tool.name) &&
      !isNoOpCodexAgentLaunch(tool) &&
      !isSupersededAgentLaunchAttempt(tool, folded),
  );
}

/**
 * Tool-use ids of rows that live inside a launched subagent. The parent chat
 * folds these under the launch row instead of rendering them, so parent-level
 * progress state must not react to them.
 */
export function subAgentToolUseIds(tools: readonly ToolCall[]): Set<string> {
  return new Set(
    tools.filter((tool) => tool.parentToolUseId !== null).map((tool) => tool.toolUseId),
  );
}

/**
 * A tool boundary that belongs to a subagent, not to the parent turn. Child
 * `command.started` rows carry `parent_tool_use_id`; their `command.completed`
 * often does not, so the id set from `subAgentToolUseIds` carries the linkage.
 */
function isSubAgentToolEvent(event: TimelineEvent, childToolUseIds: ReadonlySet<string>): boolean {
  const canonical = decodeTimelineEvent(event);
  if (canonical.kind !== "tool" || canonical.phase === "output") return false;
  if (canonical.parentToolUseId !== null) return true;
  const toolUseId = canonical.toolUseId;
  return typeof toolUseId === "string" && toolUseId.length > 0 && childToolUseIds.has(toolUseId);
}

/** Rows the parent chat renders itself: not raw, not a truncation marker, not
 *  a subagent row folded under its launch row. */
function isParentVisibleEvent(event: TimelineEvent, childToolUseIds: ReadonlySet<string>): boolean {
  const canonical = decodeTimelineEvent(event);
  return (
    !canonical.isRaw &&
    !isPayloadTruncationMarker(event) &&
    !isChildPlan(event) &&
    !(canonical.kind === "message" && canonical.childProse) &&
    !isSubAgentToolEvent(event, childToolUseIds) &&
    event.message !== "turn.completed"
  );
}

export function lastSignificantSessionEvent(
  events: readonly TimelineEvent[],
  childToolUseIds: ReadonlySet<string> = new Set<string>(),
): TimelineEvent | undefined {
  return events.find((event) => {
    const canonical = decodeTimelineEvent(event);
    return (
      isParentVisibleEvent(event, childToolUseIds) &&
      ((canonical.kind === "message" &&
        !(canonical.role === "user" && canonical.delivery === "steer")) ||
        (canonical.kind === "tool" && canonical.phase !== "output"))
    );
  });
}

/**
 * Newest event where the agent itself spoke: parent-visible output, a tool
 * boundary, or a failure. Same filters as `lastSignificantSessionEvent` minus
 * `user.message`, so its id is a stable "has the provider taken over yet?"
 * marker for a turn the renderer just started locally.
 */
export function lastAgentResponseEvent(
  events: readonly TimelineEvent[],
  childToolUseIds: ReadonlySet<string> = new Set<string>(),
): TimelineEvent | undefined {
  return events.find((event) => {
    const canonical = decodeTimelineEvent(event);
    return (
      isParentVisibleEvent(event, childToolUseIds) &&
      ((canonical.kind === "message" && canonical.role === "assistant") ||
        (canonical.kind === "tool" && canonical.phase !== "output") ||
        canonical.kind === "error")
    );
  });
}
