import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import type { SessionSummary, WorkspaceSummary } from "../shared/types.js";
import { LAUNCHER_TITLE, SIDE_CHAT_TITLE } from "./lib/launcherTitle.js";
import {
  archiveWorkspace,
  createScratchWorkspace,
  dashboardDeltaListener,
  launchProvider,
  mockDashboardSnapshot,
  setupAppTestMocks,
  snapshot,
  terminateProvider,
} from "../test/appTestHarness.js";
import { FIXED_NOW_ISO, freezeClock } from "../test/fixedClock.js";

freezeClock();

describe("App side chat launcher", () => {
  beforeEach(() => {
    setupAppTestMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("launches a repo-less side chat from Chat on the mode chip", async () => {
    render(<App />);
    const input = await screen.findByLabelText("Task prompt");

    fireEvent.keyDown(input, { key: "Tab" });

    expect(screen.getByRole("button", { name: "Chat mode" })).toHaveTextContent("Chat");
    expect(await screen.findByText(SIDE_CHAT_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch project" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch branch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Worktree" })).toBeNull();

    fireEvent.change(input, {
      target: { value: "Explain vector clocks" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));

    await waitFor(() => expect(createScratchWorkspace).toHaveBeenCalledTimes(1));
    expect(createScratchWorkspace).toHaveBeenCalledWith({
      taskLabel: "Explain vector clocks",
      kind: null,
    });
    await waitFor(() => expect(launchProvider).toHaveBeenCalledTimes(1));
    expect(launchProvider.mock.calls[0]?.[0]).toMatchObject({
      prompt: "Explain vector clocks",
      agentMode: "auto",
    });
  });

  it("stops a fresh docked side chat without replacing or archiving the parent view", async () => {
    const scratch: WorkspaceSummary = {
      ...snapshot.workspaces[0],
      id: "workspace-docked-chat",
      projectId: "scratch-side-chats",
      taskLabel: "Explore this idea",
      kind: "scratch",
      sharedWorkspace: true,
      path: "/tmp/side-chats/workspace-docked-chat",
    };
    const child: SessionSummary = {
      ...snapshot.sessions[0],
      id: "session-docked-chat",
      workspaceId: scratch.id,
      prompt: "Explore this idea",
      state: "running",
      startedAt: FIXED_NOW_ISO,
      completedAt: null,
      launchKind: "user",
    };
    createScratchWorkspace.mockResolvedValue(scratch);
    launchProvider.mockResolvedValue(child);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    expect(await screen.findByText("Dashboard ready.")).toBeVisible();
    fireEvent.keyDown(document, { key: "b", metaKey: true });
    await act(async () => {});
    const review = await screen.findByRole("complementary", { name: "Review panel" });
    fireEvent.click(within(review).getByRole("button", { name: "New workspace tab" }));
    fireEvent.click(within(review).getByRole("button", { name: "Side chat" }));
    fireEvent.change(within(review).getByRole("textbox", { name: "Side chat message" }), {
      target: { value: child.prompt },
    });
    fireEvent.click(within(review).getByRole("button", { name: "Start side chat" }));
    const stop = await within(review).findByRole("button", { name: "Stop chat" });
    expect(screen.getByText("Dashboard ready.")).toBeVisible();
    fireEvent.click(stop);
    await waitFor(() => expect(terminateProvider).toHaveBeenCalledWith(child.id));
    await waitFor(() => expect(screen.getByText("Dashboard ready.")).toBeVisible());
    expect(screen.queryByLabelText("Task prompt")).not.toBeInTheDocument();
    expect(archiveWorkspace).not.toHaveBeenCalled();
  });

  it("returns to a project session when cycling Chat back to Auto", async () => {
    render(<App />);
    const input = await screen.findByLabelText("Task prompt");

    fireEvent.keyDown(input, { key: "Tab" });
    await screen.findByText(SIDE_CHAT_TITLE);

    fireEvent.keyDown(input, { key: "Tab" });

    expect(await screen.findByText(LAUNCHER_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Chat mode" })).toBeNull();
    expect(screen.getByRole("button", { name: "Switch project" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch branch" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Worktree" })).toBeInTheDocument();
  });

  it("keeps Chat out of the project picker", async () => {
    render(<App />);
    await screen.findByLabelText("Task prompt");

    fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
    const picker = screen.getByRole("listbox", { name: "Select project" });
    expect(within(picker).queryByRole("button", { name: "Chat" })).toBeNull();
  });

  it("opens the launcher pre-set to chat mode from the sidebar's Chat group", async () => {
    render(<App />);
    await screen.findByLabelText("Task prompt");
    expect(screen.queryByText(SIDE_CHAT_TITLE)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New chat without a repository" }));

    expect(await screen.findByText(SIDE_CHAT_TITLE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Chat mode" })).toHaveTextContent("Chat");
  });

  it("archives stray details-popup workspaces on boot", async () => {
    mockDashboardSnapshot({
      ...snapshot,
      workspaces: [
        ...snapshot.workspaces,
        {
          id: "workspace-stray-popup",
          projectId: "scratch-side-chats",
          taskLabel: "More details",
          branch: "main",
          baseRef: "main",
          path: "/tmp/side-chats/workspace-stray-popup",
          state: "complete",
          sharedWorkspace: true,
          kind: "popup",
          dirty: false,
          changedFiles: 0,
          lastActivityAt: "2026-05-08T15:54:00.000Z",
          pinned: false,
          priorityDismissedAt: null,
          priorityAddedAt: null,
          prState: null,
          prNumber: null,
          icon: null,
          iconColor: null,
          prCreatedAt: null,
          prMergedAt: null,
          prCheckState: null,
          prActivityAt: null,
        },
      ],
    });

    render(<App />);
    await screen.findByLabelText("Task prompt");

    await waitFor(() =>
      expect(archiveWorkspace).toHaveBeenCalledWith({
        workspaceId: "workspace-stray-popup",
        force: true,
      }),
    );
  });

  it("never sweeps the details popup it is mid-launching when its delta lands early", async () => {
    window.localStorage.setItem("argmax.permissionMode", "ask-each-time");
    // The backend publishes the scratch row before createScratch returns, so a
    // dashboard delta can arrive while providers.launch is still awaited. The
    // sweep must treat that row as claimed, not as a crash stray.
    const popupWorkspace: WorkspaceSummary = {
      ...snapshot.workspaces[0],
      id: "workspace-popup-live",
      projectId: "scratch-side-chats",
      taskLabel: "More details",
      path: "/tmp/side-chats/workspace-popup-live",
      state: "created",
      sharedWorkspace: true,
      kind: "popup",
    };
    createScratchWorkspace.mockResolvedValue(popupWorkspace);
    let resolveLaunch: ((session: SessionSummary) => void) | null = null;
    launchProvider.mockImplementation(
      () => new Promise<SessionSummary>((resolve) => (resolveLaunch = resolve)),
    );

    // jsdom implements Range selection but not layout measurement.
    Range.prototype.getBoundingClientRect = () => ({
      left: 40,
      top: 200,
      right: 240,
      bottom: 216,
      width: 200,
      height: 16,
      x: 40,
      y: 200,
      toJSON: () => ({}),
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    const bubbleText = await screen.findByText("Dashboard ready.");

    const range = document.createRange();
    range.selectNodeContents(bubbleText);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent(document, new Event("selectionchange"));

    fireEvent.click(await screen.findByRole("menuitem", { name: "More Details" }));
    await waitFor(() => expect(createScratchWorkspace).toHaveBeenCalledTimes(1));

    expect(launchProvider).toHaveBeenCalledWith(
      expect.objectContaining({ permissionMode: "ask-each-time" }),
    );

    // The early delta arrives while providers.launch is still pending.
    act(() => {
      dashboardDeltaListener?.({ workspaces: [popupWorkspace] });
    });
    expect(archiveWorkspace).not.toHaveBeenCalled();

    const popupSession: SessionSummary = {
      ...snapshot.sessions[0],
      id: "session-popup-live",
      workspaceId: "workspace-popup-live",
    };
    await act(async () => {
      resolveLaunch?.(popupSession);
      await Promise.resolve();
    });

    expect(await screen.findByRole("dialog", { name: "More details" })).toBeInTheDocument();
    expect(archiveWorkspace).not.toHaveBeenCalled();

    window.getSelection()?.removeAllRanges();
  });
});
