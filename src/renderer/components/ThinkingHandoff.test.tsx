import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  baseSession,
  conversationElement,
  event,
  workspace,
} from "../../test/sessionConversationTestHarness.js";
import { resolveChatVerbosity } from "../lib/uiPreferences.js";
import { AgentActivity } from "./AgentActivity.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each(["chat", "agent"])("%s thinking handoff", (surface) => {
  it.each([1, 2, 3, 4] as const)(
    "keeps a single plain label and accessible summary at level %i",
    (level) => {
      vi.useFakeTimers();
      const start = Date.parse("2026-05-12T15:30:00Z");
      vi.setSystemTime(start);
      const at = (ms: number) => new Date(start + ms).toISOString();
      const agent = surface === "agent";
      const session = baseSession({ state: "running", provider: "claude", startedAt: at(0) });
      const { toolCallsDisplay, toolCallGroupsExpanded, thinkingDisplay } =
        resolveChatVerbosity(level);
      const options = {
        defaultToolCallsDisplay: toolCallsDisplay,
        defaultToolCallGroupsExpanded: toolCallGroupsExpanded,
        thinkingDisplay,
      };
      const parent = agent ? { parent_tool_use_id: "task" } : {};
      const events = [
        agent
          ? event("start", "command.started", "Task", at(0), {
              id: "task",
              name: "Task",
              input: { description: "Check layout", prompt: "Read layout.ts" },
            })
          : event("start", "user.message", "Check layout", at(0)),
      ];
      const pane = () =>
        agent ? (
          <AgentActivity
            {...options}
            events={[...events]}
            parentSession={session}
            parentToolUseId="task"
            workspace={workspace}
          />
        ) : (
          conversationElement(session, [...events], options)
        );
      const { rerender } = render(pane());
      const advance = (ms: number) =>
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      advance(900);
      expect(screen.getByText("Thinking")).toHaveClass("thinking-label");

      const summary = "Checking the layout.";
      events.unshift(
        event("summary", "message.delta", summary, at(900), { ...parent, thinking: true }),
      );
      rerender(pane());
      expect(screen.queryByTestId("thinking-indicator")).toBeNull();
      expect(screen.getByText("Thinking")).toHaveClass("thinking-label");
      expect(screen.getByTestId("turn-block-body").innerHTML).not.toContain("activity-icon-slot");
      expect(screen.queryByRole("button", { name: /^Working/ })).toBeNull();
      if (level < 4) {
        const toggle = screen.getByRole("button", { name: "Thinking" });
        expect(toggle).toHaveAttribute("aria-expanded", "false");
        if (level < 3) expect(screen.queryByText(summary)).toBeNull();
        else expect(screen.getByLabelText("Thinking preview")).toHaveTextContent(summary);
        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute("aria-expanded", "true");
      }
      expect(screen.getByText(summary)).toBeInTheDocument();

      advance(100);
      events.unshift(
        event("read", "command.started", "Read", at(1000), {
          ...parent,
          id: "read",
          name: "Read",
          input: { file_path: "layout.ts" },
        }),
      );
      rerender(pane());
      expect(screen.queryByText("Thinking")).toBeNull();
      advance(100);
      events.unshift(
        event("done", "command.completed", "tool_result", at(1100), {
          ...parent,
          tool_use_id: "read",
          content: "Layout found",
        }),
      );
      rerender(pane());
      advance(649);
      expect(screen.queryByText("Thinking")).toBeNull();
      advance(1);
      expect(screen.getByText("Thinking")).toHaveClass("thinking-label");
      expect(screen.getByRole("article", { name: "Thinking" })).toBeInTheDocument();
      expect(screen.getByTestId("turn-block-body").innerHTML).not.toContain("lucide-brain");
    },
  );
});
