// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import * as timeline from "./canonicalTimeline.js";
import type { DashboardSnapshot, ProjectSummary, TimelineEvent } from "../../shared/types.js";
import {
  emptySnapshot,
  mergeDashboardDelta,
  mergeProjectSummary,
  pruneSupersededDeltas,
} from "./snapshot.js";

describe("project overview revisions", () => {
  const project: ProjectSummary = {
    id: "p-1",
    name: "Argmax",
    repoPath: "/tmp/argmax",
    currentBranch: "main",
    defaultBranch: "main",
    settings: {
      mergeCleanup: "off",
      worktreeLocation: "/tmp",
      setupCommand: "",
      checkCommands: [],
    },
    counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
    latestActivityAt: null,
  };
  const current: ProjectSummary = {
    ...project,
    overview: {
      revision: 3,
      saved: { text: "Saved overview", sources: [], generatedAt: null },
      draft: null,
      status: "idle",
      error: null,
    },
  };

  it("preserves the newer overview when a delayed action or delta updates other project fields", () => {
    const delayed = {
      ...project,
      name: "Renamed",
      currentBranch: "feature",
      overview: { ...current.overview!, revision: 2, status: "generating" as const },
    };
    const merged = mergeProjectSummary(current, delayed);
    expect(merged.name).toBe("Renamed");
    expect(merged.currentBranch).toBe("feature");
    expect(merged.overview).toBe(current.overview);
    const delta = mergeDashboardDelta(
      { ...emptySnapshot, projects: [current] },
      { projects: [delayed] },
    );
    expect(delta.projects[0]).toEqual(merged);
    expect(mergeProjectSummary(current, project).overview).toBe(current.overview);
  });

  it("accepts newer and equal revisions and preserves their object identity", () => {
    const next = { ...current, overview: { ...current.overview!, revision: 4, saved: null } };
    expect(mergeProjectSummary(current, next)).toBe(next);
    expect(mergeProjectSummary(current, current)).toBe(current);
    expect(mergeProjectSummary(undefined, current)).toBe(current);
  });
});

function event(
  id: string,
  type: TimelineEvent["type"],
  createdAt: string,
  rowCursor?: number,
): TimelineEvent {
  return {
    id,
    sessionId: "session-1",
    type,
    message: "",
    payload: {},
    createdAt,
    ...(rowCursor !== undefined ? { rowCursor } : {}),
  };
}

/**
 * `pruneSupersededDeltas` preserves the input array reference when nothing is
 * pruned so downstream identity checks can skip no-op snapshot rebuilds.
 */
describe("pruneSupersededDeltas — reference stability", () => {
  it("returns the same array reference when there is nothing to prune", () => {
    const events = [
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
      event("e2", "message.completed", "2026-05-12T15:00:01.000Z"),
    ];
    expect(pruneSupersededDeltas(events)).toBe(events);
  });

  it("returns the same array reference when a delta exists but is not superseded yet", () => {
    // Mid-stream: deltas are still arriving, no completion has landed.
    const events = [
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
      event("e2", "message.delta", "2026-05-12T15:00:01.000Z"),
      event("e3", "message.delta", "2026-05-12T15:00:02.000Z"),
    ];
    expect(pruneSupersededDeltas(events)).toBe(events);
  });

  it("returns a new array (different reference) and drops the superseded deltas", () => {
    const events = [
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
      event("e2", "message.delta", "2026-05-12T15:00:01.000Z"),
      event("e3", "message.delta", "2026-05-12T15:00:02.000Z"),
      event("e4", "message.completed", "2026-05-12T15:00:03.000Z"),
    ];
    const result = pruneSupersededDeltas(events);
    expect(result).not.toBe(events);
    // user.message + message.completed kept; both message.delta dropped.
    expect(result.map((e) => e.id)).toEqual(["e1", "e4"]);
  });

  it("keeps thinking-flagged message.delta even when a message.completed follows", () => {
    // Claude extended-thinking content is surfaced by the normalizer as a
    // message.delta with payload.thinking === true and must survive final text
    // answer pruning.
    const events: TimelineEvent[] = [
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
      {
        ...event("e2", "message.delta", "2026-05-12T15:00:01.000Z"),
        payload: { thinking: true },
      },
      event("e3", "message.completed", "2026-05-12T15:00:02.000Z"),
    ];
    const result = pruneSupersededDeltas(events);
    expect(result.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("keeps pre-tool narration deltas when the final answer completes later", () => {
    const events: TimelineEvent[] = [
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
      event("e2", "message.delta", "2026-05-12T15:00:01.000Z"),
      event("e3", "command.started", "2026-05-12T15:00:02.000Z"),
      event("e4", "message.delta", "2026-05-12T15:00:03.000Z"),
      event("e5", "message.completed", "2026-05-12T15:00:04.000Z"),
    ];

    const result = pruneSupersededDeltas(events);
    expect(result.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e5"]);
  });

  it("drops pre-tool deltas that are prefixes of the completed answer", () => {
    const events: TimelineEvent[] = [
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
      {
        ...event("e2", "message.delta", "2026-05-12T15:00:01.000Z"),
        message: "Ver",
      },
      event("e3", "command.started", "2026-05-12T15:00:02.000Z"),
      {
        ...event("e4", "message.completed", "2026-05-12T15:00:03.000Z"),
        message: "Verification agent is running.",
      },
    ];

    const result = pruneSupersededDeltas(events);
    expect(result.map((e) => e.id)).toEqual(["e1", "e3", "e4"]);
  });

  it("judges a token-streamed pre-tool run as a whole, never one token at a time", () => {
    // Cursor's completion repeats the turn's narration. Its first token alone
    // prefixes that text, so a per-token check dropped "Pull" and left "ing up…".
    const tokens = (ids: string[], parts: string[], at: string): TimelineEvent[] =>
      parts.map((part, index) => ({
        ...event(ids[index] ?? "", "message.delta", at),
        message: part,
      }));
    const events: TimelineEvent[] = [
      event("u", "user.message", "2026-05-12T15:00:00.000Z"),
      ...tokens(["n1", "n2", "n3"], ["Pull", "ing", " up."], "2026-05-12T15:00:01.000Z"),
      event("tool", "command.started", "2026-05-12T15:00:02.000Z"),
      ...tokens(["a1", "a2"], ["\nDone", " here."], "2026-05-12T15:00:03.000Z"),
      {
        ...event("done", "message.completed", "2026-05-12T15:00:04.000Z"),
        message: "Pulling up.\nDone here.",
      },
    ];
    expect(pruneSupersededDeltas(events).map((e) => e.id)).toEqual(["u", "tool", "done"]);

    const kept = events.map((e) => (e.id === "done" ? { ...e, message: "Something else." } : e));
    expect(pruneSupersededDeltas(kept).map((e) => e.id)).toEqual([
      "u",
      "n1",
      "n2",
      "n3",
      "tool",
      "done",
    ]);
  });

  it("does not split a parent answer at a subagent tool boundary", () => {
    const events: TimelineEvent[] = [
      event("user", "user.message", "2026-05-12T15:00:00.000Z"),
      { ...event("prefix", "message.delta", "2026-05-12T15:00:01.000Z"), message: "H" },
      {
        ...event("child-tool", "command.started", "2026-05-12T15:00:02.000Z"),
        payload: { id: "child-tool-1", name: "Bash", parent_tool_use_id: "task-1" },
      },
      {
        ...event("suffix", "message.delta", "2026-05-12T15:00:03.000Z"),
        message: "ero label restored.",
      },
      {
        ...event("done", "message.completed", "2026-05-12T15:00:04.000Z"),
        message: "Hero label restored.",
      },
    ];

    expect(pruneSupersededDeltas(events).map((e) => e.id)).toEqual(["user", "child-tool", "done"]);
  });

  it("drops streamed answer deltas when a completed message and tools land in chronological order", () => {
    const events: TimelineEvent[] = [
      event("user", "user.message", "2026-05-12T15:00:01.000Z"),
      event("d1", "message.delta", "2026-05-12T15:00:02.100Z"),
      event("d2", "message.delta", "2026-05-12T15:00:02.200Z"),
      event("c1", "message.completed", "2026-05-12T15:00:02.500Z"),
      event("tool", "command.started", "2026-05-12T15:00:03.000Z"),
      event("tool-res", "command.completed", "2026-05-12T15:00:04.000Z"),
      event("d3", "message.delta", "2026-05-12T15:00:05.000Z"),
      event("c2", "message.completed", "2026-05-12T15:00:07.000Z"),
    ];

    const result = pruneSupersededDeltas(events);
    expect(result.map((e) => e.id)).toEqual(["user", "c1", "tool", "tool-res", "c2"]);
  });

  it("keeps the parent's streaming answer when a hidden child completion lands mid-stream", () => {
    // Child rows are excluded from the chat view model's sweep, so they must
    // not act as turn boundaries here either: a fire-and-forget child
    // finishing while the parent streams must not prune the parent's deltas.
    const events: TimelineEvent[] = [
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
      event("e2", "message.delta", "2026-05-12T15:00:01.000Z"),
      {
        ...event("e3", "message.completed", "2026-05-12T15:00:02.000Z"),
        payload: { parent_tool_use_id: "task-1" },
      },
      {
        ...event("e4", "message.completed", "2026-05-12T15:00:03.000Z"),
        payload: { item_type: "agent_message", thread_id: "thread-child" },
      },
    ];

    expect(pruneSupersededDeltas(events)).toBe(events);
  });

  // -------------------------------------------------------------------------
  // mergeDashboardDelta reference stability
  // -------------------------------------------------------------------------

  it("mergeDashboardDelta returns the same snapshot reference for an empty delta", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      projects: [
        {
          id: "p-1",
          name: "Argmax",
          repoPath: "/tmp/argmax",
          currentBranch: "main",
          defaultBranch: "main",
          settings: {
            mergeCleanup: "off",
            worktreeLocation: "/tmp",
            setupCommand: "",
            checkCommands: [],
          },
          counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
          latestActivityAt: "2026-05-12T00:00:00.000Z",
        },
      ],
    };
    expect(mergeDashboardDelta(base, {})).toBe(base);
    expect(mergeDashboardDelta(base, { events: [], rawOutputs: [] })).toBe(base);
  });

  it("mergeDashboardDelta returns the same reference when a delta only re-sends already-known events", () => {
    const ev = event("e1", "user.message", "2026-05-12T15:00:00.000Z");
    const base: DashboardSnapshot = { ...emptySnapshot, events: [ev] };
    // Same identity → upsertById returns the same array → mergeSlice returns it
    // → mergeDashboardDelta short-circuits to the input snapshot.
    expect(mergeDashboardDelta(base, { events: [ev] })).toBe(base);
  });

  it("does not rescan the event tail for deltas that do not include events", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        event("e1", "message.delta", "2026-05-12T15:00:01.000Z"),
        event("e2", "message.completed", "2026-05-12T15:00:02.000Z"),
      ],
    };
    const next = mergeDashboardDelta(base, {
      pendingMessages: {
        "session-1": [
          {
            id: "pending-1",
            sessionId: "session-1",
            content: "queued",
            agentMode: "auto",
            queuedAt: "2026-05-12T15:00:03.000Z",
          },
        ],
      },
    });
    expect(next).not.toBe(base);
    expect(next.events).toBe(base.events);
  });

  it("mergeDashboardDelta returns a new reference when any slice actually changes", () => {
    const base: DashboardSnapshot = { ...emptySnapshot };
    const next = mergeDashboardDelta(base, {
      events: [event("e1", "user.message", "2026-05-12T15:00:00.000Z")],
    });
    expect(next).not.toBe(base);
    expect(next.events).toHaveLength(1);
  });

  it("preserves descending input order on a pruning pass", () => {
    // The renderer keeps events sorted descending by createdAt. The function
    // detects that and emits the result in the same order.
    const events = [
      event("e4", "message.completed", "2026-05-12T15:00:03.000Z"),
      event("e3", "message.delta", "2026-05-12T15:00:02.000Z"),
      event("e2", "message.delta", "2026-05-12T15:00:01.000Z"),
      event("e1", "user.message", "2026-05-12T15:00:00.000Z"),
    ];
    const result = pruneSupersededDeltas(events);
    expect(result).not.toBe(events);
    expect(result.map((e) => e.id)).toEqual(["e4", "e1"]);
  });

  it("sorts same-timestamp events by row cursor so streaming chunks display in insert order", () => {
    const createdAt = "2026-05-12T15:00:01.000Z";
    const base: DashboardSnapshot = { ...emptySnapshot };
    const next = mergeDashboardDelta(base, {
      events: [
        event("e1", "message.delta", createdAt, 1),
        event("e2", "message.delta", createdAt, 2),
        event("e3", "message.delta", createdAt, 3),
      ],
    });

    expect(next.events.map((e) => e.id)).toEqual(["e3", "e2", "e1"]);
    expect([...next.events].reverse().map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("prunes same-timestamp deltas when row cursor shows a later completed event", () => {
    const createdAt = "2026-05-12T15:00:01.000Z";
    const events = [
      event("e4", "message.completed", createdAt, 4),
      event("e3", "message.delta", createdAt, 3),
      event("e2", "message.delta", createdAt, 2),
      event("e1", "user.message", createdAt, 1),
    ];

    const result = pruneSupersededDeltas(events);
    expect(result).not.toBe(events);
    expect(result.map((e) => e.id)).toEqual(["e4", "e1"]);
  });

  // -------------------------------------------------------------------------
  // Token-streaming: a flood of answer deltas must not evict tool/user rows
  // -------------------------------------------------------------------------

  it("keeps user.message and tool rows when a long in-flight answer floods deltas", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        event("u1", "user.message", "2026-05-12T15:00:00.000Z", 1),
        event("c1", "command.started", "2026-05-12T15:00:01.000Z", 2),
        event("c2", "command.completed", "2026-05-12T15:00:02.000Z", 3),
      ],
    };
    // 600 in-flight answer deltas (no completion yet → not prunable). Naive
    // newest-N capping would push u1/c1/c2 (oldest) out and flicker them.
    const deltas: TimelineEvent[] = Array.from({ length: 600 }, (_, i) =>
      event(`d${i}`, "message.delta", "2026-05-12T15:01:00.000Z", 100 + i),
    );
    const merged = mergeDashboardDelta(base, { events: deltas });
    const ids = new Set(merged.events.map((e) => e.id));
    expect(ids.has("u1")).toBe(true);
    expect(ids.has("c1")).toBe(true);
    expect(ids.has("c2")).toBe(true);
    // Every delta of the live block survives: evicting the oldest ones would
    // delete the BEGINNING of the answer from a bubble that is still streaming.
    expect(ids.has("d599")).toBe(true);
    expect(ids.has("d0")).toBe(true);
  });

  it("gives each session its own answer-delta budget so parallel streams cannot evict each other", () => {
    const streamFor = (sessionId: string): TimelineEvent[] =>
      Array.from({ length: 600 }, (_, i) => ({
        ...event(`${sessionId}-d${i}`, "message.delta", "2026-05-12T15:01:00.000Z", 100 + i),
        sessionId,
      }));
    const merged = mergeDashboardDelta(emptySnapshot, {
      events: [...streamFor("session-1"), ...streamFor("session-2")],
    });
    const ids = new Set(merged.events.map((e) => e.id));
    // Both panes keep the opening of their own answer.
    expect(ids.has("session-1-d0")).toBe(true);
    expect(ids.has("session-2-d0")).toBe(true);
    expect(ids.has("session-1-d599")).toBe(true);
    expect(ids.has("session-2-d599")).toBe(true);
  });

  it("prunes the answer deltas once the turn completes, keeping tool rows", () => {
    const deltas: TimelineEvent[] = Array.from({ length: 500 }, (_, i) =>
      event(`d${i}`, "message.delta", "2026-05-12T15:01:00.000Z", 100 + i),
    );
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        event("u1", "user.message", "2026-05-12T15:00:00.000Z", 1),
        event("c1", "command.started", "2026-05-12T15:00:01.000Z", 2),
        ...deltas,
      ],
    };
    const merged = mergeDashboardDelta(base, {
      events: [event("done", "message.completed", "2026-05-12T15:02:00.000Z", 9999)],
    });
    const ids = merged.events.map((e) => e.id);
    expect(ids).toContain("u1");
    expect(ids).toContain("c1");
    expect(ids).toContain("done");
    // The 500 answer deltas (ids d0..d499) are superseded by the completion.
    expect(ids.filter((id) => /^d\d/.test(id))).toHaveLength(0);
  });

  it("keeps thinking deltas protected from eviction by a long answer", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        {
          ...event("t1", "message.delta", "2026-05-12T15:00:00.000Z", 5),
          payload: { thinking: true },
        },
      ],
    };
    const deltas: TimelineEvent[] = Array.from({ length: 600 }, (_, i) =>
      event(`d${i}`, "message.delta", "2026-05-12T15:01:00.000Z", 100 + i),
    );
    const merged = mergeDashboardDelta(base, { events: deltas });
    expect(merged.events.some((e) => e.id === "t1")).toBe(true);
  });

  // Regression: a long extended-thinking run floods thinking deltas. These used
  // to share the protected budget with tool rows, so they evicted the oldest
  // tool calls — and because the count varied per delta, the eviction boundary
  // oscillated and the tool list blinked. Thinking deltas now have their own
  // bucket, so even a huge thinking flood leaves every tool row intact.
  it("keeps tool rows when a long thinking phase floods thinking deltas", () => {
    const toolRows: TimelineEvent[] = Array.from({ length: 400 }, (_, i) =>
      event(
        `c${i}`,
        i % 2 === 0 ? "command.started" : "command.completed",
        "2026-05-12T15:00:00.000Z",
        i + 1,
      ),
    );
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [event("u1", "user.message", "2026-05-12T14:59:59.000Z", 0), ...toolRows],
    };
    // 1200 in-flight thinking deltas — well past any single-bucket cap.
    const thinking: TimelineEvent[] = Array.from({ length: 1200 }, (_, i) => ({
      ...event(`t${i}`, "message.delta", "2026-05-12T15:01:00.000Z", 10_000 + i),
      payload: { thinking: true },
    }));
    const merged = mergeDashboardDelta(base, { events: thinking });
    const ids = new Set(merged.events.map((e) => e.id));
    // Every tool row and the user message survive the thinking flood.
    expect(ids.has("u1")).toBe(true);
    for (let i = 0; i < 400; i++) {
      expect(ids.has(`c${i}`)).toBe(true);
    }
  });

  // Regression: trace-imported rows used to share the protected budget, so a
  // verbose imported child transcript could evict other sessions' protected
  // rows from the snapshot. They now have their own bucket.
  it("keeps other sessions' protected rows when a large trace import floods the snapshot", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        {
          ...event("u1", "user.message", "2026-05-12T14:59:59.000Z", 1),
          sessionId: "session-other",
        },
      ],
    };
    // More imported rows than the protected budget (2000).
    const imported: TimelineEvent[] = Array.from({ length: 2100 }, (_, i) => ({
      ...event(
        `tr${i}`,
        i % 2 === 0 ? "command.started" : "command.completed",
        "2026-05-12T15:01:00.000Z",
        100 + i,
      ),
      payload: { traceImported: true, parent_tool_use_id: "task-1" },
    }));
    const merged = mergeDashboardDelta(base, { events: imported });
    expect(merged.events.some((e) => e.id === "u1")).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Removal signal (session sync's background pruner)
  // -------------------------------------------------------------------------

  it("drops sessions, their workspaces, and their events when a delta removes them", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      workspaces: [
        { id: "w-imported" } as DashboardSnapshot["workspaces"][number],
        { id: "w-kept" } as DashboardSnapshot["workspaces"][number],
      ],
      sessions: [
        { id: "s-imported", workspaceId: "w-imported" } as DashboardSnapshot["sessions"][number],
        { id: "s-kept", workspaceId: "w-kept" } as DashboardSnapshot["sessions"][number],
      ],
      events: [event("e1", "user.message", "2026-05-12T15:00:00.000Z")],
    };

    const next = mergeDashboardDelta(base, {
      removedSessionIds: ["s-imported"],
      removedWorkspaceIds: ["w-imported"],
    });

    expect(next.sessions.map((session) => session.id)).toEqual(["s-kept"]);
    expect(next.workspaces.map((workspace) => workspace.id)).toEqual(["w-kept"]);
    // e1 belongs to session-1, which was not removed.
    expect(next.events).toHaveLength(1);
  });

  it("drops a removed workspace's sessions even when only the workspace id is listed", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      workspaces: [{ id: "w-gone" } as DashboardSnapshot["workspaces"][number]],
      sessions: [
        { id: "s-orphaned", workspaceId: "w-gone" } as DashboardSnapshot["sessions"][number],
      ],
    };
    const next = mergeDashboardDelta(base, { removedWorkspaceIds: ["w-gone"] });
    expect(next.workspaces).toHaveLength(0);
    expect(next.sessions).toHaveLength(0);
  });
  // -------------------------------------------------------------------------
  // Streamed-append fast path
  //
  // A one-event delta onto a long snapshot takes a head splice instead of
  // rebuilding a Map and re-sorting. These pin that it stays indistinguishable
  // from the general path, including on the shapes that must reject it.
  // -------------------------------------------------------------------------

  it("classifies only new answer chunks across successive appends to a settled tail", () => {
    const at = "2026-05-12T15:00:00.000Z";
    const rows = Array.from({ length: 250 }, (_, i) => event(`d${i}`, "message.delta", at, i));
    let snapshot = mergeDashboardDelta(emptySnapshot, { events: rows });
    const decode = vi.spyOn(timeline, "decodeTimelineEvent");
    try {
      for (const cursor of [250, 251, 252]) {
        snapshot = mergeDashboardDelta(snapshot, {
          events: [event(`d${cursor}`, "message.delta", at, cursor)],
        });
      }
      expect(snapshot.events).toHaveLength(253);
      expect(decode.mock.calls.map(([row]) => row.id)).toEqual(["d250", "d251", "d252"]);
    } finally {
      decode.mockRestore();
    }
    const completed = mergeDashboardDelta(snapshot, {
      events: [event("done", "message.completed", at, 253)],
    });
    expect(completed.events.map((row) => row.id)).toEqual(["done"]);
  });

  it("sweeps unverified history and a late chunk below a completion", () => {
    const at = "2026-05-12T15:00:00.000Z";
    const done = event("done", "message.completed", at, 3);
    const stale = event("stale", "message.delta", at, 1);
    const live = event("live", "message.delta", at, 4);
    const first = mergeDashboardDelta(
      { ...emptySnapshot, events: [done, stale] },
      { events: [live] },
    );
    expect(first.events).toEqual([live, done]);
    const next = mergeDashboardDelta(first, { events: [event("new", "message.delta", at, 5)] });
    const late = mergeDashboardDelta(next, { events: [event("late", "message.delta", at, 2)] });
    expect(late.events).toEqual(next.events);
  });

  it("charges appended batches against the answer cap without evicting another session", () => {
    const at = "2026-05-12T15:00:00.000Z";
    const chunk = (i: number): TimelineEvent => event(`d${i}`, "message.delta", at, i);
    const other = { ...chunk(0), sessionId: "other" };
    const base = mergeDashboardDelta(emptySnapshot, {
      events: [other, ...Array.from({ length: 3998 }, (_, i) => chunk(i + 1))],
    });
    const full = mergeDashboardDelta(base, { events: [chunk(3999), chunk(4000)] });
    const next = mergeDashboardDelta(full, { events: [chunk(4001)] });
    expect(next.events).toHaveLength(4001);
    expect(next.events.at(-1)).toBe(other);
    expect(next.events.at(-2)?.id).toBe("d2");
    expect(next.events[0]?.id).toBe("d4001");
  });

  it.each([{ thinking: true }, { traceImported: true }])(
    "still caps chunks in a separate bucket with %o",
    (payload) => {
      const at = "2026-05-12T15:00:00.000Z";
      const chunk = (i: number): TimelineEvent => ({
        ...event(`d${i}`, "message.delta", at, i),
        payload,
      });
      const base = mergeDashboardDelta(emptySnapshot, {
        events: Array.from({ length: 1000 }, (_, i) => chunk(i)),
      });
      const next = mergeDashboardDelta(base, { events: [chunk(1000)] });
      expect(next.events).toHaveLength(1000);
      expect(next.events.at(-1)?.id).toBe("d1");
    },
  );

  it("splices a streamed delta ahead of the retained events, newest first", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        event("e2", "command.completed", "2026-05-12T15:00:02.000Z", 2),
        event("e1", "user.message", "2026-05-12T15:00:01.000Z", 1),
      ],
    };
    const next = mergeDashboardDelta(base, {
      events: [
        event("e4", "command.completed", "2026-05-12T15:00:04.000Z", 4),
        event("e3", "command.started", "2026-05-12T15:00:03.000Z", 3),
      ],
    });
    expect(next.events.map((e) => e.id)).toEqual(["e4", "e3", "e2", "e1"]);
  });

  it("matches the general merge when the retained events are not already ordered", () => {
    const retained = [
      event("e1", "user.message", "2026-05-12T15:00:01.000Z", 1),
      event("e3", "command.completed", "2026-05-12T15:00:03.000Z", 3),
      event("e2", "command.started", "2026-05-12T15:00:02.000Z", 2),
    ];
    const delta = { events: [event("e4", "command.completed", "2026-05-12T15:00:04.000Z", 4)] };
    // The ordered array takes the splice; the scrambled one falls back to the
    // Map-and-sort. Both must land on the same list.
    const spliced = mergeDashboardDelta(
      { ...emptySnapshot, events: [retained[1], retained[2], retained[0]] },
      delta,
    );
    const sorted = mergeDashboardDelta({ ...emptySnapshot, events: retained }, delta);
    expect(spliced.events.map((e) => e.id)).toEqual(sorted.events.map((e) => e.id));
    expect(sorted.events.map((e) => e.id)).toEqual(["e4", "e3", "e2", "e1"]);
  });

  it("replaces rather than duplicates an id that comes back on a higher row cursor", () => {
    // The subagent trace importer deletes and re-imports rows, so a known id
    // can reappear above everything retained. Splicing it on would show the
    // row twice.
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        event("e2", "command.completed", "2026-05-12T15:00:02.000Z", 2),
        event("e1", "user.message", "2026-05-12T15:00:01.000Z", 1),
      ],
    };
    const next = mergeDashboardDelta(base, {
      events: [event("e2", "command.completed", "2026-05-12T15:00:09.000Z", 9)],
    });
    expect(next.events.map((e) => e.id)).toEqual(["e2", "e1"]);
    expect(next.events[0]?.rowCursor).toBe(9);
  });

  it("sorts a delta that lands below the retained head into place", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [
        event("e3", "command.completed", "2026-05-12T15:00:03.000Z", 3),
        event("e1", "user.message", "2026-05-12T15:00:01.000Z", 1),
      ],
    };
    const next = mergeDashboardDelta(base, {
      events: [event("e2", "command.started", "2026-05-12T15:00:02.000Z", 2)],
    });
    expect(next.events.map((e) => e.id)).toEqual(["e3", "e2", "e1"]);
  });

  it("falls back to the general merge for events that carry no row cursor", () => {
    const base: DashboardSnapshot = {
      ...emptySnapshot,
      events: [event("e1", "user.message", "2026-05-12T15:00:01.000Z")],
    };
    const next = mergeDashboardDelta(base, {
      events: [event("e2", "command.started", "2026-05-12T15:00:02.000Z", 2)],
    });
    expect(next.events.map((e) => e.id)).toEqual(["e2", "e1"]);
  });
});
