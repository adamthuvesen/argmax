import type {
  DashboardDelta,
  DashboardSnapshot,
  PendingMessage,
  ProjectSummary,
  TimelineEvent,
} from "../../shared/types.js";
import { decodeTimelineEvent, type CanonicalTimelineEvent } from "./canonicalTimeline.js";
import { isSubAgentProseEcho, supersededAnswerDeltaIds } from "./turnBoundaries.js";

export const emptySnapshot: DashboardSnapshot = {
  projects: [],
  workspaces: [],
  sessions: [],
  events: [],
  rawOutputs: [],
  approvals: [],
  checks: [],
  pendingMessages: {},
};

export function mergeProjectSummary(
  existing: ProjectSummary | undefined,
  incoming: ProjectSummary,
): ProjectSummary {
  if (existing?.overview && existing.overview.revision > (incoming.overview?.revision ?? 0)) {
    return { ...incoming, overview: existing.overview };
  }
  return incoming;
}

/**
 * Drops message.delta events that have a subsequent message.completed within
 * the same turn. A streaming response can produce hundreds of deltas; if we
 * keep them in renderer state they crowd out command.started/completed pairs
 * under the event cap, and tool calls vanish from the UI once the response
 * finishes. We still keep the latest deltas (no completion yet) so live
 * streaming continues to render.
 *
 * Events may arrive in any order; this works on either ascending or descending
 * arrays. The supersede / user.message break-out only fires when the later
 * event belongs to the same session — otherwise concurrent sessions would
 * prune each other's deltas as soon as either completed a turn.
 */
export function pruneSupersededDeltas(events: TimelineEvent[]): TimelineEvent[] {
  if (events.length < 2) return events;
  const first = events[0];
  const last = events[events.length - 1];
  const isDescending = !!first && !!last && isAfter(first, last);
  const ascending = isDescending ? [...events].reverse() : events;

  // Child-agent rows are invisible to the chat view model's sweep
  // (buildConversationEvents filters them out), so they are neither prune
  // candidates nor turn boundaries here — a hidden child completion must not
  // prune the parent's still-streaming answer.
  const superseded = supersededAnswerDeltaIds(ascending, isSubAgentProseEcho);
  if (superseded.size === 0) return events;
  const kept = ascending.filter((e) => !superseded.has(e.id));
  return isDescending ? kept.reverse() : kept;
}

// Token-by-token streaming produces hundreds of answer `message.delta` rows per
// turn, and Claude extended thinking adds hundreds more thinking `message.delta`
// rows. Capping the merged event list naively (newest-N) would let either flood
// evict the OLDEST rows — the user bubble and early tool calls — mid-stream,
// making them flicker out. We cap THREE kinds independently so a flood of one
// can never evict another:
//   - answer deltas (non-thinking message.delta): droppable, EVENT_DELTA_LIMIT
//   - thinking deltas (message.delta with payload.thinking): their own bucket,
//     EVENT_THINKING_LIMIT — kept generous so reasoning stays visible, but
//     bounded so a long thinking phase can't crowd out tool rows
//   - trace-imported subagent rows (payload.traceImported): their own bucket,
//     EVENT_TRACE_IMPORT_LIMIT — a verbose imported child transcript arrives
//     in one burst and must not evict other sessions' protected rows
//   - protected/durable rows (user/assistant messages, tool started/completed,
//     approvals, errors, completions): EVENT_PROTECTED_LIMIT, sized to hold a
//     large multi-agent turn (hundreds of tool calls) without eviction
// The answer-delta budget is per session: `snapshot.events` is one array shared
// by every open pane, so a single global budget let parallel streams evict each
// other. Within a session that budget is also the ceiling on one live block —
// the cap drops the OLDEST surviving deltas, and the chat rebuilds the bubble by
// concatenating what is left, so a block longer than EVENT_DELTA_LIMIT renders
// without the beginning of the answer until its completion lands. That is why the
// budget must comfortably exceed one live block's delta count (longest observed
// un-superseded run: ~1500), not just a typical one.
//
// Separate buckets keep answer streaming, extended thinking, trace imports,
// and durable rows from evicting one another under bursty provider output.
const EVENT_DELTA_LIMIT = 4000;
const EVENT_THINKING_LIMIT = 1000;
const EVENT_TRACE_IMPORT_LIMIT = 1000;
const EVENT_PROTECTED_LIMIT = 2000;

/**
 * Head-splice for the shape a streamed delta almost always has: a handful of
 * brand-new rows landing on top of thousands of retained ones. Returns null
 * unless the splice is provably identical to the general merge-and-sort —
 * every row on both sides carries a `rowCursor`, the retained array is already
 * strictly descending by it, every incoming cursor sits above all of them, and
 * no id repeats. An id CAN come back on a higher cursor (the subagent trace
 * importer deletes and re-imports rows), which is why the ids are checked
 * rather than inferred from the cursors.
 *
 * The cursor and id checks still scan the retained rows, including when the
 * answer stream can skip the separate eviction and supersession passes.
 */
function appendNewerEvents(
  current: TimelineEvent[],
  updates: TimelineEvent[],
): TimelineEvent[] | null {
  if (updates.length === 0) return null;
  const updateIds = new Set<string>();
  let lowestUpdateCursor = Number.POSITIVE_INFINITY;
  for (const event of updates) {
    if (event.rowCursor === undefined || updateIds.has(event.id)) return null;
    updateIds.add(event.id);
    if (event.rowCursor < lowestUpdateCursor) lowestUpdateCursor = event.rowCursor;
  }
  let previousCursor = Number.POSITIVE_INFINITY;
  for (const event of current) {
    const cursor = event.rowCursor;
    if (cursor === undefined || cursor >= previousCursor || cursor >= lowestUpdateCursor) {
      return null;
    }
    if (updateIds.has(event.id)) return null;
    previousCursor = cursor;
  }
  // Same comparator as the general path, over the delta alone.
  const head = sortByTimestamp(
    updates,
    (event) => event.createdAt,
    (event) => event.rowCursor,
  );
  return [...head, ...current];
}

// Only a tail we have already capped and swept can skip those passes. A
// deletion, reset or external snapshot supplies a different array and must
// earn its own bound. The weak key lets evicted transcripts go.
const remainingAnswerCapacity = new WeakMap<TimelineEvent[], number>();

function isAnswerChunk(row: CanonicalTimelineEvent): boolean {
  return (
    !row.traceImported &&
    row.kind === "message" &&
    row.phase === "delta" &&
    row.content === "answer"
  );
}

function mergeEventsBounded(
  current: TimelineEvent[],
  updates: TimelineEvent[] | undefined,
): TimelineEvent[] {
  if (!updates || updates.length === 0) {
    return current;
  }
  // Newest-first, same ordering mergeSlice used.
  let sorted = appendNewerEvents(current, updates);
  if (sorted === null) {
    const merged = upsertById(current, updates);
    if (merged === current) {
      return pruneSupersededDeltas(current);
    }
    sorted = sortByTimestamp(
      merged,
      (event) => event.createdAt,
      (event) => event.rowCursor,
    );
  } else {
    // A strictly newer answer chunk cannot complete a turn or supersede
    // earlier prose. Charge the whole batch against the fullest session so
    // the bound stays safe even if sessions interleave.
    const remaining = remainingAnswerCapacity.get(current);
    if (
      remaining !== undefined &&
      updates.length <= remaining &&
      updates.every((event) => isAnswerChunk(decodeTimelineEvent(event)))
    ) {
      remainingAnswerCapacity.set(sorted, remaining - updates.length);
      return sorted;
    }
  }
  let maxAnswerCount = 0;
  const deltaKeptBySession = new Map<string, number>();
  let thinkingKept = 0;
  let traceKept = 0;
  let protectedKept = 0;
  const capped = sorted.filter((event) => {
    const canonical = decodeTimelineEvent(event);
    if (canonical.traceImported) {
      traceKept += 1;
      return traceKept <= EVENT_TRACE_IMPORT_LIMIT;
    }
    if (
      canonical.kind === "message" &&
      canonical.phase === "delta" &&
      canonical.content === "thinking"
    ) {
      thinkingKept += 1;
      return thinkingKept <= EVENT_THINKING_LIMIT;
    }
    if (isAnswerChunk(canonical)) {
      const kept = (deltaKeptBySession.get(event.sessionId) ?? 0) + 1;
      deltaKeptBySession.set(event.sessionId, kept);
      maxAnswerCount = Math.max(maxAnswerCount, kept);
      return kept <= EVENT_DELTA_LIMIT;
    }
    protectedKept += 1;
    return protectedKept <= EVENT_PROTECTED_LIMIT;
  });
  const bounded = capped.length === sorted.length ? sorted : capped;
  const pruned = pruneSupersededDeltas(bounded);
  if (pruned === bounded && maxAnswerCount < EVENT_DELTA_LIMIT) {
    remainingAnswerCapacity.set(pruned, EVENT_DELTA_LIMIT - maxAnswerCount);
  }
  return pruned;
}

export function mergeDashboardDelta(
  incoming: DashboardSnapshot,
  delta: DashboardDelta,
): DashboardSnapshot {
  let snapshot = incoming;
  // Removals first: the sync pruner deletes imported sessions in the
  // background, and the rest of the delta protocol has no way to say "gone".
  const removedSessions = new Set(delta.removedSessionIds ?? []);
  const removedWorkspaces = new Set(delta.removedWorkspaceIds ?? []);
  if (removedSessions.size > 0 || removedWorkspaces.size > 0) {
    snapshot = {
      ...snapshot,
      workspaces: snapshot.workspaces.filter((workspace) => !removedWorkspaces.has(workspace.id)),
      sessions: snapshot.sessions.filter(
        (session) =>
          !removedSessions.has(session.id) && !removedWorkspaces.has(session.workspaceId),
      ),
      events: snapshot.events.filter((event) => !removedSessions.has(event.sessionId)),
    };
  }

  const projects = delta.projects
    ? (() => {
        const existing = new Map(snapshot.projects.map((project) => [project.id, project]));
        const merged = upsertById(
          snapshot.projects,
          delta.projects.map((project) => mergeProjectSummary(existing.get(project.id), project)),
        );
        return merged === snapshot.projects ? snapshot.projects : sortProjects(merged);
      })()
    : snapshot.projects;
  const workspaces = mergeSlice(
    snapshot.workspaces,
    delta.workspaces,
    (workspace) => workspace.lastActivityAt,
  );
  const sessions = mergeSlice(
    snapshot.sessions,
    delta.sessions,
    (session) => session.lastActivityAt,
  );
  const events = mergeEventsBounded(snapshot.events, delta.events);
  const rawOutputs = mergeSlice(
    snapshot.rawOutputs,
    delta.rawOutputs,
    (output) => output.createdAt,
    100,
    (output) => output.rowCursor,
  );
  const approvals = mergeSlice(
    snapshot.approvals,
    delta.approvals,
    (approval) => approval.createdAt,
    200,
  );
  const checks = mergeSlice(snapshot.checks, delta.checks, (check) => check.startedAt, 200);
  const pendingMessages = mergePendingMessages(snapshot.pendingMessages, delta.pendingMessages);
  // Whole-list replacement, like `projects`: an arc change publishes the
  // caller's full current arc list rather than a per-id delta, and the list
  // is small enough that there is no cost to replacing it outright.
  const arcs = delta.arcs ? delta.arcs : snapshot.arcs;

  if (
    snapshot === incoming &&
    projects === snapshot.projects &&
    workspaces === snapshot.workspaces &&
    sessions === snapshot.sessions &&
    events === snapshot.events &&
    rawOutputs === snapshot.rawOutputs &&
    approvals === snapshot.approvals &&
    checks === snapshot.checks &&
    pendingMessages === snapshot.pendingMessages &&
    arcs === snapshot.arcs
  ) {
    return snapshot;
  }

  return {
    projects,
    workspaces,
    sessions,
    events,
    rawOutputs,
    approvals,
    checks,
    pendingMessages,
    arcs,
  };
}

/**
 * Per-session full replacement. The delta carries the *new* queue contents for
 * each session key — empty array means "queue is now empty, drop the key."
 * Untouched session ids carry over unchanged.
 */
function mergePendingMessages(
  current: Record<string, PendingMessage[]> | undefined,
  updates: Record<string, PendingMessage[]> | undefined,
): Record<string, PendingMessage[]> {
  const base = current ?? {};
  if (!updates) {
    return base;
  }
  const updateKeys = Object.keys(updates);
  if (updateKeys.length === 0) {
    return base;
  }
  let changed = false;
  const next: Record<string, PendingMessage[]> = { ...base };
  for (const sessionId of updateKeys) {
    const incoming = updates[sessionId] ?? [];
    if (incoming.length === 0) {
      if (sessionId in next) {
        delete next[sessionId];
        changed = true;
      }
      continue;
    }
    const existing = next[sessionId];
    if (!existing || existing.length !== incoming.length) {
      next[sessionId] = incoming;
      changed = true;
      continue;
    }
    const same = existing.every((entry, index) => entry.id === incoming[index]?.id);
    if (!same) {
      next[sessionId] = incoming;
      changed = true;
    }
  }
  return changed ? next : base;
}

function sortProjects(projects: DashboardSnapshot["projects"]): DashboardSnapshot["projects"] {
  return sortByTimestamp(projects, (project) => project.latestActivityAt ?? "");
}

function mergeSlice<T extends { id: string }>(
  current: T[],
  updates: T[] | undefined,
  sortBy: (item: T) => string,
  limit?: number,
  orderBy?: (item: T) => number | undefined,
): T[] {
  if (!updates) {
    return current;
  }
  const merged = upsertById(current, updates);
  if (merged === current) {
    return current;
  }
  const sorted = sortByTimestamp(merged, sortBy, orderBy);
  return limit !== undefined ? sorted.slice(0, limit) : sorted;
}

function upsertById<T extends { id: string }>(current: T[], updates: T[]): T[] {
  if (updates.length === 0) {
    return current;
  }
  const byId = new Map(current.map((item) => [item.id, item]));
  let changed = false;
  for (const item of updates) {
    if (byId.get(item.id) !== item) {
      changed = true;
      byId.set(item.id, item);
    }
  }
  return changed ? [...byId.values()] : current;
}

function sortByTimestamp<T>(
  items: T[],
  getTimestamp: (item: T) => string,
  getOrder?: (item: T) => number | undefined,
): T[] {
  return [...items].sort((left, right) => {
    const leftOrder = getOrder?.(left);
    const rightOrder = getOrder?.(right);
    if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder) {
      return rightOrder - leftOrder;
    }
    return getTimestamp(right).localeCompare(getTimestamp(left));
  });
}

function isAfter(left: TimelineEvent, right: TimelineEvent): boolean {
  if (left.rowCursor !== undefined && right.rowCursor !== undefined) {
    return left.rowCursor > right.rowCursor;
  }
  return left.createdAt > right.createdAt;
}
