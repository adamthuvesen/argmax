import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { optionName } from "../../test/optionName.js";
import { App } from "../App.js";
import { persistLaunchProjectId } from "../lib/launchProjectPreference.js";
import { readDraft } from "../lib/composerDrafts.js";
import { resetToastForTests, toastSnapshot } from "../state/toast.js";
import {
  dashboardDeltaListener,
  launchProvider,
  mockDashboardSnapshot,
  primaryProject,
  secondProject,
  setupAppTestMocks,
  snapshot,
} from "../../test/appTestHarness.js";

function renderWithTwoProjects(): void {
  mockDashboardSnapshot({ ...snapshot, projects: [primaryProject(), secondProject()] });
  render(<App />);
}

async function pickProject(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
  fireEvent.click(
    within(screen.getByRole("listbox", { name: "Select project" })).getByRole("button", { name }),
  );
  // Selecting a repo kicks off a branch refresh; settle it so its state update
  // lands inside the test rather than after the assertions.
  await act(async () => {});
}

describe("launcher prompt across context changes", () => {
  beforeEach(() => {
    setupAppTestMocks();
  });

  afterEach(() => {
    cleanup();
    resetToastForTests();
  });

  it("hides launcher shortcuts without retargeting a draft or removing project history", async () => {
    const remove = vi.spyOn(window.argmax!.projects, "remove");
    renderWithTwoProjects();
    const prompt = await screen.findByLabelText("Task prompt");
    fireEvent.change(prompt, { target: { value: "Keep this draft" } });
    const trigger = screen.getByRole("button", { name: "Switch project" });
    expect(trigger).toHaveTextContent("Argmax");
    fireEvent.click(trigger);
    const menu = screen.getByRole("listbox", { name: "Select project" });
    const hide = within(menu).getByRole("button", { name: "Hide Dotfiles from picker" });
    hide.focus();
    expect(fireEvent.keyDown(hide, { key: "Enter" })).toBe(true);
    fireEvent.click(hide);
    expect(menu).toHaveFocus();
    expect(within(menu).queryByRole("button", { name: "Dotfiles" })).toBeNull();
    expect(trigger).toHaveTextContent("Argmax");
    fireEvent.click(within(menu).getByRole("button", { name: "Hide Argmax from picker" }));
    expect(within(menu).queryByRole("button", { name: "Argmax" })).toBeNull();
    expect(trigger).toHaveTextContent("Argmax");
    expect(prompt).toHaveValue("Keep this draft");
    expect(screen.getByRole("button", { name: "Build dashboard" })).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();

    cleanup();
    renderWithTwoProjects();
    fireEvent.click(await screen.findByRole("button", { name: "Switch project" }));
    const reopened = screen.getByRole("listbox", { name: "Select project" });
    expect(within(reopened).queryByRole("button", { name: "Argmax" })).toBeNull();
    expect(within(reopened).getByRole("button", { name: "New project" })).toBeEnabled();
    fireEvent.click(within(reopened).getByRole("button", { name: "Restore hidden projects" }));
    expect(within(reopened).getByRole("button", { name: "Argmax" })).toBeInTheDocument();
    fireEvent.click(within(reopened).getByRole("button", { name: "Dotfiles" }));
    expect(screen.getByRole("button", { name: "Switch project" })).toHaveTextContent("Dotfiles");
    expect(remove).not.toHaveBeenCalled();
    await act(async () => {});
  });

  it.each([
    "Your local changes would be overwritten by checkout.",
    { message: "Your local changes would be overwritten by checkout." },
  ])("keeps the composer usable after a branch-switch rejection at launch: %j", async (error) => {
    vi.spyOn(window.argmax!.projects, "listBranches").mockResolvedValue(["main", "feature"]);
    const switchBranch = vi.spyOn(window.argmax!.projects, "switchBranch").mockRejectedValue(error);
    render(<App />);
    const prompt = await screen.findByLabelText("Task prompt");
    fireEvent.change(prompt, { target: { value: "Refactor the auth guard" } });

    // Picking a branch checks nothing out: the checkout happens at launch.
    fireEvent.click(screen.getByRole("button", { name: "Switch branch" }));
    const listbox = await screen.findByRole("listbox", { name: "Select branch" });
    fireEvent.click(within(listbox).getByRole("button", { name: "feature" }));
    expect(switchBranch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Switch branch" })).toHaveTextContent("feature");

    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));

    await waitFor(() =>
      expect(toastSnapshot()?.message).toBe("Your local changes would be overwritten by checkout."),
    );
    expect(switchBranch).toHaveBeenCalledWith("project-1", "feature", "project-1:primary");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(prompt).toHaveValue("Refactor the auth guard");
    expect(prompt).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send prompt" })).toBeEnabled();
    // The pick survives, so the next try needs no second pick.
    expect(screen.getByRole("button", { name: "Switch branch" })).toHaveTextContent("feature");

    fireEvent.change(prompt, { target: { value: "Refactor the auth guard safely" } });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(toastSnapshot()).toBeNull();
    expect(prompt).toHaveValue("Refactor the auth guard safely");

    fireEvent.click(screen.getByRole("button", { name: "Switch branch" }));
    expect(await screen.findByRole("listbox", { name: "Select branch" })).toBeVisible();
  });

  it("keeps the typed prompt when the model changes", async () => {
    render(<App />);
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Refactor the auth guard" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Switch model" }));
    fireEvent.click(
      within(await screen.findByRole("listbox", { name: "Switch model" })).getByRole("button", {
        name: "Sonnet 5.6",
      }),
    );

    expect(screen.getByLabelText("Task prompt")).toHaveValue("Refactor the auth guard");
  });

  it("carries the typed prompt to the project the user switches to", async () => {
    renderWithTwoProjects();
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Refactor the auth guard" },
    });

    await pickProject("Dotfiles");
    expect(screen.getByLabelText("Task prompt")).toHaveValue("Refactor the auth guard");

    await pickProject("Argmax");
    expect(screen.getByLabelText("Task prompt")).toHaveValue("Refactor the auth guard");
  });

  it.each(["picker", "sidebar"])(
    "selects the dashboard's current repo from the %s when the launcher remembers another",
    async (entry) => {
      persistLaunchProjectId(secondProject().id);
      renderWithTwoProjects();
      expect(await screen.findByRole("button", { name: "Switch project" })).toHaveTextContent(
        "Dotfiles",
      );

      // Dashboard selection is already Argmax, so picking it cannot depend on
      // that unrelated state changing to repaint the remembered launcher repo.
      if (entry === "picker") {
        await pickProject("Argmax");
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Argmax" }));
      }

      expect(screen.getByRole("button", { name: "Switch project" })).toHaveTextContent("Argmax");
    },
  );

  it("keeps the picked repo after typing and a dashboard delta from a hidden session", async () => {
    // Default new-chat mode is Full view: ⌘N hides the grid but leaves its
    // focused session in selection state. A later dashboard:delta used to
    // mirror that hidden cell back onto the launcher chip.
    mockDashboardSnapshot({ ...snapshot, projects: [primaryProject(), secondProject()] });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    await screen.findByRole("region", { name: "Conversation" });
    fireEvent.keyDown(document, { key: "n", metaKey: true });

    const prompt = await screen.findByLabelText("Task prompt");
    fireEvent.change(prompt, { target: { value: "First sentence" } });
    expect(screen.getByRole("button", { name: "Switch project" })).toHaveTextContent("Argmax");

    await pickProject("Dotfiles");
    expect(screen.getByRole("button", { name: "Switch project" })).toHaveTextContent("Dotfiles");

    fireEvent.change(screen.getByLabelText("Task prompt"), {
      target: { value: "First sentence. And more." },
    });
    act(() => {
      dashboardDeltaListener?.({
        workspaces: snapshot.workspaces.map((workspace) => ({
          ...workspace,
          lastActivityAt: "2026-05-08T16:00:00.000Z",
        })),
      });
    });

    expect(screen.getByRole("button", { name: "Switch project" })).toHaveTextContent("Dotfiles");
    expect(screen.getByLabelText("Task prompt")).toHaveValue("First sentence. And more.");
  });

  it("keeps the last picked project when returning to new chat after opening a session", async () => {
    mockDashboardSnapshot({ ...snapshot, projects: [primaryProject(), secondProject()] });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    await screen.findByRole("region", { name: "Conversation" });
    fireEvent.keyDown(document, { key: "n", metaKey: true });

    expect(await screen.findByRole("button", { name: "Switch project" })).toHaveTextContent(
      "Argmax",
    );
    await pickProject("Dotfiles");
    expect(screen.getByRole("button", { name: "Switch project" })).toHaveTextContent("Dotfiles");

    fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
    const picker = screen.getByRole("listbox", { name: "Select project" });
    const names = within(picker)
      .getAllByRole("option")
      .map((option) => optionName(option))
      .filter((name) => name && name !== "New project");
    expect(names[0]).toBe("Dotfiles");
    fireEvent.mouseDown(screen.getByTestId("picker-dismiss-layer"));

    fireEvent.click(screen.getByRole("button", { name: "Build dashboard" }));
    await screen.findByRole("region", { name: "Conversation" });
    fireEvent.keyDown(document, { key: "n", metaKey: true });

    expect(await screen.findByRole("button", { name: "Switch project" })).toHaveTextContent(
      "Dotfiles",
    );
  });

  it("carries the typed prompt over a stale draft stored on the target project", async () => {
    window.localStorage.setItem(
      "argmax.composer.drafts",
      JSON.stringify({ "launch-project-2": { text: "Rotate the keys", attachments: [] } }),
    );
    renderWithTwoProjects();
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Fix the parser" },
    });

    await pickProject("Dotfiles");
    expect(screen.getByLabelText("Task prompt")).toHaveValue("Fix the parser");
  });

  it("restores a project's stored draft when the composer is empty", async () => {
    window.localStorage.setItem(
      "argmax.composer.drafts",
      JSON.stringify({ "launch-project-2": { text: "Rotate the keys", attachments: [] } }),
    );
    renderWithTwoProjects();
    await screen.findByLabelText("Task prompt");

    await pickProject("Dotfiles");
    expect(screen.getByLabelText("Task prompt")).toHaveValue("Rotate the keys");
  });

  it("does not hand the carried prompt the target project's screenshots", async () => {
    // Text and images are one unsent message. Carrying the text onto another
    // project while adopting that project's stored images would submit a
    // screenshot the user never attached to this prompt — and would strand the
    // image whose explaining sentence was just overwritten.
    window.localStorage.setItem(
      "argmax.composer.drafts",
      JSON.stringify({
        "launch-project-2": {
          text: "Rotate the keys — see the screenshot",
          attachments: [{ filePath: "/tmp/shot.png", mimeType: "image/png", sizeBytes: 10 }],
        },
      }),
    );
    renderWithTwoProjects();
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Fix the parser" },
    });

    await pickProject("Dotfiles");

    expect(screen.getByLabelText("Task prompt")).toHaveValue("Fix the parser");
    expect(screen.queryByRole("button", { name: /Remove attachment/i })).not.toBeInTheDocument();
    const stored = JSON.parse(
      window.localStorage.getItem("argmax.composer.drafts") ?? "{}",
    ) as Record<string, { attachments?: unknown[] } | undefined>;
    expect(stored["launch-project-2"]?.attachments ?? []).toEqual([]);
  });

  it("carries an attachment-only draft when the launcher switches projects", async () => {
    const screenshot = { filePath: "/tmp/current.png", mimeType: "image/png", sizeBytes: 10 };
    const unrelated = { filePath: "/tmp/other.png", mimeType: "image/png", sizeBytes: 10 };
    window.localStorage.setItem(
      "argmax.composer.drafts",
      JSON.stringify({
        "launch-project-1": { text: "", attachments: [screenshot] },
        "launch-project-2": { text: "Old target draft", attachments: [unrelated] },
      }),
    );
    renderWithTwoProjects();
    expect(await screen.findByLabelText("Task prompt")).toHaveValue("");

    await pickProject("Dotfiles");

    expect(screen.getByLabelText("Task prompt")).toHaveValue("");
    expect(screen.getAllByRole("button", { name: "View attachment" })).toHaveLength(1);
    expect(readDraft("launch-project-1")).toEqual({ text: "", attachments: [] });
    expect(readDraft("launch-project-2")).toEqual({ text: "", attachments: [screenshot] });
    fireEvent.click(screen.getByRole("button", { name: "Send prompt" }));
    await waitFor(() =>
      expect(launchProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "@/tmp/current.png",
          attachments: [screenshot],
        }),
      ),
    );
  });

  it.each(["click", "Enter"])("starts a chat with only a screenshot via %s", async (method) => {
    const attachment = { filePath: "/tmp/shot.png", mimeType: "image/png", sizeBytes: 10 };
    window.localStorage.setItem(
      "argmax.composer.drafts",
      JSON.stringify({ "launch-project-1": { text: "", attachments: [attachment] } }),
    );
    render(<App />);

    const prompt = await screen.findByLabelText("Task prompt");
    expect(prompt).toHaveValue("");
    const send = screen.getByRole("button", { name: "Send prompt" });
    expect(send).toBeEnabled();
    expect(send).toHaveTextContent(/^$/);
    if (method === "click") fireEvent.click(send);
    else fireEvent.keyDown(prompt, { key: "Enter" });

    await waitFor(() => expect(launchProvider).toHaveBeenCalledOnce());
    expect(launchProvider.mock.calls[0]?.[0]).toMatchObject({
      prompt: "@/tmp/shot.png",
      attachments: [attachment],
    });
  });

  it("opens a stored launcher screenshot in the image preview", async () => {
    window.localStorage.setItem(
      "argmax.composer.drafts",
      JSON.stringify({
        "launch-project-1": {
          text: "Review the screenshot",
          attachments: [{ filePath: "/tmp/shot.png", mimeType: "image/png", sizeBytes: 10 }],
        },
      }),
    );
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "View attachment" }));
    expect(screen.getByRole("dialog", { name: "Attached image" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
    expect(screen.queryByRole("dialog", { name: "Attached image" })).toBeNull();
  });
});
