import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import type { DashboardSnapshot } from "../shared/types.js";
import { launcherDraftKey, readDraft } from "./lib/composerDrafts.js";
import { resetSidebarChatNestingForTests } from "./lib/sidebarChatNesting.js";
import { PROVIDER_TITLE_MODEL } from "../shared/providerModels.js";
import {
  archiveWorkspace,
  autotitleWorkspace,
  mockDashboardSnapshot,
  setupAppTestMocks,
  snapshot,
  terminateProvider,
  workspaceRow,
  sessionRow,
} from "../test/appTestHarness.js";
import { FIXED_NOW_ISO, freezeClock } from "../test/fixedClock.js";

freezeClock();

const childWorkspace = workspaceRow({
  id: "workspace-multitask",
  taskLabel: "Fix the changelog date",
  branch: "argmax/dashboard",
  path: "/tmp/worktrees/dashboard",
  sharedWorkspace: true,
  dirty: true,
  changedFiles: 1,
  lastActivityAt: "2026-05-08T15:56:00.000Z",
});

const childSession = sessionRow({
  id: "session-multitask",
  workspaceId: "workspace-multitask",
  provider: "codex",
  modelLabel: "GPT-5.6 Terra",
  modelId: "gpt-5.6-terra",
  reasoningEffort: "medium",
  providerConversationId: null,
  prompt: "The changelog says 2025 for the 0.4 entry.",
  attention: "normal",
  startedAt: "2026-05-08T15:55:00.000Z",
  completedAt: "2026-05-08T15:56:00.000Z",
  lastActivityAt: "2026-05-08T15:56:00.000Z",
  launchedBySessionId: "session-1",
  launchKind: "multitask",
});

const events: DashboardSnapshot["events"] = [
  {
    id: "child-answer",
    sessionId: "session-multitask",
    type: "message.completed",
    message: "Corrected the 0.4 heading to 2026.",
    payload: {},
    createdAt: "2026-05-08T15:56:00.000Z",
  },
  {
    id: "child-prompt",
    sessionId: "session-multitask",
    type: "user.message",
    message: "The changelog says 2025 for the 0.4 entry.",
    payload: {},
    createdAt: "2026-05-08T15:55:00.000Z",
  },
  {
    id: "multitask-launched",
    sessionId: "session-1",
    type: "multitask.launched",
    message: "Running alongside: Fix the changelog date",
    payload: {
      childSessionId: "session-multitask",
      childWorkspaceId: "workspace-multitask",
      taskLabel: "Fix the changelog date",
      prompt: "The changelog says 2025 for the 0.4 entry.",
      worktree: false,
    },
    createdAt: "2026-05-08T15:55:00.000Z",
  },
  {
    id: "parent-prompt",
    sessionId: "session-1",
    type: "user.message",
    message: "Build dashboard",
    payload: {},
    createdAt: "2026-05-08T15:54:00.000Z",
  },
];

function mountWithMultitask(childOverrides: Partial<typeof childSession> = {}): void {
  mockDashboardSnapshot({
    ...snapshot,
    workspaces: [...snapshot.workspaces, childWorkspace],
    sessions: [...snapshot.sessions, { ...childSession, ...childOverrides }],
    events,
  });
}

describe("multitask in the chat that dispatched it", () => {
  afterEach(cleanup);
  beforeEach(() => {
    setupAppTestMocks();
    resetSidebarChatNestingForTests();
  });

  it("lists the multitask beneath the chat that launched it", async () => {
    mountWithMultitask();
    render(<App />);

    await screen.findByRole("button", { name: "Build dashboard" });
    const children = screen.getByRole("group", { name: "Chats launched from Build dashboard" });
    expect(
      within(children).getByRole("button", { name: "Fix the changelog date" }),
    ).toBeInTheDocument();
  });

  it("hosts the rows in a card above the composer, not in the turn, and folds them", async () => {
    mountWithMultitask();
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    const group = await screen.findByRole("region", { name: "Multitasks" });
    for (const turnBody of screen.queryAllByTestId("turn-block-body")) {
      expect(turnBody).not.toContainElement(group);
    }
    const metaCards = screen.getByTestId("session-meta-cards");
    expect(metaCards).toContainElement(group);
    // oxlint-disable-next-line argmax/no-node-access -- the cards must sit directly before the composer stack, not merely earlier in the document
    expect(metaCards.nextElementSibling).toHaveClass("session-composer-stack");
    const toggle = within(group).getByRole("button", { name: /^Multitasks/ });
    expect(
      within(group).getByRole("button", { name: "Open multitask: Fix the changelog date" }),
    ).toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(group).queryByRole("button", { name: /^Open multitask/ })).toBeNull();
    fireEvent.click(toggle);
    expect(within(group).getByRole("button", { name: /^Open multitask/ })).toBeVisible();
  });

  it("closes a finished row from the card and keeps it closed", async () => {
    mountWithMultitask();
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Dismiss multitask: Fix the changelog date" }),
    );

    await waitFor(() => expect(screen.queryByRole("region", { name: "Multitasks" })).toBeNull());
  });

  it("opens the multitask's chat as a tab in the dock, not as another chat", async () => {
    mountWithMultitask();
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Open multitask: Fix the changelog date" }),
    );
    await act(async () => {});

    const tablist = await screen.findByRole("tablist", { name: "Subagents and multitasks" });
    expect(
      within(tablist)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Fix the changelog date"]);
    // Its own transcript, in the dock — the parent chat is still the one on the
    // left, and nothing navigated away from it.
    expect(await screen.findByText("Corrected the 0.4 heading to 2026.")).toBeInTheDocument();
  });

  it("names the multitask with a short title instead of the prompt", async () => {
    // Its label is what the row above the composer, the dock tab and the finish
    // notice all read, so it is minted the way a launched chat's is: on this
    // chat's provider, with that provider's cheap title model.
    const dispatched = "The changelog says 2025 for the 0.4 entry, fix it";
    mountWithMultitask();
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    const prompt = await screen.findByLabelText("Chat prompt");
    fireEvent.change(prompt, { target: { value: `/multitask ${dispatched}` } });
    fireEvent.mouseDown(document.body);
    fireEvent.keyDown(prompt, { key: "Enter" });

    await waitFor(() =>
      expect(autotitleWorkspace).toHaveBeenCalledWith({
        workspaceId: "multitask-workspace",
        provider: "codex",
        modelId: PROVIDER_TITLE_MODEL.codex,
        prompt: dispatched,
      }),
    );
  });

  it("stops only the multitask, leaving the chat that dispatched it where it was", async () => {
    // Stopping a chat seconds after launching it reads as "wrong prompt" and
    // hands the pane back to the launcher. A multitask has no pane of its own,
    // so that must not fire for one: the chat it was dispatched from stays on
    // screen, and its launcher draft never picks up the multitask's prompt.
    mountWithMultitask({
      state: "running",
      completedAt: null,
      startedAt: FIXED_NOW_ISO,
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Stop multitask: Fix the changelog date" }),
    );

    await waitFor(() => expect(terminateProvider).toHaveBeenCalledWith("session-multitask"));
    expect(
      await screen.findByRole("button", { name: "Open multitask: Fix the changelog date" }),
    ).toBeInTheDocument();
    expect(readDraft(launcherDraftKey("project-1")).text).toBe("");
    expect(archiveWorkspace).not.toHaveBeenCalled();
  });
});
