import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { attachmentProtocolUrl } from "../../shared/attachmentProtocol.js";
import type { PendingMessage, RawProviderOutput, TimelineEvent } from "../../shared/types.js";
import { SessionConversation } from "./SessionConversation.js";
import { clearRendererLog, rendererLogSnapshot } from "../lib/rendererLogRing.js";
import { resetToastForTests, toastSnapshot } from "../state/toast.js";
import { startedAgentName } from "../../test/agentRowName.js";
import {
  baseSession,
  cursorAssistantPayload,
  event,
  project,
  renderConversation,
  rerenderConversation,
  reviewStub,
  workspace,
  STARTED_TURN,
} from "../../test/sessionConversationTestHarness.js";

function streamingBubbles(): HTMLElement[] {
  return screen
    .queryAllByTestId("streaming-markdown")
    .filter((body) => body.classList.contains("markdown-streaming"));
}

function userBubbleFor(element: HTMLElement): HTMLElement {
  const bubble = screen
    .getAllByRole("article")
    .filter((article) => article.contains(element))
    .at(-1);
  if (!bubble) throw new Error("no chat bubble around the element");
  return bubble;
}

function userMessageGroupFor(element: HTMLElement): HTMLElement {
  const group = screen
    .getAllByTestId("user-message-group")
    .find((candidate) => candidate.contains(element));
  if (!group) throw new Error("no user message group around the element");
  return group;
}

describe("SessionConversation — streaming & composer", () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    resetToastForTests();
  });
  it("hangs the restore flag on the scroller so a reopened transcript does not replay its entrance animations", async () => {
    // The class and the attribute are the CSS contract itself
    // (chat-conversation.css zeroes the entrance animations under
    // `[data-restoring="true"]`), so this asserts them directly.
    renderConversation(baseSession());
    const scroller = screen.getByTestId("conversation-scroll");

    expect(scroller).toHaveAttribute("data-restoring", "true");
    await waitFor(() => expect(scroller).not.toHaveAttribute("data-restoring"));
  });

  it.each([
    {
      label: "completed Grok narration",
      provider: "grok" as const,
      buildEvents: (first: string, second: string) => [
        event("c2", "command.started", "Read", "2026-09-05T13:12:20.000Z", {
          id: "c2",
          name: "Read",
          input: { file_path: "localize.md" },
        }),
        event("m2", "message.completed", second, "2026-09-05T13:12:20.000Z"),
        event("c1-end", "command.completed", "Read", "2026-09-05T13:12:16.000Z", {
          id: "c1",
          content: "",
        }),
        event("c1", "command.started", "Read", "2026-09-05T13:12:15.000Z", {
          id: "c1",
          name: "Read",
          input: { file_path: "debug.md" },
        }),
        event("m1", "message.completed", first, "2026-09-05T13:12:15.000Z"),
        event("u1", "user.message", "debug the drop", "2026-09-05T13:12:05.000Z"),
      ],
    },
    {
      // Cursor CLI uses the same chat typewriter. Its live groups are folded
      // from cumulative `message.delta` snapshots split at tools, not from
      // `message.completed`, but they are still `streaming` on remount.
      label: "Cursor cumulative deltas",
      provider: "cursor" as const,
      buildEvents: (first: string, second: string) => [
        event("c2", "command.started", "Read", "2026-09-05T13:12:20.000Z", {
          id: "c2",
          name: "Read",
          input: { file_path: "localize.md" },
        }),
        event(
          "a2",
          "message.delta",
          second,
          "2026-09-05T13:12:20.000Z",
          cursorAssistantPayload(`${first} ${second}`),
        ),
        event("c1-end", "command.completed", "Read", "2026-09-05T13:12:16.000Z", {
          id: "c1",
          content: "",
        }),
        event("c1", "command.started", "Read", "2026-09-05T13:12:15.000Z", {
          id: "c1",
          name: "Read",
          input: { file_path: "debug.md" },
        }),
        event(
          "a1",
          "message.delta",
          first,
          "2026-09-05T13:12:15.000Z",
          cursorAssistantPayload(first),
        ),
        event("u1", "user.message", "debug the drop", "2026-09-05T13:12:05.000Z"),
      ],
    },
  ])(
    "does not retype already-arrived $label when a live turn is reopened",
    ({ provider, buildEvents }) => {
      // Switching sessions remounts the pane: without the restore flag those
      // finished bubbles would all type out from nothing at once.
      const first =
        "I'll start by reading the debug workflow and locating the composer drag-and-drop path, especially the new-chat composer.";
      const second =
        "The drop path looks split between the composer and a workspace overlay. I'll read the debug localization notes and the composer/launch handlers next.";
      renderConversation(baseSession({ provider, state: "running" }), buildEvents(first, second));

      expect(screen.getByText(first)).toBeInTheDocument();
      expect(screen.getByText(second)).toBeInTheDocument();
    },
  );

  it.each([
    { label: "completed Grok narration", provider: "grok" as const },
    { label: "Cursor cumulative deltas", provider: "cursor" as const },
  ])("does not retype $label that backfills after the pane has mounted", ({ provider }) => {
    // The real reopen path, which the case above never exercised: an
    // unselected session is unsubscribed and receives no events, so the pane
    // mounts on a stale transcript and the whole backlog arrives from
    // `loadSessionEvents` some round trips later. Timing the restore window
    // from mount let it expire first, and every group then started its
    // typewriter at zero characters on the same tick.
    const first =
      "I'll start by reading the debug workflow and locating the composer drag-and-drop path, especially the new-chat composer.";
    const second =
      "The drop path looks split between the composer and a workspace overlay. I'll read the debug localization notes and the composer/launch handlers next.";
    const events = [
      event("c2", "command.started", "Read", "2026-09-05T13:12:20.000Z", {
        id: "c2",
        name: "Read",
        input: { file_path: "localize.md" },
      }),
      event("m2", "message.completed", second, "2026-09-05T13:12:20.000Z"),
      event("c1-end", "command.completed", "Read", "2026-09-05T13:12:16.000Z", {
        id: "c1",
        content: "",
      }),
      event("c1", "command.started", "Read", "2026-09-05T13:12:15.000Z", {
        id: "c1",
        name: "Read",
        input: { file_path: "debug.md" },
      }),
      event("m1", "message.completed", first, "2026-09-05T13:12:15.000Z"),
      event("u1", "user.message", "debug the drop", "2026-09-05T13:12:05.000Z"),
    ];
    const session = baseSession({ provider, state: "running" });
    vi.useFakeTimers();
    const { rerender } = renderConversation(session, [], { eventsBackfilled: false });

    // Longer than RESTORE_MS: a mount-anchored window is long gone by now.
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    rerenderConversation(rerender, session, events, { eventsBackfilled: true });

    expect(screen.getByText(first)).toBeInTheDocument();
    expect(screen.getByText(second)).toBeInTheDocument();
  });

  it("keeps the user's own pick when the session prop changes but id stays the same", () => {
    const v1 = baseSession({
      modelLabel: "GPT-5.6 Terra",
      modelId: "gpt-5.6-terra",
      reasoningEffort: "medium",
    });
    const { rerender } = renderConversation(v1);

    fireEvent.click(screen.getByRole("button", { name: "Chat model" }));
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Chat model" })).getByRole("button", {
        name: "GPT-6.2 Sol",
      }),
    );
    expect(screen.getByRole("button", { name: "Chat model" }).textContent).toContain("GPT-6.2 Sol");

    // Parent rebuilds the SessionSummary object on every dashboard delta. A new
    // object reference with the same id, even one carrying a server-side model
    // swap, must NOT clobber a pick the user made for this chat.
    const v2 = baseSession({
      modelLabel: "Haiku 5.5",
      modelId: "claude-haiku-5-5",
      reasoningEffort: undefined,
    });
    rerender(
      <SessionConversation
        events={[]}
        isLogOpen={false}
        onSendSessionInput={vi.fn().mockResolvedValue(undefined)}
        onTerminateSession={vi.fn().mockResolvedValue(undefined)}
        onClearSession={vi.fn().mockResolvedValue(undefined)}
        onToggleLog={vi.fn()}
        project={project}
        rawOutputs={[]}
        review={reviewStub()}
        session={v2}
        workspace={workspace}
      />,
    );

    expect(screen.getByRole("button", { name: "Chat model" }).textContent).toContain("GPT-6.2 Sol");
    window.localStorage.removeItem("argmax.sessionModel.session-a");
  });

  it("does reset the model picker when session.id changes (different session selected)", () => {
    const original = baseSession({
      id: "session-a",
      modelLabel: "GPT-5.6 Terra",
      modelId: "gpt-5.6-terra",
      reasoningEffort: "medium",
    });
    const { rerender } = renderConversation(original);
    expect(screen.getByRole("button", { name: "Chat model" }).textContent).toContain(
      "GPT-5.6 Terra",
    );

    const switched = baseSession({
      id: "session-b",
      provider: "claude",
      modelLabel: "Haiku 5.5",
      modelId: "claude-haiku-5-5",
      reasoningEffort: undefined,
    });
    rerender(
      <SessionConversation
        events={[]}
        isLogOpen={false}
        onSendSessionInput={vi.fn().mockResolvedValue(undefined)}
        onTerminateSession={vi.fn().mockResolvedValue(undefined)}
        onClearSession={vi.fn().mockResolvedValue(undefined)}
        onToggleLog={vi.fn()}
        project={project}
        rawOutputs={[]}
        review={reviewStub()}
        session={switched}
        workspace={workspace}
      />,
    );

    const pickerAfter = screen.getByRole("button", { name: "Chat model" });
    expect(pickerAfter.textContent).toContain("Haiku 5.5");
  });

  it("keeps the branch accessible without diff counts in the compact composer", () => {
    renderConversation(baseSession(), [], {
      review: reviewStub({
        files: [
          { path: "src/a.ts", status: "modified", additions: 10, deletions: 1, staged: false },
        ],
      }),
    });

    const trigger = screen.getByRole("button", { name: /^Workspace context:/ });
    expect(trigger).toHaveAccessibleName(/argmax\/dashboard/);
    expect(trigger).not.toHaveAccessibleName(/file changed/);
    expect(trigger).not.toHaveAttribute("data-dirty");

    const group = screen.getByTestId("composer-chips-context-group");
    expect(group).toContainElement(trigger);
    expect(group).not.toHaveAttribute("data-compact-open");
    fireEvent.click(trigger);
    expect(group).toHaveAttribute("data-compact-open", "true");
  });

  it("hides the context indicator by default and shows it when enabled", () => {
    const session = baseSession({ contextTokens: 10_000, contextWindow: 100_000 });
    renderConversation(session);

    expect(screen.queryByRole("button", { name: /Context window/ })).toBeNull();

    cleanup();
    renderConversation(session, [], { contextIndicatorEnabled: true });
    expect(
      screen.getByRole("button", { name: "Context window 10% full — 10,000 of 100,000 tokens" }),
    ).toBeInTheDocument();
  });

  it.each([false, true])("omits the composer diff when review is open=%s", (isPanelOpen) => {
    renderConversation(baseSession(), [], {
      review: reviewStub({
        files: [
          { path: "src/a.ts", status: "modified", additions: 800, deletions: 64, staged: false },
        ],
        isPanelOpen,
        mode: "changes",
      }),
    });

    const context = screen.getByTestId("composer-chips-context-group");
    expect(context).not.toHaveTextContent(/800|64/);
    expect(screen.queryByRole("button", { name: /Open changed files in review/ })).toBeNull();
  });

  it("renders repeated Cursor assistant snapshots once while streaming", () => {
    const text = "Reading the repo's key documentation and structure.";
    renderConversation(baseSession({ provider: "cursor", state: "running" }), [
      event("e2", "message.delta", text, "2026-05-12T15:00:01.000Z", cursorAssistantPayload(text)),
      event("e1", "message.delta", text, "2026-05-12T15:00:00.000Z", cursorAssistantPayload(text)),
      event("u1", "user.message", "summarize this repo", "2026-05-12T15:00:00.000Z"),
    ]);

    expect(screen.getAllByText(text)).toHaveLength(1);
  });

  it("marks an in-flight assistant bubble with .markdown-streaming while deltas arrive", () => {
    renderConversation(baseSession({ state: "running" }), [
      event("u1", "user.message", "scan repo", "2026-05-12T15:00:00.000Z"),
      event("d1", "message.delta", "1. First\n2. Second", "2026-05-12T15:00:01.000Z"),
    ]);

    expect(streamingBubbles().length).toBeGreaterThan(0);
    // No blinking-caret DOM element — token-by-token text is the streaming indicator.
    // oxlint-disable-next-line argmax/no-node-access -- the caret is a bare decorative element with no role or text, so only a class query can prove it is absent
    expect(document.querySelectorAll(".streaming-caret")).toHaveLength(0);
  });

  it("does not replay stored delta-only answers when a cancelled session is reopened", () => {
    const text = [
      "Here are 100 items you can buy in a store:",
      "1. Milk 2. Eggs 3. Bread 4. Butter 5. Cheese 6. Yogurt",
      "7. Bananas 8. Apples 9. Oranges 10. Potatoes 11. Onions",
    ].join(" ");
    renderConversation(baseSession({ state: "cancelled" }), [
      event(
        "u1",
        "user.message",
        "list 100 items you can buy in a store",
        "2026-05-12T15:00:00.000Z",
      ),
      event("d1", "message.delta", text, "2026-05-12T15:00:01.000Z"),
    ]);

    expect(streamingBubbles()).toHaveLength(0);
    expect(screen.getByText(/Here are 100 items/)).toBeInTheDocument();
    expect(screen.getByText(/11\. Onions/)).toBeInTheDocument();
  });

  it("renders settled Steps thinking as a collapsed Thought block beside the answer", () => {
    const thinking = "The user is asking me to read files.\n\nLet me start with the README.";
    const answer = "Here's the repo overview.";

    renderConversation(
      baseSession({ state: "complete" }),
      [
        event("u1", "user.message", "what is this repo", "2026-05-12T15:00:00.000Z"),
        // Extended-thinking is surfaced by the normalizer as a message.delta
        // with payload.thinking === true.
        event("t1", "message.delta", thinking, "2026-05-12T15:00:01.000Z", { thinking: true }),
        event("m1", "message.completed", answer, "2026-05-12T15:00:02.000Z"),
      ],
      { thinkingDisplay: "preview" },
    );

    // The Thought disclosure survives the turn's completion (not pruned), and
    // the answer renders normally alongside it. Done → collapsed, "Thought".
    const toggle = screen.getByRole("button", { name: "Thought" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle.textContent).toContain("Thought");
    expect(screen.getByText(answer)).toBeTruthy();
    expect(screen.queryByLabelText("Thinking preview")).not.toBeInTheDocument();
    // Collapsed by default: only the first line rides along in the header, the
    // rest of the reasoning waits for the disclosure.
    expect(within(toggle).getByText("The user is asking me to read files.")).toBeInTheDocument();
    expect(screen.queryByText("Let me start with the README.")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Let me start with the README.")).toBeTruthy();
  });

  it("labels a finished thought with its duration when the fragments span seconds", () => {
    renderConversation(baseSession({ state: "complete" }), [
      event("u1", "user.message", "what is this repo", "2026-05-12T15:00:00.000Z"),
      event("t1", "message.delta", "First look.", "2026-05-12T15:00:01.000Z", { thinking: true }),
      event("t2", "message.delta", " Still looking.", "2026-05-12T15:00:06.000Z", {
        thinking: true,
      }),
      event("m1", "message.completed", "Here's the repo overview.", "2026-05-12T15:00:07.000Z"),
    ]);

    expect(screen.getByRole("button", { name: "Thought 5s" })).toBeInTheDocument();
  });

  it("keeps labelled Detailed thoughts through a new turn and switches back to Compact", () => {
    const thinking = "Weighing both designs before I answer.";
    const session = baseSession({ state: "running" });
    const events = [
      event("u1", "user.message", "explore the repo", "2026-05-12T15:00:00.000Z"),
      event("t1", "message.delta", thinking, "2026-05-12T15:00:01.000Z", { thinking: true }),
    ];
    const options = {
      thinkingDisplay: "inline" as const,
      defaultToolCallsDisplay: "collapsed" as const,
      defaultToolCallGroupsExpanded: false,
    };
    const { rerender } = renderConversation(session, events, options);
    expect(screen.getByText(thinking)).toBeInTheDocument();
    expect(screen.getByText("Thinking")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Thinking" })).not.toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Thinking" })).not.toBeInTheDocument();

    const history = [
      ...events,
      event("a1", "message.completed", "Here we go", "2026-05-12T15:00:02.000Z"),
      event("u2", "user.message", "continue", "2026-05-12T15:00:03.000Z"),
    ];
    rerenderConversation(rerender, session, history, options);
    expect(screen.getByText(thinking)).toBeInTheDocument();
    expect(screen.getByText("Thought")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Thought" })).not.toBeInTheDocument();

    rerenderConversation(rerender, session, history, { ...options, thinkingDisplay: "collapsed" });
    expect(screen.queryByRole("button", { name: "Thought" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Worked/ }));
    const folded = screen.getByRole("button", { name: "Thought" });
    expect(folded).toHaveAttribute("aria-expanded", "false");
    // Folded to its header: the one-line excerpt is all that remains.
    expect(screen.getAllByText(thinking)).toHaveLength(1);
    expect(within(folded).getByText(thinking)).toBeInTheDocument();

    rerenderConversation(rerender, session, history, options);
    expect(screen.getByText(thinking)).toBeInTheDocument();
  });

  // A tool boundary flushes a fresh thinking group, so a model that reasons
  // between calls without narrating holds one per call. A Gemini turn through
  // Cursor produced 272 reasoning bursts. Steps previews only the current
  // one and keeps every superseded burst folded.
  it("previews only Cursor's newest reasoning burst and keeps a manual expansion through completion", () => {
    const earlier = "First I should look at the normalizer.";
    const newest = ["**Full analysis start**", "x".repeat(620), "Newest conclusion"].join("\n\n");
    const session = baseSession({ provider: "cursor", state: "running" });
    const events = [
      event("u1", "user.message", "explore the repo", "2026-05-12T15:00:00.000Z"),
      event("t1", "message.delta", earlier, "2026-05-12T15:00:01.000Z", { thinking: true }),
      event("c1", "command.started", "Bash", "2026-05-12T15:00:02.000Z", {
        type: "tool_use",
        tool_use_id: "tu_grep",
        input: { command: "grep -rn thinking" },
      }),
      event("c1-end", "command.completed", "Bash", "2026-05-12T15:00:03.000Z", {
        tool_use_id: "tu_grep",
        content: "cursor.rs:24",
      }),
      event("t2", "message.delta", newest, "2026-05-12T15:00:04.000Z", { thinking: true }),
    ];
    const options = {
      thinkingDisplay: "preview" as const,
      defaultToolCallsDisplay: "collapsed" as const,
      defaultToolCallGroupsExpanded: false,
    };

    const { rerender } = renderConversation(session, events, options);

    const live = screen.getAllByRole("button", { name: "Thinking" });
    expect(live).toHaveLength(1);
    expect(live[0]).toHaveAttribute("aria-expanded", "false");
    const preview = screen.getByLabelText("Thinking preview");
    expect(preview.textContent).toBe(`…${newest.slice(-600)}`);
    expect(preview).not.toHaveTextContent("Full analysis start");
    // The superseded burst settles to a collapsed "Thought" header, so its body
    // is out of the transcript rather than stacked above the live one.
    const settled = screen.getByRole("button", { name: /^Thought/ });
    expect(settled).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByText(earlier)).toHaveLength(1);
    expect(within(settled).getByText(earlier)).toBeInTheDocument();

    fireEvent.click(live[0]);
    expect(live[0]).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByLabelText("Thinking preview")).not.toBeInTheDocument();
    expect(screen.getByText("Full analysis start").tagName).toBe("STRONG");
    expect(screen.getByText("Newest conclusion")).toBeInTheDocument();

    rerenderConversation(
      rerender,
      session,
      [
        ...events,
        event("m1", "message.completed", "Here is the answer.", "2026-05-12T15:00:05.000Z"),
      ],
      options,
    );

    expect(screen.getAllByRole("button", { name: "Thought" })).toHaveLength(2);
    expect(
      screen
        .getAllByRole("button", { name: "Thought" })
        .map((button) => button.getAttribute("aria-expanded")),
    ).toEqual(["false", "true"]);
    expect(screen.getByText("Full analysis start")).toBeInTheDocument();
    expect(screen.getByText("Here is the answer.")).toBeInTheDocument();
  });

  // Reasoning is normalized as a `message.delta` (`thinking: true`). Reasoning
  // that follows an answer and a tool is the newest thing the turn produced, so
  // it owns the beat: the live Thought (Minimal) or the activity line holding
  // it (Compact) says the agent is working, and the generic line stays down.
  // Before, any earlier answer text made it history and a running Codex turn
  // could sit behind the generic cue with its reasoning filed away.
  it.each([
    { label: "compact", display: "collapsed" as const, thinkingDisplay: "collapsed" as const },
    { label: "minimal", display: "single-line" as const, thinkingDisplay: "collapsed" as const },
  ])(
    "gives the beat to reasoning that continues after an answer ($label)",
    ({ display, thinkingDisplay, label }) => {
      vi.useFakeTimers();
      // The cue's waits count from the newest event, so a pane that watches it
      // land has its clock sitting on that event's timestamp.
      vi.setSystemTime(new Date("2026-05-12T15:00:05.000Z"));
      renderConversation(
        baseSession({ provider: "codex", state: "running" }),
        [
          event("t2", "message.delta", "**Planning the next edit**", "2026-05-12T15:00:05.000Z", {
            thinking: true,
          }),
          event("c1-end", "command.completed", "Bash", "2026-05-12T15:00:04.000Z", {
            tool_use_id: "tu_git",
            content: "main",
          }),
          event("c1", "command.started", "Bash", "2026-05-12T15:00:03.000Z", {
            type: "tool_use",
            id: "tu_git",
            name: "Bash",
            input: { command: "git status --short" },
          }),
          event(
            "m1",
            "message.completed",
            "Agreed, I'll rework the board.",
            "2026-05-12T15:00:02.000Z",
          ),
          event("t1", "message.delta", "**Weighing the lanes**", "2026-05-12T15:00:01.000Z", {
            thinking: true,
          }),
          event("u1", "user.message", "reorder the lanes", "2026-05-12T15:00:00.000Z"),
        ],
        { defaultToolCallsDisplay: display, thinkingDisplay },
      );

      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.queryByRole("article", { name: "Thinking" })).not.toBeInTheDocument();
      if (label === "minimal") {
        expect(screen.getByRole("button", { name: "Thinking" })).toHaveAttribute(
          "aria-expanded",
          "false",
        );
      } else {
        // Compact folds the thought into the run it ends; that line carries the beat.
        expect(screen.getByRole("button", { name: /^Ran a command/ })).toHaveAttribute(
          "aria-busy",
          "true",
        );
      }
    },
  );

  it.each([
    { label: "compact", display: "collapsed" as const, thinkingDisplay: "collapsed" as const },
    { label: "steps", display: "collapsed" as const, thinkingDisplay: "preview" as const },
    { label: "minimal", display: "single-line" as const, thinkingDisplay: "collapsed" as const },
  ])(
    "leaves the pre-answer beat to the live Thought block alone ($label)",
    ({ display, thinkingDisplay, label }) => {
      vi.useFakeTimers();
      renderConversation(
        baseSession({ provider: "codex", state: "running" }),
        [
          event("t1", "message.delta", "**Mapping the renderer**", "2026-05-12T15:00:01.000Z", {
            thinking: true,
          }),
          event("u1", "user.message", "map the renderer", "2026-05-12T15:00:00.000Z"),
        ],
        { defaultToolCallsDisplay: display, thinkingDisplay },
      );

      act(() => {
        vi.advanceTimersByTime(3000);
      });

      // Compact keeps the live activity disclosure collapsed, Steps shows a
      // capped preview behind a closed disclosure, and Minimal names the live
      // thought without spelling it out.
      if (label === "compact") {
        expect(screen.getByRole("button", { name: "Thinking" })).toHaveAttribute(
          "aria-expanded",
          "false",
        );
      } else if (label === "steps") {
        expect(screen.getByRole("button", { name: "Thinking" })).toHaveAttribute(
          "aria-expanded",
          "false",
        );
        expect(screen.getByLabelText("Thinking preview")).toHaveTextContent(
          "**Mapping the renderer**",
        );
      } else {
        expect(screen.getByRole("button", { name: "Thinking" })).toHaveAttribute(
          "aria-expanded",
          "false",
        );
      }
      expect(screen.queryByRole("article", { name: "Thinking" })).not.toBeInTheDocument();
    },
  );

  it("renders a Thought block collapsed when the answer is already there on mount", () => {
    renderConversation(baseSession({ state: "running" }), [
      event("u1", "user.message", "explore the repo", "2026-05-12T15:00:00.000Z"),
      event("t1", "message.delta", "Reasoning about it.", "2026-05-12T15:00:01.000Z", {
        thinking: true,
      }),
      // Answer text already present → the block never opened itself here, so
      // there is nothing to hold open: it follows the saved default.
      event("a1", "message.delta", "Here we go", "2026-05-12T15:00:02.000Z"),
    ]);

    const toggle = screen.getByRole("button", { name: "Thought" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle.textContent).toContain("Thought");
    expect(screen.getByText("Here we go")).toBeTruthy();
  });

  it("holds an open Thought block open when the answer starts, and folds it on the next turn", () => {
    const thinking = "Weighing both designs before I answer.";
    const session = baseSession({ state: "running" });
    const events = [
      event("u1", "user.message", "explore the repo", "2026-05-12T15:00:00.000Z"),
      event("t1", "message.delta", thinking, "2026-05-12T15:00:01.000Z", { thinking: true }),
    ];
    const renderWith = (timeline: TimelineEvent[]): ReactElement => (
      <SessionConversation
        events={timeline}
        isLogOpen={false}
        onSendSessionInput={vi.fn().mockResolvedValue(undefined)}
        onTerminateSession={vi.fn().mockResolvedValue(undefined)}
        onClearSession={vi.fn().mockResolvedValue(undefined)}
        onToggleLog={vi.fn()}
        project={project}
        rawOutputs={[]}
        review={reviewStub()}
        session={session}
        workspace={workspace}
      />
    );
    const { rerender } = renderConversation(session, events);
    expect(screen.getByRole("button", { name: "Thinking" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    // The answer starts arriving. The label settles to "Thought", but folding
    // the body away here would take its whole height out of the transcript at
    // the exact moment the agent starts writing. A reader pinned to the
    // bottom gets pulled up by that much.
    const answering = [
      ...events,
      event("a1", "message.delta", "Here we go", "2026-05-12T15:00:02.000Z"),
    ];
    rerender(renderWith(answering));

    const settled = screen.getByRole("button", { name: "Thought" });
    expect(settled).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(thinking)).toBeTruthy();

    // A newer turn takes over: now the reasoning folds, above a viewport full
    // of the answer it belongs to.
    rerender(
      renderWith([
        ...answering,
        event("u2", "user.message", "now ship it", "2026-05-12T15:00:03.000Z"),
      ]),
    );

    const folded = screen.getByRole("button", { name: "Thought" });
    expect(folded).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByText(thinking)).toHaveLength(1);
    expect(within(folded).getByText(thinking)).toBeInTheDocument();
  });

  it("keeps inline thoughts visible when Detailed tool activity is folded", () => {
    const thinking = "Mapping the modules before I touch anything.";
    renderConversation(
      baseSession({ state: "complete" }),
      [
        event("u1", "user.message", "explore", "2026-05-12T15:00:00.000Z"),
        event("t1", "message.delta", thinking, "2026-05-12T15:00:01.000Z", { thinking: true }),
        event("c1", "command.started", "Read", "2026-05-12T15:00:02.000Z", {
          id: "c1",
          name: "Read",
          input: { file_path: "architecture.md" },
        }),
        event("c1-end", "command.completed", "Read", "2026-05-12T15:00:03.000Z", {
          id: "c1",
          content: "",
        }),
        event("m1", "message.completed", "Done.", "2026-05-12T15:00:04.000Z"),
      ],
      {
        thinkingDisplay: "inline",
        defaultToolCallsDisplay: "expanded",
        defaultToolCallGroupsExpanded: true,
      },
    );

    expect(screen.queryByRole("button", { name: "Thought" })).not.toBeInTheDocument();
    expect(screen.getByText("Thought")).toBeInTheDocument();
    expect(screen.getByText(thinking)).toBeTruthy();

    // Inline thoughts are transcript prose, independent of tool disclosure.
    fireEvent.click(screen.getByRole("button", { name: /Worked/ }));

    expect(screen.queryByRole("button", { name: "Thought" })).not.toBeInTheDocument();
    expect(screen.getByText("Thought")).toBeInTheDocument();
    expect(screen.getByText(thinking)).toBeInTheDocument();
  });

  it("opens the work summary without automatically expanding the Thought block", () => {
    const thinking = "Checking the IPC layer first.";
    renderConversation(
      baseSession({ state: "complete" }),
      [
        event("u1", "user.message", "explore", "2026-05-12T15:00:00.000Z"),
        event("t1", "message.delta", thinking, "2026-05-12T15:00:01.000Z", { thinking: true }),
        event("c1", "command.started", "Read", "2026-05-12T15:00:02.000Z", {
          id: "c1",
          name: "Read",
          input: { file_path: "ipc.md" },
        }),
        event("c1-end", "command.completed", "Read", "2026-05-12T15:00:03.000Z", {
          id: "c1",
          content: "",
        }),
        event("m1", "message.completed", "Done.", "2026-05-12T15:00:04.000Z"),
      ],
      {
        thinkingDisplay: "collapsed",
        defaultToolCallsDisplay: "collapsed",
        defaultToolCallGroupsExpanded: false,
      },
    );

    expect(screen.queryByText(thinking)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Worked/ }));
    const activity = screen.getByRole("button", { name: "Read a file" });
    expect(activity).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(activity);
    expect(activity).toHaveAttribute("aria-expanded", "true");
    const detailsId = activity.getAttribute("aria-controls");
    expect(detailsId).toBeTruthy();
    const details = screen
      .queryAllByTestId("tool-call-group-body")
      .find((body) => body.id === detailsId);
    expect(details).toBeDefined();
    if (details) {
      const thought = within(details).getByRole("button", { name: "Thought" });
      expect(thought).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(thought);
    }
    expect(screen.getByText(thinking)).toBeTruthy();
  });

  it("accumulates streamed text_delta fragments into a single bubble", () => {
    // Token streaming: many small message.delta fragments fold into one bubble.
    renderConversation(baseSession({ state: "running" }), [
      event("u1", "user.message", "hi", "2026-05-12T15:00:00.000Z"),
      event("d1", "message.delta", "Hel", "2026-05-12T15:00:01.000Z"),
      event("d2", "message.delta", "lo ", "2026-05-12T15:00:02.000Z"),
      event("d3", "message.delta", "world", "2026-05-12T15:00:03.000Z"),
    ]);

    expect(screen.getAllByText("Hello world")).toHaveLength(1);
  });

  it("renders stderr error events as a log block, not assistant prose", () => {
    const log =
      '2026-09-01T07:21:37.004170Z ERROR codex_core::session: stream disconnected session_id="abc"';
    renderConversation(baseSession({ state: "complete" }), [
      event("u1", "user.message", "hi", "2026-05-12T15:00:00.000Z"),
      event("m1", "message.completed", "Ready for review.", "2026-05-12T15:00:01.000Z"),
      event("e1", "error", log, "2026-05-12T15:00:02.000Z"),
      event(
        "e2",
        "error",
        log.replace("004170", "017965").replace("abc", "def"),
        "2026-05-12T15:00:03.000Z",
      ),
    ]);

    expect(screen.getByText("Ready for review.")).toBeInTheDocument();
    const block = screen.getByRole("status", { name: "Error" });
    expect(block).toBeInTheDocument();
    expect(block.textContent).toContain("stream disconnected");
    expect(block.textContent).toContain('session_id="abc"');
    expect(block.textContent).toContain('session_id="def"');
  });

  it("does not render MCP HTTP client teardown tracing as an Error block", () => {
    const log =
      '2026-09-01T07:21:37.004170Z ERROR rmcp::transport::streamable_http_client: fail to delete session: invalid_refresh_token session_id="abc"';
    renderConversation(baseSession({ state: "complete" }), [
      event("u1", "user.message", "hi", "2026-05-12T15:00:00.000Z"),
      event("m1", "message.completed", "Ready for review.", "2026-05-12T15:00:01.000Z"),
      event("e1", "error", log, "2026-05-12T15:00:02.000Z"),
      event("d1", "message.delta", log, "2026-05-12T15:00:03.000Z"),
    ]);

    expect(screen.getByText("Ready for review.")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Error" })).not.toBeInTheDocument();
    expect(screen.queryByText(/invalid_refresh_token/)).not.toBeInTheDocument();
  });

  it("does not render cancelled custom-tool bookkeeping as an Error block", () => {
    const log =
      "2026-09-01T08:17:32.875356Z ERROR codex_core::util: Custom tool call output is missing for call id: call_BGd71K6CkePKfLZku6sYyP7q";
    renderConversation(baseSession({ state: "complete" }), [
      event("u1", "user.message", "hi", "2026-05-12T15:00:00.000Z"),
      event("m1", "message.completed", "Ready for review.", "2026-05-12T15:00:01.000Z"),
      event("e1", "error", log, "2026-05-12T15:00:02.000Z"),
      event("d1", "message.delta", log, "2026-05-12T15:00:03.000Z"),
    ]);

    expect(screen.getByText("Ready for review.")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Error" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Custom tool call output is missing/)).not.toBeInTheDocument();
  });

  it("does not render Codex apply_patch tracing that leaked onto stdout", () => {
    const header =
      "2026-09-01T09:08:10.411255Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in run_two_model_serving.py:";
    renderConversation(baseSession({ provider: "codex", state: "complete" }), [
      event("u1", "user.message", "hi", "2026-09-01T09:01:00.000Z"),
      event(
        "m1",
        "message.completed",
        "The preregistration is now written before any candidate scores.",
        "2026-09-01T09:06:31.000Z",
      ),
      event("d1", "message.delta", header, "2026-09-01T09:08:10.411Z", { stream: "stdout" }),
      event("d2", "message.delta", "point = points[tau]", "2026-09-01T09:08:10.411Z", {
        stream: "stdout",
      }),
      event("c1", "command.started", "Bash", "2026-09-01T09:09:06.000Z", {
        id: "c1",
        name: "Bash",
      }),
      event(
        "m2",
        "message.completed",
        "The preregistered runner and focused tests are ready.",
        "2026-09-01T09:09:16.000Z",
      ),
    ]);

    expect(
      screen.getByText("The preregistration is now written before any candidate scores."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The preregistered runner and focused tests are ready."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Error" })).not.toBeInTheDocument();
    expect(screen.queryByText(/apply_patch/)).not.toBeInTheDocument();
    expect(screen.queryByText(/point = points\[tau\]/)).not.toBeInTheDocument();
  });

  it("does not duplicate the answer when message.completed lands after streamed fragments", () => {
    // `events` arrives newest-first (as mergeDashboardDelta sorts it); the
    // supersede filter drops the streamed deltas once the completion lands.
    renderConversation(baseSession({ state: "complete" }), [
      event("m1", "message.completed", "Hello world", "2026-05-12T15:00:04.000Z"),
      event("d3", "message.delta", "world", "2026-05-12T15:00:03.000Z"),
      event("d2", "message.delta", "lo ", "2026-05-12T15:00:02.000Z"),
      event("d1", "message.delta", "Hel", "2026-05-12T15:00:01.000Z"),
      event("u1", "user.message", "hi", "2026-05-12T15:00:00.000Z"),
    ]);

    // The streamed deltas are superseded by the completion → exactly one bubble.
    expect(screen.getAllByText("Hello world")).toHaveLength(1);
  });

  it("does not repeat cumulative Cursor narration after a tool split while running", () => {
    const cursorPayload = (text: string, timestampMs: number): Record<string, unknown> => ({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text }] },
      timestamp_ms: timestampMs,
    });
    renderConversation(baseSession({ provider: "cursor", state: "running" }), [
      event(
        "a2",
        "message.delta",
        " Block B.",
        "2026-05-12T15:00:05.000Z",
        cursorPayload("Block A. Block B.", 2),
      ),
      event("c1", "command.started", "Read", "2026-05-12T15:00:03.000Z", {
        id: "c1",
        name: "Read",
        input: { file_path: "architecture.md" },
      }),
      event(
        "a1",
        "message.delta",
        "Block A.",
        "2026-05-12T15:00:01.000Z",
        cursorPayload("Block A.", 1),
      ),
      event("u1", "user.message", "summarize", "2026-05-12T15:00:00.000Z"),
    ]);

    const text = screen.getByLabelText("Conversation messages").textContent ?? "";
    expect(text.match(/Block A\./g)?.length ?? 0).toBe(1);
    expect(text).toContain("Block B.");
  });

  it("keeps Cursor narration, tools, and later streamed answer in chronological order", () => {
    renderConversation(baseSession({ provider: "cursor", state: "running" }), [
      event(
        "a2",
        "message.delta",
        "Here is the answer",
        "2026-05-12T15:00:05.000Z",
        cursorAssistantPayload("Here is the answer"),
      ),
      event("c1", "command.started", "Read", "2026-05-12T15:00:03.000Z", {
        id: "c1",
        name: "Read",
        input: { file_path: "architecture.md" },
      }),
      event(
        "a1",
        "message.delta",
        "Reading the file first.",
        "2026-05-12T15:00:02.000Z",
        cursorAssistantPayload("Reading the file first."),
      ),
      event("u1", "user.message", "summarize", "2026-05-12T15:00:00.000Z"),
    ]);

    const text = screen.getByLabelText("Conversation messages").textContent ?? "";
    expect(text).toContain("architecture.md");
    expect(text.indexOf("Reading the file first.")).toBeLessThan(text.indexOf("architecture.md"));
    expect(text.indexOf("architecture.md")).toBeLessThan(text.indexOf("Here is the answer"));
  });

  it("keeps a still-streaming pre-tool narration above the started tool", () => {
    renderConversation(baseSession({ provider: "cursor", state: "running" }), [
      event("c1", "command.started", "Read", "2026-05-12T15:00:03.000Z", {
        id: "c1",
        name: "Read",
        input: { file_path: "architecture.md" },
      }),
      event(
        "a1",
        "message.delta",
        "Reading the file",
        "2026-05-12T15:00:02.000Z",
        cursorAssistantPayload("Reading the file"),
      ),
      event("u1", "user.message", "summarize", "2026-05-12T15:00:00.000Z"),
    ]);

    const text = screen.getByLabelText("Conversation messages").textContent ?? "";
    expect(text).toContain("architecture.md");
    expect(text).toContain("Reading the file");
    expect(text.indexOf("Reading the file")).toBeLessThan(text.indexOf("architecture.md"));
  });

  it("keeps a completed pre-tool narration above the tool it precedes", () => {
    // A narration chunk that COMPLETED before the tool started is anchored at its
    // own time and must stay above the tool.
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("c1", "command.started", "Read", "2026-05-12T15:00:03.000Z", {
        id: "c1",
        name: "Read",
        input: { file_path: "architecture.md" },
      }),
      event("m1", "message.completed", "Let me read the file", "2026-05-12T15:00:02.500Z"),
      event("d1", "message.delta", "Let me read the file", "2026-05-12T15:00:02.000Z"),
      event("u1", "user.message", "summarize", "2026-05-12T15:00:00.000Z"),
    ]);

    const text = screen.getByLabelText("Conversation messages").textContent ?? "";
    expect(text).toContain("Let me read the file");
    expect(text.indexOf("Let me read the file")).toBeLessThan(text.indexOf("architecture.md"));
  });

  it("keeps Codex command groups separated by assistant prose", () => {
    renderConversation(baseSession({ provider: "codex", state: "running" }), [
      event("u1", "user.message", "fix it", "2026-05-12T15:00:00.000Z"),
      event("cmd1-start", "command.started", "command_execution", "2026-05-12T15:00:01.000Z", {
        id: "cmd1",
        name: "command_execution",
        input: { command: "/bin/zsh -lc \"sed -n '1,120p' src/a.ts\"" },
      }),
      event("cmd1-end", "command.completed", "command_execution", "2026-05-12T15:00:02.000Z", {
        id: "cmd1",
        content: "",
      }),
      event(
        "m1",
        "message.completed",
        "Checking the surrounding code.",
        "2026-05-12T15:00:03.000Z",
      ),
      event("cmd2-start", "command.started", "command_execution", "2026-05-12T15:00:04.000Z", {
        id: "cmd2",
        name: "command_execution",
        input: { command: '/bin/zsh -lc "rg -n useReviewState src"' },
      }),
      event("cmd2-end", "command.completed", "command_execution", "2026-05-12T15:00:05.000Z", {
        id: "cmd2",
        content: "",
      }),
      event("cmd3-start", "command.started", "command_execution", "2026-05-12T15:00:06.000Z", {
        id: "cmd3",
        name: "command_execution",
        input: { command: '/bin/zsh -lc "npm run lint"' },
      }),
      event("cmd3-end", "command.completed", "command_execution", "2026-05-12T15:00:07.000Z", {
        id: "cmd3",
        content: "",
      }),
    ]);

    // Assistant prose is a real boundary: the first command belongs above the
    // prose, while the later adjacent commands fold together below it.
    const commandGroups = screen.getAllByRole("button", { name: /^Ran 2 commands/ });
    expect(commandGroups).toHaveLength(1);
    const groupedBurst = commandGroups[0];
    const firstUpdate = screen.getByText("Checking the surrounding code.");
    const singletonCommand = screen.getByText("sed -n '1,120p' src/a.ts");
    expect(
      singletonCommand.compareDocumentPosition(firstUpdate) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      firstUpdate.compareDocumentPosition(groupedBurst) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(screen.queryByText(/\/bin\/zsh/)).not.toBeInTheDocument();
  });

  it("renders image attachments as previews above user.message bubbles", () => {
    const imagePath =
      "/Users/me/Library/Application Support/argmax/local-state/attachments/session-a/screenshot 1.png";
    renderConversation(baseSession({ state: "running" }), [
      event(
        "u1",
        "user.message",
        `Check this screenshot @${imagePath}`,
        "2026-05-12T15:00:00.000Z",
        {
          attachments: [{ filePath: imagePath, mimeType: "image/png", sizeBytes: 1234 }],
        },
      ),
    ]);

    const image = screen.getByRole("img", { name: "Attached image: screenshot 1.png" });
    const bubble = userBubbleFor(screen.getByText("Check this screenshot", { selector: "p" }));
    const attachmentStrip = screen.getByLabelText("Attachments");
    expect(image).toHaveAttribute("src", attachmentProtocolUrl(imagePath));
    expect(bubble).toHaveClass("chat-bubble", "user");
    expect(attachmentStrip).toContainElement(image);
    expect(bubble).not.toContainElement(image);
    // The strip sits above the bubble, in the same message group.
    expect(userMessageGroupFor(bubble)).toContainElement(attachmentStrip);
    expect(
      attachmentStrip.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    // oxlint-disable-next-line argmax/no-node-access -- the strip must sit directly before the bubble; same group and earlier in order would also pass a stray node between them
    expect(attachmentStrip.nextElementSibling).toBe(bubble);
    expect(screen.queryByText("screenshot 1.png")).toBeNull();
    expect(bubble.textContent).not.toContain(`@${imagePath}`);
  });

  it("opens an attached screenshot in a pane-scoped preview", () => {
    const imagePath =
      "/Users/me/Library/Application Support/argmax/local-state/attachments/session-a/screenshot 1.png";
    renderConversation(baseSession({ state: "running" }), [
      event(
        "u1",
        "user.message",
        `Check this screenshot @${imagePath}`,
        "2026-05-12T15:00:00.000Z",
        {
          attachments: [{ filePath: imagePath, mimeType: "image/png", sizeBytes: 1234 }],
        },
      ),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "View image: screenshot 1.png" }));
    const dialog = screen.getByRole("dialog", { name: "Attached image" });
    expect(screen.getByRole("region", { name: "Conversation" })).toContainElement(dialog);
    // oxlint-disable-next-line argmax/no-node-access -- the preview must be portaled directly onto the pane surface so the transcript scroller cannot clip it
    expect(dialog.parentElement).toHaveClass("conversation-surface");
  });

  it("synthesizes a user bubble from session.prompt before the user.message event arrives", () => {
    renderConversation(baseSession({ state: "running", prompt: "@AGENTS.md" }), []);

    const bubbleText = screen.getByText("@AGENTS.md", { selector: "p" });
    expect(userBubbleFor(bubbleText)).toHaveClass("chat-bubble", "user");
  });

  it("does not duplicate the user bubble once the real user.message event arrives", () => {
    renderConversation(baseSession({ state: "running", prompt: "@AGENTS.md" }), [
      event("u1", "user.message", "@AGENTS.md", "2026-05-12T15:00:00.000Z"),
    ]);

    // Only the real event's bubble — the synth must drop out of renderItems.
    expect(screen.getAllByText("@AGENTS.md", { selector: "p" })).toHaveLength(1);
  });

  it("hides sub-agent prompt echoes tagged with parent_tool_use_id", () => {
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("u1", "user.message", "make a plan", "2026-05-12T15:00:00.000Z"),
      event("tu-task", "command.started", "Agent", "2026-05-12T15:00:01.000Z", {
        type: "tool_use",
        id: "toolu_parent_task",
        name: "Agent",
        input: {
          subagent_type: "Explore",
          description: "Map documentation structure and identify gaps",
          prompt: "Explore the documentation in this Tauri/React Argmax project.",
        },
      }),
      event(
        "m-subagent-prompt",
        "message.delta",
        "Explore the documentation in this Tauri/React Argmax project.",
        "2026-05-12T15:00:02.000Z",
        {
          type: "user",
          parent_tool_use_id: "toolu_parent_task",
          subagent_type: "Explore",
        },
      ),
    ]);

    expect(
      screen.getByLabelText(startedAgentName("Map documentation structure and identify gaps")),
    ).toBeInTheDocument();
    // What must not come back is the echoed child bubble in the parent stream.
    expect(
      screen.queryByText("Explore the documentation in this Tauri/React Argmax project.", {
        selector: "p",
      }),
    ).not.toBeInTheDocument();
  });
  it("keeps Thinking for Codex during the pre-content wait after session.streaming", () => {
    // Codex fires session.streaming on the child's first raw byte, then spends
    // seconds reasoning before any visible item lands. The beacon is not
    // user-visible progress, so Thinking must stay up to show the agent is
    // working — it yields once a real message/tool arrives.
    renderConversation(baseSession({ provider: "codex", state: "running" }), [
      event("stream", "session.streaming", "", "2026-05-12T15:00:00.500Z"),
      event("u1", "user.message", "hey", "2026-05-12T15:00:00.000Z"),
    ]);

    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("keeps Thinking up while a backgrounded agent works, since its launch row never closes", async () => {
    // Claude answers an async `Agent` launch in 105 ms with a receipt, not a
    // result. The row is re-marked running so it keeps its nest, but nothing
    // ever completes it: the child's finish arrives as a `<task-notification>`
    // prompt the normalizer does not yet parse. Counting that frozen row as a
    // running tool suppressed the cue for the rest of the session — a real
    // session sat blank for 1m52s here, then 71s and 96s on later turns that
    // launched nothing at all.
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("a1-end", "command.completed", "tool_result", "2026-05-12T15:00:01.100Z", {
        id: "tu_agent",
        content:
          "Async agent launched successfully. (This tool result is internal metadata — never quote or paste any part of it into a user-facing reply.)",
      }),
      event("a1", "command.started", "Agent", "2026-05-12T15:00:01.000Z", {
        id: "tu_agent",
        name: "Agent",
        input: { description: "Research loading animation SOTA", prompt: "Research task." },
      }),
      event("u1", "user.message", "hey", "2026-05-12T15:00:00.000Z"),
    ]);

    await waitFor(() => expect(screen.queryByLabelText("Thinking")).toBeTruthy());
    expect(rendererLogSnapshot().at(-1)?.fields.reason).toBe("shown");
  });

  it("records why the progress cue is off screen, for the next time it should not be", async () => {
    // The cue is derived from half a dozen suppression rules and leaves no
    // trace: when it wrongly stays down, the pane is blank and the state that
    // decided it is already gone. One breadcrumb per transition, in Debug →
    // Logs under `renderer::chat`, turns that into a lookup.
    clearRendererLog();
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("t1", "command.started", "Bash", "2026-05-12T15:00:01.000Z", {
        id: "tu_live",
        name: "Bash",
        input: { command: "npm test" },
      }),
      event("u1", "user.message", "hey", "2026-05-12T15:00:00.000Z"),
    ]);

    await waitFor(() => expect(rendererLogSnapshot().length).toBeGreaterThan(0));
    const latest = rendererLogSnapshot().at(-1);
    expect(latest?.scope).toBe("renderer::chat");
    expect(latest?.message).toBe("progress cue hidden");
    expect(latest?.fields.reason).toBe("tool-running");
    expect(latest?.fields.provider).toBe("claude");
  });

  it.each(["single-line", "collapsed"] as const)(
    "keeps %s work active through compaction until a resumed message takes over",
    (defaultToolCallsDisplay) => {
      vi.useFakeTimers();
      const session = baseSession({ state: "running" });
      const options = { defaultToolCallsDisplay };
      let events = [
        event("read-end", "command.completed", "Read", "2026-05-12T15:00:03.000Z", {
          id: "read",
          content: "file contents",
        }),
        event("read", "command.started", "Read", "2026-05-12T15:00:02.000Z", {
          id: "read",
          name: "Read",
          input: { file_path: "package.json" },
        }),
        event(
          "narration",
          "message.completed",
          "I will inspect the project first.",
          "2026-05-12T15:00:01.000Z",
        ),
        event("u1", "user.message", "Review the project", "2026-05-12T15:00:00.000Z"),
      ];
      const view = renderConversation(session, events, options);
      const activity = screen.getByRole("button", { name: /Read a file/ });
      const working = screen.getByTestId("turn-block");

      for (const [type, at] of [
        ["session.compacting", "2026-05-12T15:00:04.000Z"],
        ["session.compacted", "2026-05-12T15:02:04.000Z"],
      ] as const) {
        events = [event(type, type, "", at), ...events];
        rerenderConversation(view.rerender, session, events, options);
        act(() => {
          vi.advanceTimersByTime(10000);
        });
        expect(working).toBeInTheDocument();
        expect(working).toHaveAttribute("data-running", "true");
        expect(activity).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /^Worked/ })).not.toBeInTheDocument();
      }

      events = [
        event("resumed", "message.completed", "I found the cause.", "2026-05-12T15:02:20.000Z"),
        ...events,
      ];
      rerenderConversation(view.rerender, session, events, options);
      expect(screen.getByText("I found the cause.")).toBeVisible();
      expect(
        screen.getAllByTestId("turn-block").filter((row) => row.hasAttribute("data-running")),
      ).toHaveLength(1);

      rerenderConversation(view.rerender, { ...session, state: "complete" }, events, options);
      expect(screen.queryByRole("button", { name: "Working" })).not.toBeInTheDocument();
    },
  );

  it("shows Thinking after a send even with a stranded compaction marker", async () => {
    // `session.compacting` closes with `session.compacted`. A turn that died
    // between the two — the app quit mid-compaction, say — strands the opening
    // marker, and `isCompacting` then reads true for the rest of the session.
    // That used to silence the indicator on every later turn. The window
    // between a send and the provider's first event is a floor, so no leftover
    // state can leave it with nothing on screen.
    const onSendSessionInput = vi.fn(() => Promise.resolve(STARTED_TURN));
    // The cue's own show/hide timeouts are the only clock this needs, so the
    // post-send window is advanced rather than waited out.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const events = [
      event("c1", "session.compacting", "", "2026-05-12T15:00:01.000Z"),
      event("u1", "user.message", "hey", "2026-05-12T15:00:00.000Z"),
    ];
    const { rerender } = renderConversation(
      baseSession({ provider: "claude", state: "complete" }),
      events,
      {
        onSendSessionInput,
      },
    );

    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "keep going" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(onSendSessionInput).toHaveBeenCalled();

    rerenderConversation(
      rerender,
      baseSession({ provider: "claude", state: "running" }),
      [event("u2", "user.message", "keep going", "2026-05-12T15:01:00.000Z"), ...events],
      { onSendSessionInput },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("holds Thinking through a relaunch sent from a failed session", async () => {
    // A session whose provider process died with the app is adopted back as
    // `failed`; the next follow-up relaunches it with --resume, which can take
    // twenty seconds to say anything. The pre-send state is not a dead turn, so
    // the cue has to stay up rather than blink out after its minimum window.
    const onSendSessionInput = vi.fn(() => Promise.resolve(STARTED_TURN));
    // The cue's own show/hide timeouts are the only clock this needs, so the
    // post-send window is advanced rather than waited out.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderConversation(
      baseSession({ provider: "claude", state: "failed" }),
      [event("u1", "user.message", "hey", "2026-05-12T15:00:00.000Z")],
      { onSendSessionInput },
    );

    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "keep going" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(onSendSessionInput).toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it.each([
    { provider: "codex" as const, prompt: "ask Curie to continue", hasReferences: true },
    { provider: "opencode" as const, prompt: "ask Curie to continue", hasReferences: true },
    { provider: "cursor" as const, prompt: "ask Curie to continue", hasReferences: true },
    {
      provider: "cursor" as const,
      prompt: "ask Curie to continue",
      hasReferences: false,
      modelId: "composer-2.5",
    },
    { provider: "opencode" as const, prompt: "ask Curieville to continue", hasReferences: false },
  ])(
    "passes native child references for $provider follow-up only for a whole-word alias ($prompt)",
    async ({ provider, prompt, hasReferences, modelId }) => {
      const onSendSessionInput = vi.fn().mockResolvedValue(undefined);
      const nativeAgent = event(
        "agent-start",
        "command.started",
        "Task",
        "2026-05-12T15:00:01.000Z",
        {
          type: "tool_use",
          id: "task-root",
          name: "Task",
          input: { description: "investigate" },
          providerChildSessionId: "child-native",
          providerParentConversationId: "parent-native",
          agentRootToolUseId: "task-root",
          agentRunId: "task-root",
          agentCodename: "Curie",
        },
      );
      renderConversation(
        baseSession({
          provider,
          state: "complete",
          ...(modelId
            ? { modelId }
            : provider === "cursor"
              ? { modelId: "cursor-grok-4.6-medium" }
              : {}),
          providerConversationId: "parent-native",
        }),
        [nativeAgent],
        { onSendSessionInput },
      );

      const box = screen.getByRole("textbox");
      fireEvent.change(box, { target: { value: prompt } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() => expect(onSendSessionInput).toHaveBeenCalled());

      const call = onSendSessionInput.mock.calls[0];
      if (hasReferences) {
        expect(call?.[5]).toEqual([
          {
            name: "Curie",
            providerChildSessionId: "child-native",
            providerParentConversationId: "parent-native",
          },
        ]);
      } else {
        expect(call).toHaveLength(5);
      }
    },
  );

  it.each([
    {
      currentProvider: "codex",
      currentModel: { modelLabel: "GPT-5.6 Terra", modelId: "gpt-5.6-terra" },
      switchedModel: "Sonnet 5.6",
      switchedProvider: "claude",
      dialogName: "Switch this chat to Claude",
    },
    {
      currentProvider: "claude",
      currentModel: { modelLabel: "Sonnet 5.5", modelId: "claude-sonnet-5-5" },
      switchedModel: "GPT-6.1 Terra",
      switchedProvider: "codex",
      dialogName: "Switch this chat to Codex",
    },
  ] as const)(
    "sends after a $currentProvider to $switchedProvider switch without stale native references",
    async ({ currentProvider, currentModel, switchedModel, dialogName }) => {
      const onSendSessionInput = vi.fn().mockResolvedValue(undefined);
      renderConversation(
        baseSession({
          provider: currentProvider,
          modelLabel: currentModel.modelLabel,
          modelId: currentModel.modelId,
          providerConversationId: "parent-native",
        }),
        [
          event("agent-start", "command.started", "Task", "2026-05-12T15:00:01.000Z", {
            type: "tool_use",
            id: "task-root",
            name: "Task",
            input: { description: "investigate" },
            providerChildSessionId: "child-native",
            providerParentConversationId: "parent-native",
            agentRootToolUseId: "task-root",
            agentRunId: "task-root",
            agentCodename: "Curie",
          }),
        ],
        { onSendSessionInput },
      );

      fireEvent.click(screen.getByRole("button", { name: "Chat model" }));
      fireEvent.click(
        within(screen.getByRole("listbox", { name: "Chat model" })).getByRole("button", {
          name: switchedModel,
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Switch" }));
      const box = screen.getByRole("textbox");
      fireEvent.change(box, { target: { value: "ask Curie to continue" } });
      fireEvent.keyDown(box, { key: "Enter" });

      await waitFor(() => expect(onSendSessionInput).toHaveBeenCalled());
      expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
      expect(onSendSessionInput.mock.calls[0]).toHaveLength(5);
    },
  );

  it("keeps the Thinking line's slot in the list whether or not the line is in it", () => {
    // The slot is the CSS contract itself (chat-conversation.css reserves
    // `.conversation-tail`'s height): the Thinking line sits after the
    // transcript and leaves the moment the answer starts, so the row has
    // to hold its space or a transcript pinned to the bottom jumps by its height.
    const live = renderConversation(baseSession({ provider: "codex", state: "running" }), [
      event("u1", "user.message", "hey", "2026-05-12T15:00:00.000Z"),
    ]);
    expect(screen.getByTestId("conversation-tail")).toContainElement(
      screen.getByLabelText("Thinking"),
    );
    live.unmount();

    renderConversation(baseSession({ provider: "codex", state: "complete" }), [
      event("u1", "user.message", "hey", "2026-05-12T15:00:00.000Z"),
      event("m1", "message.completed", "Done.", "2026-05-12T15:00:01.000Z"),
    ]);
    expect(screen.queryByLabelText("Thinking")).toBeNull();
    expect(screen.getByTestId("conversation-tail")).toBeInTheDocument();
  });

  it("shows steering before the agent produces its first output", () => {
    const session = baseSession({ provider: "codex", state: "running" });
    const events = [
      event("u1", "user.message", "Review the change", "2026-05-12T15:00:00.000Z"),
      event("steer", "user.message", "Start with the tests", "2026-05-12T15:00:01.000Z", {
        delivery: "steer",
      }),
    ];
    const view = renderConversation(session, events);
    expect(screen.getByText("Start with the tests")).toBeVisible();
    expect(screen.getByRole("button", { name: /Working/ })).toBeInTheDocument();

    rerenderConversation(view.rerender, { ...session, state: "failed" }, events);
    expect(screen.getByText("Start with the tests")).toBeVisible();
  });

  it.each(["claude", "codex"] as const)(
    "keeps %s's active turn through steers and advances it for a new prompt",
    (provider) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-05-12T15:00:10.000Z"));
      const session = baseSession({ provider, state: "running" });
      let events = [
        event("u1", "user.message", "Review the change", "2026-05-12T15:00:00.000Z"),
        event("task", "command.started", "Agent", "2026-05-12T15:00:01.000Z", {
          id: "reviewer",
          name: "Agent",
          input: { description: "Review changes" },
        }),
      ];
      const options = { defaultToolCallsDisplay: "collapsed" as const };
      const view = renderConversation(session, events, options);
      const agent = screen.getByRole("button", { name: startedAgentName("Review changes") });
      const workingTurn = screen.getByTestId("turn-block");
      const prompt = screen.getByText("Review the change");
      expect(userMessageGroupFor(prompt)).toHaveAttribute("data-turn-anchor");

      for (const [index, text] of ["Do not post yet", "Check the tests too"].entries()) {
        events = [
          ...events,
          event(`steer-${index}`, "user.message", text, `2026-05-12T15:00:0${index + 2}.000Z`, {
            delivery: "steer",
            attachments: [
              { filePath: `/tmp/guidance-${index}.png`, mimeType: "image/png", sizeBytes: 1234 },
            ],
          }),
          event(
            `ack-${index}`,
            "message.completed",
            "Acknowledged.",
            `2026-05-12T15:00:0${index + 2}.000Z`,
            {
              phase: "commentary",
            },
          ),
        ];
        rerenderConversation(view.rerender, session, events, options);
        expect(userMessageGroupFor(prompt)).toHaveAttribute("data-turn-anchor");
        expect(userMessageGroupFor(screen.getByText(text))).not.toHaveAttribute("data-turn-anchor");
        expect(agent).toBeInTheDocument();
        expect(
          screen.getByRole("img", { name: `Attached image: guidance-${index}.png` }),
        ).toHaveAttribute("src", attachmentProtocolUrl(`/tmp/guidance-${index}.png`));
        expect(
          screen.getAllByTestId("turn-block").filter((row) => row.hasAttribute("data-running")),
        ).toHaveLength(1);
        expect(screen.getByTestId("turn-block")).toBe(workingTurn);
        expect(screen.queryByRole("button", { name: /Worked/ })).not.toBeInTheDocument();
        const replies = screen.getAllByText("Acknowledged.");
        expect(replies).toHaveLength(index + 1);
        expect(screen.getByText(text).compareDocumentPosition(replies[index])).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }

      rerenderConversation(view.rerender, { ...session, state: "complete" }, events, options);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(workingTurn).not.toHaveAttribute("data-running");
      expect(agent).toBeVisible();
      expect(screen.getByText("Do not post yet")).toBeVisible();
      expect(screen.getByText("Check the tests too")).toBeVisible();

      events = [
        ...events,
        event("u2", "user.message", "Now review another change", "2026-05-12T15:00:04.000Z"),
        event("next-task", "command.started", "Read", "2026-05-12T15:00:05.000Z", {
          id: "next-read",
          name: "Read",
          input: { file_path: "/tmp/another-change.ts" },
        }),
      ];
      rerenderConversation(view.rerender, session, events, options);
      expect(userMessageGroupFor(prompt)).not.toHaveAttribute("data-turn-anchor");
      expect(userMessageGroupFor(screen.getByText("Now review another change"))).toHaveAttribute(
        "data-turn-anchor",
      );
      expect(workingTurn).not.toHaveAttribute("data-running");
      expect(agent).toBeVisible();
      expect(
        screen.getAllByTestId("turn-block").filter((row) => row.hasAttribute("data-running")),
      ).toHaveLength(1);
    },
  );

  it("hides Thinking for Codex once a visible tool starts running", () => {
    renderConversation(baseSession({ provider: "codex", state: "running" }), [
      event("u1", "user.message", "run it", "2026-05-12T15:00:00.000Z"),
      event("stream", "session.streaming", "", "2026-05-12T15:00:00.500Z"),
      event("cmd-start", "command.started", "command_execution", "2026-05-12T15:00:01.000Z", {
        id: "cmd1",
        name: "command_execution",
        input: { command: "/bin/zsh -lc 'ls'" },
      }),
    ]);

    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
  });

  it("delays Thinking after a completed assistant chunk while the session is still running", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:01.000Z"));
    // A completed assistant chunk is often the final answer, with the backend
    // state flip arriving in the next delta. Give that terminal update a
    // longer grace period so the UI does not flash a bogus tail Thinking
    // bubble, while still marking genuinely long mid-turn silences.
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("m1", "message.completed", "Done.", "2026-05-12T15:00:01.000Z"),
      event("u1", "user.message", "do a thing", "2026-05-12T15:00:00.000Z"),
    ]);

    expect(screen.getByText("Done.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("does not flash Thinking when the session completes during the post-answer grace period", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:01.000Z"));
    const events = [
      event("m1", "message.completed", "Done.", "2026-05-12T15:00:01.000Z"),
      event("u1", "user.message", "do a thing", "2026-05-12T15:00:00.000Z"),
    ];
    const baseProps = {
      events,
      isLogOpen: false,
      onSendSessionInput: vi.fn().mockResolvedValue(undefined),
      onTerminateSession: vi.fn().mockResolvedValue(undefined),
      onClearSession: vi.fn().mockResolvedValue(undefined),
      onToggleLog: vi.fn(),
      project,
      rawOutputs: [],
      review: reviewStub(),
      workspace,
    };

    const { rerender } = render(
      <SessionConversation
        {...baseProps}
        session={baseSession({ provider: "claude", state: "running" })}
      />,
    );

    expect(screen.getByText("Done.")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();

    rerender(
      <SessionConversation
        {...baseProps}
        session={baseSession({ provider: "claude", state: "complete" })}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
  });

  it("drops Thinking when an atomic answer lands, without waiting for the state flip", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:01.000Z"));
    // Codex and OpenCode deliver an answer as a single `message.completed` —
    // there are no answer deltas, so the reasoning gap before it is what puts
    // the label up and nothing later arrives to take it down. The session stays
    // `running` until the provider process exits about a second after the last
    // message, so keying the hide on that flip left the label sitting under a
    // finished answer for that whole second.
    const reasoning = event(
      "r1",
      "message.delta",
      "**Drafting the summary**",
      "2026-05-12T15:00:01.000Z",
      {
        thinking: true,
      },
    );
    const userMessage = event("u1", "user.message", "summarize it", "2026-05-12T15:00:00.000Z");
    const baseProps = {
      isLogOpen: false,
      onSendSessionInput: vi.fn().mockResolvedValue(undefined),
      onTerminateSession: vi.fn().mockResolvedValue(undefined),
      onClearSession: vi.fn().mockResolvedValue(undefined),
      onToggleLog: vi.fn(),
      project,
      rawOutputs: [],
      review: reviewStub(),
      workspace,
    };
    const running = baseSession({ provider: "codex", state: "running" });

    const { rerender } = render(
      <SessionConversation {...baseProps} events={[reasoning, userMessage]} session={running} />,
    );
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();

    // The answer lands now: its window counts from its own timestamp.
    vi.setSystemTime(new Date("2026-05-12T15:00:03.000Z"));
    rerender(
      <SessionConversation
        {...baseProps}
        events={[
          event("m1", "message.completed", "Here is the summary.", "2026-05-12T15:00:03.000Z"),
          reasoning,
          userMessage,
        ]}
        session={running}
      />,
    );
    // No advance: an answer takes the beat on the commit it lands on.
    expect(screen.getByText("Here is the summary.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    // Still running, still silent — and still no tail label until the answer's
    // window is spent and the pause is a genuine mid-turn one.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
  });

  it("shows generic Thinking after a completed tool row", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:02.000Z"));
    // Tool chaining (grep → read → grep) leaves a `command.completed` as the
    // last significant event while the model picks the next call. Show Thinking
    // during that silent gap.
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("c1-end", "command.completed", "Bash", "2026-05-12T15:00:02.000Z", {
        tool_use_id: "tu_grep",
        content: "match",
      }),
      event("c1", "command.started", "Bash", "2026-05-12T15:00:01.000Z", {
        type: "tool_use",
        id: "tu_grep",
        name: "Bash",
        input: { command: "grep foo" },
      }),
      event("u1", "user.message", "explore", "2026-05-12T15:00:00.000Z"),
    ]);

    expect(screen.getByRole("button", { name: "Ran grep foo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Working/ })).toBeInTheDocument();
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("never shows the cue between tool calls that land half a second apart", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:00.000Z"));
    // The bug this pins: a turn that chains short calls flickered a word into
    // every gap between them. Five calls, 500 ms of silence between each — the
    // pane should read as one continuous stretch of work, not as five waits.
    const turnStartMs = Date.parse("2026-05-12T15:00:00.000Z");
    const at = (ms: number): string => new Date(turnStartMs + ms).toISOString();
    const running = baseSession({ provider: "claude", state: "running" });
    let events = [event("u1", "user.message", "explore", at(0))];
    let nowMs = 0;
    const view = renderConversation(running, events);
    const advanceTo = (ms: number): void => {
      act(() => {
        vi.advanceTimersByTime(ms - nowMs);
      });
      nowMs = ms;
    };
    const land = (next: TimelineEvent): void => {
      events = [next, ...events];
      rerenderConversation(view.rerender, running, events);
    };

    // Each call starts 500 ms after the previous one finished and runs 200 ms.
    for (let call = 0; call < 5; call += 1) {
      const startMs = 200 + call * 700;
      advanceTo(startMs);
      land(
        event(`c${call}`, "command.started", "Bash", at(startMs), {
          type: "tool_use",
          id: `tu_${call}`,
          name: "Bash",
          input: { command: `grep step-${call}` },
        }),
      );
      advanceTo(startMs + 200);
      land(
        event(`c${call}-end`, "command.completed", "Bash", at(startMs + 200), {
          tool_use_id: `tu_${call}`,
          content: "match",
        }),
      );
      // Sample the whole gap, not only its ends: the cue must not surface at
      // any point inside it.
      for (let step = 1; step <= 5; step += 1) {
        advanceTo(startMs + 200 + step * 100);
        expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
      }
    }
  });

  it("shows the cue once a gap in the same turn runs to two seconds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:00.400Z"));
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("c0-end", "command.completed", "Bash", "2026-05-12T15:00:00.400Z", {
        tool_use_id: "tu_0",
        content: "match",
      }),
      event("c0", "command.started", "Bash", "2026-05-12T15:00:00.200Z", {
        type: "tool_use",
        id: "tu_0",
        name: "Bash",
        input: { command: "grep foo" },
      }),
      event("u1", "user.message", "explore", "2026-05-12T15:00:00.000Z"),
    ]);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("shows Thinking after exactly 650ms even following a long tool", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:00.000Z"));
    const turnStartMs = Date.parse("2026-05-12T15:00:00.000Z");
    const at = (ms: number): string => new Date(turnStartMs + ms).toISOString();
    const running = baseSession({ provider: "claude", state: "running" });
    let nowMs = 0;
    const advanceTo = (ms: number): void => {
      act(() => {
        vi.advanceTimersByTime(ms - nowMs);
      });
      nowMs = ms;
    };
    const first = event("u1", "user.message", "explore", at(0));
    const view = renderConversation(running, [first]);

    advanceTo(3_000);
    const started = event("c0", "command.started", "Bash", at(3_000), {
      type: "tool_use",
      id: "tu_0",
      name: "Bash",
      input: { command: "npm test" },
    });
    rerenderConversation(view.rerender, running, [started, first]);
    advanceTo(6_000);
    rerenderConversation(view.rerender, running, [
      event("c0-end", "command.completed", "Bash", at(6_000), {
        tool_use_id: "tu_0",
        content: "ok",
      }),
      started,
      first,
    ]);

    advanceTo(6_649);
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    advanceTo(6_650);
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("hands the beat to a starting tool line on the same commit, then dissolves", () => {
    vi.useFakeTimers();
    // A gap five seconds old when the pane opens, so the cue is already up.
    vi.setSystemTime(new Date("2026-05-12T15:00:05.000Z"));
    const events = [event("u1", "user.message", "run it", "2026-05-12T15:00:00.000Z")];
    const running = baseSession({ provider: "claude", state: "running" });
    const view = renderConversation(running, events);
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();

    // No timer advance: the tool receipt is on screen from this
    // commit, so the cue stops owning the beat on it. It keeps its pixels for
    // the length of the fade and nothing else — no name, so nothing announces
    // two live lines at once.
    rerenderConversation(view.rerender, running, [
      event("tu-start", "command.started", "Bash", "2026-05-12T15:00:05.000Z", {
        type: "tool_use",
        id: "tu_bash",
        name: "Bash",
        input: { command: "ls" },
      }),
      ...events,
    ]);
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    expect(screen.getByTestId("thinking-indicator")).toHaveAttribute("data-leaving", "true");

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(screen.queryByTestId("thinking-indicator")).toBeNull();
  });

  it.each(["cancelled", "waiting", "failed", "complete"] as const)(
    "cancels pending Thinking on %s",
    (state) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-05-12T15:00:00.000Z"));
      const events = [event("u1", "user.message", "check this", "2026-05-12T15:00:00.000Z")];
      const running = baseSession({ state: "running" });
      const view = renderConversation(running, events);
      act(() => {
        vi.advanceTimersByTime(640);
      });
      rerenderConversation(view.rerender, { ...running, state }, events);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByTestId("thinking-indicator")).toBeNull();
    },
  );

  it("cuts the cue on an error before the session row settles", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:05.000Z"));
    const prompt = event("u1", "user.message", "check this", "2026-05-12T15:00:00.000Z");
    const running = baseSession({ state: "running" });
    const view = renderConversation(running, [prompt]);
    expect(screen.getByLabelText("Thinking")).toBeVisible();
    rerenderConversation(view.rerender, running, [
      event("err", "error", "Connection failed", "2026-05-12T15:00:05.000Z"),
      prompt,
    ]);
    expect(screen.queryByTestId("thinking-indicator")).toBeNull();
    expect(screen.getByText(/Connection failed/)).toBeVisible();
  });

  it("skips the outgoing handoff with Reduce Motion", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:05.000Z"));
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduced-motion"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      const prompt = event("u1", "user.message", "check this", "2026-05-12T15:00:00.000Z");
      const running = baseSession({ provider: "claude", state: "running" });
      const view = renderConversation(running, [prompt]);
      expect(screen.getByLabelText("Thinking")).toBeVisible();
      rerenderConversation(view.rerender, running, [
        event("start", "command.started", "Bash", "2026-05-12T15:00:05.000Z", {
          type: "tool_use",
          id: "tu",
          name: "Bash",
          input: { command: "ls" },
        }),
        prompt,
      ]);
      expect(screen.queryByTestId("thinking-indicator")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows Thinking at once when a running session is reopened mid-gap", () => {
    vi.useFakeTimers();
    // Switching chats remounts the pane. The mid-turn wait keeps the label
    // from flickering between events a viewer is watching land; a gap already
    // seconds old when the pane opens has nothing to smooth, and serving the
    // wait again read as a blank line on every switch back.
    vi.setSystemTime(new Date("2026-05-12T15:00:07.000Z"));
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("c1-end", "command.completed", "Bash", "2026-05-12T15:00:02.000Z", {
        tool_use_id: "tu_grep",
        content: "match",
      }),
      event("c1", "command.started", "Bash", "2026-05-12T15:00:01.000Z", {
        type: "tool_use",
        id: "tu_grep",
        name: "Bash",
        input: { command: "grep foo" },
      }),
      event("u1", "user.message", "explore", "2026-05-12T15:00:00.000Z"),
    ]);

    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("serves only what is left of the answer window when reopened just after a completed chunk", () => {
    vi.useFakeTimers();
    // One second of the 1800 ms window is already spent when the pane opens.
    vi.setSystemTime(new Date("2026-05-12T15:00:02.000Z"));
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("m1", "message.completed", "Now I'll edit the file.", "2026-05-12T15:00:01.000Z"),
      event("u1", "user.message", "edit it", "2026-05-12T15:00:00.000Z"),
    ]);

    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("keeps Thinking steady while a launched subagent works and only the child emits events", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:03.000Z"));
    // Background launch: the Task row completes immediately, the parent then
    // waits. Child tool rows fold under the launch row and never render here,
    // so a child heartbeat must not toggle the parent's Thinking label.
    const waiting = [
      event(
        "m1",
        "message.completed",
        "Exploration agent is running in the background.",
        "2026-05-12T15:00:03.000Z",
      ),
      event("task-end", "command.completed", "tool_result", "2026-05-12T15:00:02.000Z", {
        tool_use_id: "toolu_task",
        content: "Agent launched",
      }),
      event("task", "command.started", "Task", "2026-05-12T15:00:01.000Z", {
        type: "tool_use",
        id: "toolu_task",
        name: "Task",
        input: { description: "Explore this repo", prompt: "Explore the repo quickly." },
      }),
      event("u1", "user.message", "launch a subagent", "2026-05-12T15:00:00.000Z"),
    ];
    const baseProps = {
      isLogOpen: false,
      onSendSessionInput: vi.fn().mockResolvedValue(undefined),
      onTerminateSession: vi.fn().mockResolvedValue(undefined),
      onClearSession: vi.fn().mockResolvedValue(undefined),
      onToggleLog: vi.fn(),
      project,
      rawOutputs: [],
      review: reviewStub(),
      session: baseSession({ provider: "claude", state: "running" }),
      workspace,
    };

    const { rerender } = render(<SessionConversation {...baseProps} events={waiting} />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();

    // The child starts its own tool, then finishes it. Both are invisible in
    // the parent chat, so Thinking stays up across the whole heartbeat.
    const childRunning = [
      event("child-1", "command.started", "Grep", "2026-05-12T15:00:04.000Z", {
        type: "tool_use",
        id: "toolu_child",
        name: "Grep",
        input: { pattern: "thinking" },
        parent_tool_use_id: "toolu_task",
      }),
      ...waiting,
    ];
    rerender(<SessionConversation {...baseProps} events={childRunning} />);
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();

    const childDone = [
      event("child-1-end", "command.completed", "tool_result", "2026-05-12T15:00:05.000Z", {
        tool_use_id: "toolu_child",
        content: "match",
      }),
      ...childRunning,
    ];
    rerender(<SessionConversation {...baseProps} events={childDone} />);
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("suppresses the Thinking indicator while AskUserQuestion is outstanding (the card is the ask)", () => {
    // When AskUserQuestion has fired and no user.message has landed since,
    // the agent is waiting on the user — even though the probe may still
    // technically be running while it emits fallback text. The Thinking
    // bubble would mislead the user into thinking the agent is still
    // working. The card itself conveys "waiting for you".
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("u1", "user.message", "ask me", "2026-05-12T15:00:00.000Z", {
        agentMode: "auto",
      }),
      event("tu-start", "command.started", "AskUserQuestion", "2026-05-12T15:00:01.000Z", {
        type: "tool_use",
        id: "tu_q_running",
        name: "AskUserQuestion",
        input: {
          questions: [
            { question: "?", header: "?", multiSelect: false, options: [{ label: "A" }] },
          ],
        },
      }),
      // No command.completed yet — tool still running.
    ]);

    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
  });

  it("restores Thinking once the user submits and a new user.message arrives", () => {
    // After the user submits the card, a new user.message lands.
    // `lastUserMessageTime` now advances past the AskUserQuestion's
    // createdAt, so the outstanding-ask gate releases and Thinking is
    // free to indicate that the next turn is being processed.
    renderConversation(baseSession({ provider: "claude", state: "running" }), [
      event("u1", "user.message", "ask me", "2026-05-12T15:00:00.000Z", {
        agentMode: "auto",
      }),
      event("tu-start", "command.started", "AskUserQuestion", "2026-05-12T15:00:01.000Z", {
        type: "tool_use",
        id: "tu_q_done",
        name: "AskUserQuestion",
        input: {
          questions: [
            { question: "?", header: "?", multiSelect: false, options: [{ label: "A" }] },
          ],
        },
      }),
      event("tu-end", "command.completed", "tool_result", "2026-05-12T15:00:02.000Z", {
        tool_use_id: "tu_q_done",
        content: "Answer questions?",
        is_error: true,
      }),
      event("u2", "user.message", "**Question**: A", "2026-05-12T15:00:03.000Z"),
    ]);

    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("shows the follow-up at once and Thinking after its floor, before delivery or persisted events land", async () => {
    vi.useFakeTimers();
    // The backend relaunches the agent for a follow-up, so the transcript gets
    // the new user bubble seconds before any provider event (and sometimes
    // before the `running` state) arrives. The pane must not sit blank for
    // that whole spawn — only for the 650ms floor that keeps a provider which
    // answers immediately from getting a cue it never needed.
    const previousTurn = [
      event("m1", "message.completed", "Done.", "2026-05-12T15:00:01.000Z"),
      // Repeat the same text to prove an older matching row cannot acknowledge
      // the optimistic send that follows it.
      event("u1", "user.message", "and now the tests", "2026-05-12T15:00:00.000Z"),
    ];
    let resolveSend: (() => void) | undefined;
    const send = vi.fn(() =>
      new Promise<void>((resolve) => {
        resolveSend = resolve;
      }).then(() => STARTED_TURN),
    );
    const { rerender } = render(
      <SessionConversation
        events={previousTurn}
        isLogOpen={false}
        onSendSessionInput={send}
        onTerminateSession={vi.fn().mockResolvedValue(undefined)}
        onClearSession={vi.fn().mockResolvedValue(undefined)}
        onToggleLog={vi.fn()}
        project={project}
        rawOutputs={[]}
        review={reviewStub()}
        session={baseSession({ provider: "codex", state: "complete" })}
        workspace={workspace}
      />,
    );

    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Chat prompt"), {
      target: { value: "and now the tests" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send follow-up" }));

    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
    expect(screen.getByLabelText("Chat prompt")).toHaveValue("");
    expect(screen.getAllByText("and now the tests")).toHaveLength(2);

    await act(async () => {
      resolveSend?.();
      await Promise.resolve();
    });
    expect(screen.getAllByText("and now the tests")).toHaveLength(2);

    rerender(
      <SessionConversation
        events={[
          event("u2", "user.message", "and now the tests", "2026-05-12T15:00:03.000Z"),
          ...previousTurn,
        ]}
        isLogOpen={false}
        onSendSessionInput={send}
        onTerminateSession={vi.fn().mockResolvedValue(undefined)}
        onClearSession={vi.fn().mockResolvedValue(undefined)}
        onToggleLog={vi.fn()}
        project={project}
        rawOutputs={[]}
        review={reviewStub()}
        session={baseSession({ provider: "codex", state: "running" })}
        workspace={workspace}
      />,
    );
    expect(screen.getAllByText("and now the tests")).toHaveLength(2);
  });

  it("shows Thinking for a follow-up queued mid-turn, skipping the post-answer grace period", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T15:00:01.000Z"));
    // Queued follow-ups drain after the current turn, so the running session's
    // newest event is still the previous answer. Without the local turn-start
    // state that answer's 1800 ms grace period gates the indicator.
    render(
      <SessionConversation
        events={[
          event("m1", "message.completed", "Done.", "2026-05-12T15:00:01.000Z"),
          event("u1", "user.message", "do a thing", "2026-05-12T15:00:00.000Z"),
        ]}
        isLogOpen={false}
        onSendSessionInput={vi.fn(() => new Promise<never>(() => {}))}
        onTerminateSession={vi.fn().mockResolvedValue(undefined)}
        onClearSession={vi.fn().mockResolvedValue(undefined)}
        onToggleLog={vi.fn()}
        project={project}
        rawOutputs={[]}
        review={reviewStub()}
        session={baseSession({ provider: "claude", state: "running" })}
        workspace={workspace}
      />,
    );

    const prompt = screen.getByLabelText("Chat prompt");
    fireEvent.change(prompt, { target: { value: "then run lint" } });
    fireEvent.keyDown(prompt, { key: "Enter" });

    // The send's own 650ms floor, not the answer's 1800ms grace period.
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();
  });

  it("reconciles identical optimistic follow-ups with persisted rows one at a time", async () => {
    const send = vi.fn().mockResolvedValue(STARTED_TURN);
    const session = baseSession({ provider: "codex", state: "complete" });
    const previousTurn = [
      event("m1", "message.completed", "Done.", "2026-05-12T15:00:01.000Z"),
      event("u1", "user.message", "start", "2026-05-12T15:00:00.000Z"),
    ];
    const { rerender } = renderConversation(session, previousTurn, { onSendSessionInput: send });
    const sendContinue = async (): Promise<void> => {
      fireEvent.change(screen.getByLabelText("Chat prompt"), { target: { value: "continue" } });
      fireEvent.keyDown(screen.getByLabelText("Chat prompt"), { key: "Enter" });
      await waitFor(() => expect(screen.getByLabelText("Chat prompt")).toBeEnabled());
    };

    await sendContinue();
    await sendContinue();
    expect(screen.getAllByText("continue")).toHaveLength(2);

    rerenderConversation(
      rerender,
      baseSession({ provider: "codex", state: "running" }),
      [event("u2", "user.message", "continue", "2026-05-12T15:00:02.000Z"), ...previousTurn],
      { onSendSessionInput: send },
    );
    expect(screen.getAllByText("continue")).toHaveLength(2);

    rerenderConversation(
      rerender,
      baseSession({ provider: "codex", state: "running" }),
      [
        event("u3", "user.message", "continue", "2026-05-12T15:00:03.000Z"),
        event("u2", "user.message", "continue", "2026-05-12T15:00:02.000Z"),
        ...previousTurn,
      ],
      { onSendSessionInput: send },
    );
    expect(screen.getAllByText("continue")).toHaveLength(2);
  });

  // A waiting session can still hold a live turn (an approval, a question),
  // so the backend queues the input. It shows as a queue chip and never lands
  // as this send's user.message, so an echo would never reconcile.
  it("drops the echo and the start cue when a send to a waiting session is queued", async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue({ ok: true, queued: true });
    renderConversation(
      baseSession({ provider: "opencode", state: "waiting" }),
      [
        event("m1", "message.completed", "Which scope?", "2026-05-12T15:00:01.000Z"),
        event("u1", "user.message", "clean up old worktrees", "2026-05-12T15:00:00.000Z"),
      ],
      { onSendSessionInput: send },
    );
    fireEvent.change(screen.getByLabelText("Chat prompt"), {
      target: { value: "all good, thanks" },
    });
    fireEvent.keyDown(screen.getByLabelText("Chat prompt"), { key: "Enter" });

    // Past the cue's reveal delay, so a cue left counting would be on screen.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(650);
    });
    expect(send).toHaveBeenCalledOnce();
    expect(screen.queryByText("all good, thanks")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
  });

  it("yields the post-send Thinking state to the first visible assistant text", () => {
    vi.useFakeTimers();
    const previousTurn = [
      event("m1", "message.completed", "Done.", "2026-05-12T15:00:01.000Z"),
      event("u1", "user.message", "do a thing", "2026-05-12T15:00:00.000Z"),
    ];
    const baseProps = {
      isLogOpen: false,
      onSendSessionInput: vi.fn(() => new Promise<never>(() => {})),
      onTerminateSession: vi.fn().mockResolvedValue(undefined),
      onClearSession: vi.fn().mockResolvedValue(undefined),
      onToggleLog: vi.fn(),
      project,
      rawOutputs: [],
      review: reviewStub(),
      session: baseSession({ provider: "codex", state: "running" }),
      workspace,
    };

    const { rerender } = render(<SessionConversation {...baseProps} events={previousTurn} />);
    fireEvent.change(screen.getByLabelText("Chat prompt"), {
      target: { value: "and now the tests" },
    });
    fireEvent.keyDown(screen.getByLabelText("Chat prompt"), { key: "Enter" });
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();

    // The provider takes over: the user bubble lands and the answer streams.
    const answering = [
      event("d1", "message.delta", "Writing them now", "2026-05-12T15:00:04.000Z"),
      event("u2", "user.message", "and now the tests", "2026-05-12T15:00:03.000Z"),
      ...previousTurn,
    ];
    // No timer advance: answer text is the frame the reader was waiting for,
    // so the cue yields it on the same commit rather than dissolving over it.
    rerender(<SessionConversation {...baseProps} events={answering} />);

    expect(screen.getByText("Writing them now")).toBeInTheDocument();
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    expect(screen.queryByTestId("thinking-indicator")).toBeNull();
  });

  it("never puts the cue up when the send itself fails inside the first beat", async () => {
    const failingSend = vi.fn().mockRejectedValue(new Error("Workspace archive is in progress"));
    // The first beat's floor is a `setTimeout`, so it is advanced rather than
    // waited out; the send's rejection settles on the same flush.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(
      <SessionConversation
        events={[event("u1", "user.message", "do a thing", "2026-05-12T15:00:00.000Z")]}
        isLogOpen={false}
        onSendSessionInput={failingSend}
        onTerminateSession={vi.fn().mockResolvedValue(undefined)}
        onClearSession={vi.fn().mockResolvedValue(undefined)}
        onToggleLog={vi.fn()}
        project={project}
        rawOutputs={[]}
        review={reviewStub()}
        session={baseSession({ provider: "codex", state: "complete" })}
        workspace={workspace}
      />,
    );

    fireEvent.change(screen.getByLabelText("Chat prompt"), {
      target: { value: "and now the tests" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send follow-up" }));
    expect(screen.getByText("and now the tests")).toBeInTheDocument();

    // The failed action uses the shared toast and leaves the draft in place.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(toastSnapshot()?.message).toBe("Workspace archive is in progress");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // A send that failed inside the 650ms floor never opened a beat, so there
    // is nothing to take down — and nothing to take down later either.
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
  });
  it("hides oversized-payload truncation markers from chat", () => {
    renderConversation(baseSession({ state: "complete" }), [
      event("e2", "error", "event payload truncated", "2026-05-12T15:00:01.000Z", {
        truncatedEventId: "truncated-1",
        originalSize: 70_000,
      }),
      event("e1", "message.completed", "Done", "2026-05-12T15:00:00.000Z"),
      event("u1", "user.message", "summarize this repo", "2026-05-12T14:59:59.000Z"),
    ]);

    expect(screen.queryByText("event payload truncated")).not.toBeInTheDocument();
    expect(screen.getByText("Done")).toBeInTheDocument();
  });

  it("renders a chip per queued follow-up and cancels through the IPC callback", () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const queuedAt = "2026-05-12T15:30:30.000Z";
    const pending: PendingMessage[] = [
      {
        id: "queued-1",
        sessionId: "session-a",
        content: "add tests for the queue",
        agentMode: "auto",
        queuedAt,
      },
      {
        id: "queued-2",
        sessionId: "session-a",
        content: "then run lint",
        agentMode: "auto",
        queuedAt,
      },
    ];

    renderConversation(baseSession({ state: "running" }), [], {
      pendingMessages: pending,
      onCancelQueuedMessage: onCancel,
    });

    expect(screen.getByText("add tests for the queue")).toBeInTheDocument();
    expect(screen.getByText("then run lint")).toBeInTheDocument();

    const queue = screen.getByRole("list", { name: "Queued follow-ups" });
    const composer = screen.getByTestId("session-input");
    expect(composer).not.toContainElement(queue);
    const composerStack = screen.getByRole("form", { name: "Session composer" });
    expect(composerStack).toContainElement(queue);
    expect(composerStack).toContainElement(composer);

    const removeButtons = screen.getAllByRole("button", { name: "Cancel queued follow-up" });
    expect(removeButtons).toHaveLength(2);

    fireEvent.click(removeButtons[0]);
    expect(onCancel).toHaveBeenCalledWith("session-a", "queued-1");
  });

  it("stops and sends a queued follow-up immediately from its queue row", async () => {
    let resolveSend: (() => void) | undefined;
    const onSendQueuedMessageNow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const pending: PendingMessage[] = [
      {
        id: "queued-1",
        sessionId: "session-a",
        content: "use the simpler approach",
        agentMode: "auto",
        queuedAt: "2026-05-12T15:30:30.000Z",
      },
    ];

    renderConversation(baseSession({ state: "running" }), [], {
      pendingMessages: pending,
      onSendQueuedMessageNow,
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Send queued follow-up: use the simpler approach",
      }),
    );

    await waitFor(() =>
      expect(onSendQueuedMessageNow).toHaveBeenCalledWith("session-a", "queued-1", "interrupt"),
    );
    expect(screen.getByRole("button", { name: "Stop chat" })).toBeDisabled();

    resolveSend?.();
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop chat" })).toBeEnabled());
  });

  it("steers an eligible queued follow-up without stopping its Codex turn", async () => {
    const onSendQueuedMessageNow = vi.fn().mockResolvedValue(undefined);
    const pending: PendingMessage[] = [
      {
        id: "queued-1",
        sessionId: "session-a",
        content: "Focus on the smallest change",
        agentMode: "auto",
        queuedAt: "2026-05-12T15:30:30.000Z",
      },
    ];

    renderConversation(baseSession({ state: "running" }), [], {
      pendingMessages: pending,
      onSendQueuedMessageNow,
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Steer queued follow-up: Focus on the smallest change",
      }),
    );

    await waitFor(() =>
      expect(onSendQueuedMessageNow).toHaveBeenCalledWith("session-a", "queued-1", "steer"),
    );
    expect(screen.getByRole("button", { name: "Stop chat" })).toBeEnabled();
  });

  it("offers Steer for a compatible Claude follow-up", () => {
    renderConversation(
      baseSession({
        provider: "claude",
        modelId: "claude-sonnet-5-5",
        reasoningEffort: "high",
        agentMode: "auto",
        state: "running",
      }),
      [],
      {
        pendingMessages: [
          {
            id: "queued-1",
            sessionId: "session-a",
            content: "Keep the current tool running",
            modelId: "claude-sonnet-5-5",
            reasoningEffort: "high",
            agentMode: "auto",
            queuedAt: "2026-05-12T15:30:30.000Z",
          },
        ],
      },
    );

    expect(
      screen.getByRole("button", {
        name: "Steer queued follow-up: Keep the current tool running",
      }),
    ).toBeInTheDocument();
  });

  it.each([
    ["model", { modelId: "gpt-5.5" }],
    ["reasoning effort", { reasoningEffort: "high" as const }],
  ])("hides Steer when the queued %s does not match the active turn", (_field, override) => {
    renderConversation(baseSession({ state: "running" }), [], {
      pendingMessages: [
        {
          id: "queued-1",
          sessionId: "session-a",
          content: "Use the existing helper",
          agentMode: "auto",
          queuedAt: "2026-05-12T15:30:30.000Z",
          ...override,
        },
      ],
    });

    expect(
      screen.queryByRole("button", {
        name: "Steer queued follow-up: Use the existing helper",
      }),
    ).not.toBeInTheDocument();
  });

  it("hides Steer when the running provider cannot accept it", () => {
    renderConversation(baseSession({ provider: "cursor", state: "running" }), [], {
      pendingMessages: [
        {
          id: "queued-1",
          sessionId: "session-a",
          content: "Use the existing helper",
          agentMode: "auto",
          queuedAt: "2026-05-12T15:30:30.000Z",
        },
      ],
    });

    expect(
      screen.queryByRole("button", { name: "Steer queued follow-up: Use the existing helper" }),
    ).not.toBeInTheDocument();
  });

  it("keeps a queued follow-up visible after a failed steer", async () => {
    renderConversation(baseSession({ state: "running" }), [], {
      pendingMessages: [
        {
          id: "queued-1",
          sessionId: "session-a",
          content: "Keep the tool running",
          agentMode: "auto",
          queuedAt: "2026-05-12T15:30:30.000Z",
        },
      ],
      onSendQueuedMessageNow: vi.fn().mockRejectedValue(new Error("turn already completed")),
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Steer queued follow-up: Keep the tool running" }),
    );

    await waitFor(() => expect(toastSnapshot()?.message).toBe("turn already completed"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Queued follow-up: Keep the tool running")).toBeInTheDocument();
  });

  it("queued chips are keyboard-focusable and Backspace/Delete cancels them", () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const queuedAt = "2026-05-12T15:30:30.000Z";
    const pending: PendingMessage[] = [
      { id: "queued-1", sessionId: "session-a", content: "first", agentMode: "auto", queuedAt },
      { id: "queued-2", sessionId: "session-a", content: "second", agentMode: "auto", queuedAt },
    ];

    renderConversation(baseSession({ state: "running" }), [], {
      pendingMessages: pending,
      onCancelQueuedMessage: onCancel,
    });

    const firstChip = screen.getByLabelText("Queued follow-up: first");
    const secondChip = screen.getByLabelText("Queued follow-up: second");
    expect(firstChip).toHaveAttribute("tabindex", "0");
    expect(secondChip).toHaveAttribute("tabindex", "0");

    firstChip.focus();
    fireEvent.keyDown(firstChip, { key: "Backspace" });
    expect(onCancel).toHaveBeenCalledWith("session-a", "queued-1");

    secondChip.focus();
    fireEvent.keyDown(secondChip, { key: "Delete" });
    expect(onCancel).toHaveBeenCalledWith("session-a", "queued-2");
  });

  // Regression: until the first message.delta/message.completed/command.started
  // landed, the chat fell back to rendering buildTerminalTranscript(rawOutputs)
  // — a giant gray <pre> dump of the provider's stream-json (8 KB Claude
  // `system`/`init` payload + rate_limit_event). The fix counts the
  // `session.streaming` one-shot beacon as "renderable content" so the dump
  // never reaches the user during the pre-answer thinking window.
  it("suppresses the raw-stdout transcript once session.streaming fires", () => {
    const sess = baseSession({ id: "session-a", state: "running" });
    const userEvent: TimelineEvent = event(
      "u1",
      "user.message",
      "explore",
      "2026-05-12T15:00:00.000Z",
    );
    const streamingBeacon: TimelineEvent = {
      id: "ss-1",
      sessionId: sess.id,
      type: "session.streaming",
      message: "",
      payload: {},
      createdAt: "2026-05-12T15:00:00.500Z",
    };
    // Two raw chunks that together exceed an 8 KB stream-json line without
    // ever forming a complete `{...}` parseable object. `buildTerminalTranscript`
    // hides whole-line JSON via tryParseJsonObject; chunks that arrive
    // mid-line (no trailing newline) survive the filter and end up dumped
    // verbatim — that's the exact scenario the user hit when Claude's first
    // 8 KB system-init blob streamed in across nine partial PTY reads.
    const rawOutputs: RawProviderOutput[] = [
      {
        id: "r1",
        sessionId: sess.id,
        stream: "stdout",
        content: '{"type":"system","subtype":"init","cwd":"/x","tools":["A"',
        createdAt: "2026-05-12T15:00:00.700Z",
      },
    ];

    const baseProps = {
      isLogOpen: false,
      onSendSessionInput: vi.fn().mockResolvedValue(undefined),
      onTerminateSession: vi.fn().mockResolvedValue(undefined),
      onClearSession: vi.fn().mockResolvedValue(undefined),
      onToggleLog: vi.fn(),
      project,
      review: reviewStub(),
      session: sess,
      workspace,
    } as const;

    // Without the beacon: transcript fallback should appear so the existing
    // behaviour for non-stream-json providers (where raw stdout IS the
    // human-readable output) keeps working.
    render(<SessionConversation {...baseProps} events={[userEvent]} rawOutputs={rawOutputs} />);
    expect(screen.getByTestId("terminal-transcript")).toBeInTheDocument();
    cleanup();

    // With the beacon: transcript suppressed even though the user hasn't seen
    // any normalized text yet. The chat shows an empty/Thinking state instead
    // of the JSON wall.
    render(
      <SessionConversation
        {...baseProps}
        events={[streamingBeacon, userEvent]}
        rawOutputs={rawOutputs}
      />,
    );
    expect(screen.queryByTestId("terminal-transcript")).toBeNull();
  });
});
