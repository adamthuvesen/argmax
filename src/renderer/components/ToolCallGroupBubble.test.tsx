import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildToolCallGroup, type ToolCall } from "../lib/toolCalls.js";
import type { ActivityMember } from "../lib/turnChildren.js";
import { ToolCallGroupBubble } from "./ToolCallGroupBubble.js";
import { ActivityBeatContext } from "../lib/activityBeat.js";
import { CLAUSE_DWELL_MS } from "../lib/pacedHeadline.js";
import { ThoughtBlock } from "./ThoughtBlock.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("observed activity", () => {
  it("keeps the Argmax mascot on browser activity summaries and rows", () => {
    const browser = tool("browser", {
      name: "mcp__argmax__browser_click",
      completionObserved: true,
      activity: { version: 1, kind: "tool", evidence: "tool", targets: [] },
    });
    render(<ToolCallGroupBubble compact group={buildToolCallGroup([browser])} />);
    expect(screen.getByRole("img", { name: "Argmax" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Used a tool" }));
    expect(screen.getAllByRole("img", { name: "Argmax" })).toHaveLength(2);
    expect(screen.queryByRole("img", { name: "Computer use" })).not.toBeInTheDocument();
  });
  it("updates a live action and preserves disclosure after its result arrives", () => {
    const read = tool("read", {
      completionObserved: true,
      activity: { version: 1, kind: "read", evidence: "tool", targets: ["/repo/read.ts"] },
    });
    const edit = tool("edit", {
      name: "Edit",
      status: "running",
      completionObserved: false,
      activity: { version: 1, kind: "edit", evidence: "tool", targets: ["/repo/edit.ts"] },
    });
    const { rerender } = render(
      <ToolCallGroupBubble compact group={buildToolCallGroup([read, edit])} />,
    );
    // The accessible name includes the exact action.
    const header = screen.getByRole("button", {
      name: "Read a file, editing a file: Editing edit.ts",
    });
    fireEvent.click(header);
    expect(screen.getByRole("button", { name: "Editing edit.ts" })).toBeInTheDocument();
    rerender(
      <ToolCallGroupBubble
        compact
        group={buildToolCallGroup([read, { ...edit, status: "done", completionObserved: true }])}
      />,
    );
    expect(screen.getByRole("button", { name: "Read a file, edited a file" })).toBe(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
  });

  it("does not call failed or uncertain work successful in a mixed group", () => {
    const edit = tool("edit", {
      status: "error",
      activity: { version: 1, kind: "edit", evidence: "tool", targets: [] },
    });
    const read = tool("read", {
      completionObserved: false,
      activity: { version: 1, kind: "read", evidence: "tool", targets: [] },
    });
    render(<ToolCallGroupBubble compact group={buildToolCallGroup([edit, read])} />);
    expect(screen.getByRole("button", { name: "File change failed, file read" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

function tool(id: string, overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id,
    toolUseId: id,
    name: "Read",
    inputPreview: `${id}.ts`,
    inputFull: { file_path: `/repo/${id}.ts` },
    output: `Contents of ${id}`,
    status: "done",
    createdAt: "2026-09-05T12:00:00.000Z",
    completedAt: "2026-09-05T12:00:01.000Z",
    error: null,
    ...overrides,
  };
}

describe("ToolCallGroupBubble", () => {
  it("opens compact rows before their output and keeps the group open as work finishes", () => {
    const first = tool("first");
    const second = tool("second", { status: "running", completedAt: null });
    const { rerender } = render(
      <ToolCallGroupBubble group={buildToolCallGroup([first, second])} />,
    );

    const header = screen.getByRole("button", { name: /^Read files/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Read first.ts" })).toBeNull();
    fireEvent.click(header);
    expect(screen.getByRole("button", { name: "Read first.ts" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText("Contents of first")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Read first.ts" }));
    expect(screen.getByText("Contents of first")).toBeInTheDocument();

    rerender(
      <ToolCallGroupBubble group={buildToolCallGroup([first, { ...second, status: "done" }])} />,
    );
    expect(screen.getByRole("button", { name: "Read 2 files" })).toBe(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Contents of first")).toBeInTheDocument();
  });

  it("bounds a giant expanded group and reveals older tool rows", () => {
    const tools = Array.from({ length: 80 }, (_, index) => tool(`tool-${index}`));
    render(<ToolCallGroupBubble compact group={buildToolCallGroup(tools)} />);

    fireEvent.click(screen.getByRole("button", { name: "Read 80 files" }));
    expect(screen.getByRole("button", { name: "Read tool-79.ts" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Read tool-0.ts" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Show earlier tool calls/ }));
    expect(screen.getByRole("button", { name: "Read tool-32.ts" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Show earlier tool calls/ }));
    expect(screen.getByRole("button", { name: "Read tool-0.ts" })).toBeInTheDocument();
  });

  it("preserves a reader's expansion when one call grows into a group", () => {
    const first = tool("first");
    const { rerender } = render(<ToolCallGroupBubble group={buildToolCallGroup([first])} />);
    expect(screen.queryByRole("button", { name: "Read a file" })).toBeNull();
    const singletonRow = screen.getByRole("button", { name: "Read first.ts" });
    const mountedGroup = screen.getByTestId("tool-call-group");
    expect(mountedGroup).toContainElement(singletonRow);
    // oxlint-disable-next-line argmax/no-node-access -- the group node has no role; the test identifies it as the row's grandparent
    expect(singletonRow.parentElement?.parentElement).toBe(mountedGroup);
    fireEvent.click(singletonRow);
    expect(screen.getByText("Contents of first")).toBeInTheDocument();

    rerender(<ToolCallGroupBubble group={buildToolCallGroup([first, tool("second")])} />);
    const groupHeader = screen.getByRole("button", { name: "Read 2 files" });
    expect(screen.getByTestId("tool-call-group")).toBe(mountedGroup);
    expect(mountedGroup).toContainElement(groupHeader);
    // oxlint-disable-next-line argmax/no-node-access -- the header must stay a direct child of the same mounted group node
    expect(groupHeader.parentElement).toBe(mountedGroup);
    expect(groupHeader).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Read first.ts" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("Contents of first")).toBeInTheDocument();
  });

  it("keeps a compact single command quiet until each disclosure is opened", () => {
    const command = tool("command", {
      name: "Bash",
      inputPreview: "npm test -- --runInBand",
      inputFull: { command: "npm test -- --runInBand" },
      output: "Tests passed",
    });
    const { rerender } = render(
      <ToolCallGroupBubble compact group={buildToolCallGroup([command])} />,
    );

    const header = screen.getByRole("button", { name: "Ran a command" });
    expect(screen.queryByRole("button", { name: "Ran npm test -- --runInBand" })).toBeNull();
    expect(screen.queryByText("Tests passed")).toBeNull();

    fireEvent.click(header);
    const commandRow = screen.getByRole("button", { name: "Ran npm test -- --runInBand" });
    expect(commandRow).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Tests passed")).toBeNull();
    fireEvent.click(commandRow);
    expect(screen.getByText("Tests passed")).toBeInTheDocument();

    rerender(<ToolCallGroupBubble compact group={buildToolCallGroup([command, tool("second")])} />);
    expect(screen.getByRole("button", { name: "Read a file, ran a command" })).toBe(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Tests passed")).toBeInTheDocument();
  });

  it("keeps the receipt visible and names the live call for assistive technology", () => {
    const running = tool("second", { status: "running", completedAt: null });
    render(<ToolCallGroupBubble compact group={buildToolCallGroup([tool("first"), running])} />);

    expect(screen.getByRole("button", { name: "Read files: Reading second.ts" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByTestId("tool-call-group-header")).toHaveTextContent(/^Read files$/);
    expect(screen.queryByRole("button", { name: "Read second.ts" })).toBeNull();
  });

  it("captions the call holding the beat when the provider never reports it running", () => {
    // OpenCode, Grok and Codex report start and finish together.
    const settled = tool("second");
    render(
      <ActivityBeatContext.Provider value="second">
        <ToolCallGroupBubble compact group={buildToolCallGroup([tool("first"), settled])} />
      </ActivityBeatContext.Provider>,
    );

    // Holding the beat also means the tally waits: a counted headline would
    // tick up in place while the run is still going.
    expect(screen.getByRole("button", { name: "Read files: Read second.ts" })).toBeInTheDocument();
  });

  it("names a compact failure without exposing its arguments or output", () => {
    const failed = tool("failed", {
      name: "Bash",
      inputPreview: "npm test",
      inputFull: { command: "npm test" },
      status: "error",
      error: "Tests failed",
    });
    render(<ToolCallGroupBubble compact group={buildToolCallGroup([failed])} />);

    const header = screen.getByRole("button", { name: "Ran a command · Tool failed" });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Tests failed")).not.toBeInTheDocument();
    expect(screen.queryByText("npm test")).toBeNull();
  });

  it("keeps mixed thought and tool activity behind one disclosure", () => {
    const command = tool("command", {
      name: "Bash",
      inputPreview: "git status --short",
      inputFull: { command: "git status --short" },
    });
    const activityMembers: ActivityMember[] = [
      { kind: "thought", id: "thought", node: <span>Weighing options.</span> },
      { kind: "tools", id: "command", tools: [command] },
    ];
    render(
      <ToolCallGroupBubble
        compact
        disclosureId="session-test"
        group={buildToolCallGroup([command])}
        activityMembers={activityMembers}
      />,
    );

    const header = screen.getByRole("button", { name: "Ran a command" });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(header).toHaveAttribute("aria-controls", "session-test-thought");
    expect(screen.queryByText("Weighing options.")).toBeNull();

    fireEvent.click(header);

    expect(screen.getByText("Weighing options.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ran git status --short" })).toBeInTheDocument();
  });

  it.each([false, true])("keeps thought-only activity to one disclosure (live=%s)", (live) => {
    render(
      <ToolCallGroupBubble
        compact
        group={buildToolCallGroup([])}
        activityMembers={[
          {
            kind: "thought",
            id: "thought",
            live,
            node: (
              <ThoughtBlock live={live} previewText="Working" durationMs={5000}>
                Working
              </ThoughtBlock>
            ),
          },
        ]}
      />,
    );

    const disclosure = screen.getByRole("button", { name: live ? "Thinking" : "Thought 5s" });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    if (!live) fireEvent.click(disclosure);
    expect(screen.getByText("Working")).toBeInTheDocument();
  });

  it("holds the edit total back until the group stops working", () => {
    const edit = tool("edit", {
      name: "Edit",
      inputPreview: "first.ts",
      inputFull: {
        file_path: "/repo/first.ts",
        old_string: "old one\nold two",
        new_string: "new one\nnew two",
      },
    });
    const running = tool("running", { status: "running", completedAt: null });
    const { rerender } = render(
      <ToolCallGroupBubble group={buildToolCallGroup([edit, running])} />,
    );

    // A still-growing count would read as the finality of a result; the
    // headline says the group is working instead.
    expect(screen.getByRole("button", { busy: true })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Group edits:/ })).toBeNull();

    rerender(
      <ToolCallGroupBubble group={buildToolCallGroup([edit, { ...running, status: "done" }])} />,
    );

    expect(screen.queryByRole("button", { busy: true })).toBeNull();
    expect(
      screen.getByRole("img", { name: "Group edits: 2 lines added, 2 lines removed" }),
    ).toBeInTheDocument();
  });

  it("keeps cumulative edit totals on the group header as interleaved tools arrive", () => {
    const firstEdit = tool("first-edit", {
      name: "Edit",
      inputPreview: "first.ts",
      inputFull: {
        file_path: "/repo/first.ts",
        old_string: "old one\nold two",
        new_string: "new one\nnew two",
      },
    });
    const secondEdit = tool("second-edit", {
      name: "Write",
      inputPreview: "second.ts",
      inputFull: {
        file_path: "/repo/second.ts",
        content: "one\ntwo\nthree",
      },
      completionObserved: false,
    });
    const firstRead = tool("first-read");
    const secondRead = tool("second-read");
    const { rerender } = render(
      <ToolCallGroupBubble group={buildToolCallGroup([firstRead, firstEdit, secondRead])} />,
    );

    const header = screen.getByRole("button", { name: "Edited a file, read 2 files" });
    const initialStat = screen.getByRole("img", {
      name: "Group edits: 2 lines added, 2 lines removed",
    });
    expect(header).toContainElement(initialStat);
    expect(initialStat).toHaveTextContent("+2");
    expect(initialStat).toHaveTextContent("−2");
    expect(initialStat).not.toHaveTextContent("files");

    fireEvent.click(header);
    expect(screen.getAllByRole("img", { name: /Group edits:/ })).toHaveLength(1);
    expect(header).toContainElement(initialStat);

    rerender(
      <ToolCallGroupBubble
        group={buildToolCallGroup([firstRead, firstEdit, secondRead, secondEdit])}
      />,
    );
    const updatedHeader = screen.getByRole("button", { name: "Edited 2 files, read 2 files" });
    expect(
      screen.getByRole("img", {
        name: "Group edits: 2 lines added, 2 lines removed",
      }),
    ).toBeInTheDocument();

    rerender(
      <ToolCallGroupBubble
        group={buildToolCallGroup([
          firstRead,
          firstEdit,
          secondRead,
          { ...secondEdit, completionObserved: true },
        ])}
      />,
    );
    const updatedStat = screen.getByRole("img", {
      name: "Group edits: 5 lines added, 2 lines removed",
    });
    expect(updatedHeader).toBe(header);
    expect(updatedHeader).toContainElement(updatedStat);
    expect(screen.getAllByRole("img", { name: /Group edits:/ })).toHaveLength(1);
  });

  it("keeps a fast action caption for a 600ms minimum dwell without faking its status", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));
    const first = tool("first");
    const second = tool("second", { status: "running", completedAt: null });
    const { rerender } = render(
      <ToolCallGroupBubble group={buildToolCallGroup([first, second])} />,
    );

    const header = screen.getByRole("button", { name: "Read files: Read second.ts" });
    expect(screen.getByTestId("tool-call-group")).toContainElement(header);
    // oxlint-disable-next-line argmax/no-node-access -- data-status lives on the header's direct parent; a descendant match would miss a misplaced attribute
    expect(header.parentElement).toHaveAttribute("data-status", "running");
    await act(() => vi.advanceTimersByTime(200));

    rerender(
      <ToolCallGroupBubble
        group={buildToolCallGroup([
          { ...first },
          { ...second, status: "done", completedAt: "2026-09-05T12:00:00.200Z" },
        ])}
      />,
    );
    expect(screen.getByRole("button", { name: "Read 2 files: Read second.ts" })).toBe(header);
    // oxlint-disable-next-line argmax/no-node-access -- data-status lives on the header's direct parent
    expect(header.parentElement).toHaveAttribute("data-status", "done");
    expect(screen.queryByRole("button", { busy: true })).toBeNull();

    await act(() => vi.advanceTimersByTime(399));
    expect(
      screen.getByRole("button", { name: "Read 2 files: Read second.ts" }),
    ).toBeInTheDocument();
    await act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("button", { name: "Read 2 files" })).toBe(header);
  });

  it("replaces the settling caption immediately when the next action starts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));
    const first = tool("first");
    const second = tool("second", { status: "running", completedAt: null });
    const { rerender } = render(
      <ToolCallGroupBubble group={buildToolCallGroup([first, second])} />,
    );
    expect(screen.getByRole("button", { name: "Read files: Read second.ts" })).toBeInTheDocument();

    await act(() => vi.advanceTimersByTime(100));
    const third = tool("third", {
      name: "Bash",
      inputPreview: "npm test",
      inputFull: { command: "npm test" },
      status: "running",
      completedAt: null,
    });
    rerender(
      <ToolCallGroupBubble
        group={buildToolCallGroup([{ ...first }, { ...second, status: "done" }, third])}
      />,
    );

    expect(
      screen.getByRole("button", {
        name: "Read files, ran a command: Ran npm test",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Read second\.ts/ })).toBeNull();
  });

  it("does not add a settling caption when completed history first mounts", () => {
    vi.useFakeTimers();
    render(<ToolCallGroupBubble group={buildToolCallGroup([tool("first"), tool("second")])} />);

    expect(screen.getByRole("button", { name: "Read 2 files" })).toBeInTheDocument();
    expect(screen.queryByText("Read second.ts")).toBeNull();
  });

  it("does not add a post-completion delay after an action was visible long enough", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));
    const first = tool("first");
    const second = tool("second", { status: "running", completedAt: null });
    const { rerender } = render(
      <ToolCallGroupBubble group={buildToolCallGroup([first, second])} />,
    );
    await act(() => vi.advanceTimersByTime(700));

    rerender(
      <ToolCallGroupBubble
        group={buildToolCallGroup([{ ...first }, { ...second, status: "done" }])}
      />,
    );

    expect(screen.getByRole("button", { name: "Read 2 files" })).toBeInTheDocument();
    expect(screen.queryByText("Read second.ts")).toBeNull();
  });

  it("shows completed results immediately when reduced motion is requested", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    });
    const first = tool("first");
    const second = tool("second", { status: "running", completedAt: null });
    const { rerender } = render(
      <ToolCallGroupBubble group={buildToolCallGroup([first, second])} />,
    );

    rerender(
      <ToolCallGroupBubble
        group={buildToolCallGroup([{ ...first }, { ...second, status: "done" }])}
      />,
    );
    const header = screen.getByRole("button", { name: "Read 2 files: Read second.ts" });
    expect(screen.getByTestId("tool-call-group")).toContainElement(header);
    // oxlint-disable-next-line argmax/no-node-access -- data-status lives on the header's direct parent
    expect(header.parentElement).toHaveAttribute("data-status", "done");
    expect(screen.queryByRole("button", { busy: true })).toBeNull();
    fireEvent.click(header);
    fireEvent.click(screen.getByRole("button", { name: "Read second.ts" }));
    expect(screen.getByText("Contents of second")).toBeInTheDocument();
  });

  it("keeps mixed failures quiet until their details are expanded", () => {
    const failed = tool("failed", {
      name: "Bash",
      inputPreview: "npm test",
      inputFull: { command: "npm test" },
      status: "error",
      error: "Tests failed",
    });
    render(<ToolCallGroupBubble group={buildToolCallGroup([tool("first"), failed])} />);
    const header = screen.getByRole("button", { name: "Read a file, ran a command" });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Tests failed")).not.toBeInTheDocument();
    fireEvent.click(header);
    fireEvent.click(screen.getByRole("button", { name: "Ran npm test" }));
    expect(screen.getByText("Tests failed")).toBeInTheDocument();
  });

  it("updates expanded output without requiring status or timestamps to change", () => {
    const first = tool("first", { status: "running" });
    const second = tool("second");
    const { rerender } = render(
      <ToolCallGroupBubble
        group={buildToolCallGroup([first, second])}
        defaultExpanded
        defaultToolsExpanded
      />,
    );
    expect(screen.getByText("Contents of first")).toBeInTheDocument();
    rerender(
      <ToolCallGroupBubble
        group={buildToolCallGroup([{ ...first, output: "More output" }, second])}
        defaultExpanded
        defaultToolsExpanded
      />,
    );
    expect(screen.getByText("More output")).toBeInTheDocument();
  });
});

describe("the beat between calls", () => {
  // OpenCode and Grok report a call's start and finish in the same instant
  // (measured medians: 0ms and 4ms), so a rule that only lights a *running*
  // call leaves their tool lines dead and the Thinking cue owning every gap.
  it("coalesces instant calls in place and flushes failure and completion immediately", () => {
    vi.useFakeTimers();
    const first = tool("first");
    const second = tool("second");
    const third = tool("third");
    const receipt = (calls: ToolCall[], active = true) => (
      <ToolCallGroupBubble compact turnActive={active} group={buildToolCallGroup(calls)} />
    );
    const { rerender } = render(receipt([first]));
    const header = screen.getByTestId("tool-call-group-header");
    rerender(receipt([first, second]));
    act(() => {
      vi.advanceTimersByTime(250);
    });
    rerender(receipt([first, second, third]));
    expect(header).toHaveTextContent(/^Read a file$/);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(header).toHaveTextContent(/^Read 3 files$/);
    rerender(receipt([first, second, third, tool("bad", { status: "error" })]));
    expect(header).toHaveTextContent(/Tool failed/);
    rerender(receipt([first, second], false));
    expect(screen.getByTestId("tool-call-group-header")).toBe(header);
    expect(header).toHaveTextContent(/^Read 2 files$/);
  });

  it("defers counts for a newly settled group until the gap ends", () => {
    const landed = tool("landed", { status: "done" });
    render(
      <ActivityBeatContext.Provider value="landed">
        <ToolCallGroupBubble group={buildToolCallGroup([landed, tool("other")])} />
      </ActivityBeatContext.Provider>,
    );
    expect(screen.getByTestId("tool-call-group-eyebrow")).toHaveTextContent(/^Read files$/);
  });

  it("keeps the header mounted when a new clause arrives", () => {
    vi.useFakeTimers();
    const read = tool("read", { status: "running", completedAt: null });
    const second = tool("second", { status: "running", completedAt: null });
    const { rerender } = render(<ToolCallGroupBubble group={buildToolCallGroup([read])} />);
    rerender(<ToolCallGroupBubble group={buildToolCallGroup([read, second])} />);
    const header = screen.getByTestId("tool-call-group-header");
    expect(header).toHaveAttribute("aria-busy", "true");
    const ran = tool("ran", {
      name: "Bash",
      status: "running",
      completedAt: null,
      inputPreview: "npm test",
      inputFull: { command: "npm test" },
    });
    rerender(<ToolCallGroupBubble group={buildToolCallGroup([read, second, ran])} />);
    // The new clause waits out the dwell, so the line is re-worded well after
    // the summary that named it changed.
    act(() => {
      vi.advanceTimersByTime(CLAUSE_DWELL_MS);
    });
    expect(screen.getByTestId("tool-call-group-eyebrow")).toHaveTextContent("command");
    expect(screen.getByTestId("tool-call-group-header")).toBe(header);
    expect(header).toHaveAttribute("aria-busy", "true");
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
  });

  it("leaves a group alone once the beat has moved on", () => {
    render(
      <ActivityBeatContext.Provider value="elsewhere">
        <ToolCallGroupBubble group={buildToolCallGroup([tool("landed"), tool("other")])} />
      </ActivityBeatContext.Provider>,
    );
    expect(screen.getByTestId("tool-call-group-eyebrow")).toHaveTextContent(/^Read 2 files$/);
  });
});
