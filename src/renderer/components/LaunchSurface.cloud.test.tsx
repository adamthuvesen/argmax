import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudHostedResult } from "../../shared/types.js";
import { primaryProject, setupAppTestMocks } from "../../test/appTestHarness.js";
import { autoTierSelection, type ModelPickerSelection } from "../lib/models.js";
import { LaunchSurface } from "./LaunchSurface.js";

function launcherElement(
  model: ModelPickerSelection,
  project: ReturnType<typeof primaryProject>,
  launchLocal: () => Promise<void>,
) {
  return (
    <LaunchSurface
      model={model}
      onAddProject={vi.fn()}
      onBranchSwitch={vi.fn()}
      onLaunchTask={launchLocal}
      onModelChange={vi.fn()}
      onSelectProject={vi.fn()}
      project={project}
      projects={[project]}
    />
  );
}

function renderLauncher(
  model: ModelPickerSelection = {
    provider: "claude",
    modelId: "claude-fable-5-1",
    label: "Fable 5.1",
    reasoningEffort: "medium",
  },
) {
  const project = primaryProject();
  const launchLocal = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(launcherElement(model, project, launchLocal));
  return {
    project,
    launchLocal,
    rerenderWith: (next: ModelPickerSelection) =>
      rerender(launcherElement(next, project, launchLocal)),
  };
}

describe("cloud launch from the composer", () => {
  beforeEach(() => {
    localStorage.clear();
    setupAppTestMocks();
    vi.spyOn(window.argmax!.cloud, "prepare").mockResolvedValue({
      provider: "claude",
      repository: "adamthuvesen/commute-cli",
      branch: "main",
      commit: "1234567890abcdef",
      brief: "",
      environmentId: "env_default",
      environmentDescription: "Default",
      environments: [{ id: "env_default", name: "Default" }],
    });
    vi.spyOn(window.argmax!.cloud, "launch").mockResolvedValue({
      url: "https://claude.ai/code/session_test",
    });
  });
  afterEach(cleanup);

  it.each([
    [
      {
        provider: "claude",
        modelId: "claude-fable-5-1",
        label: "Fable 5.1",
        reasoningEffort: "medium",
      },
      "Claude Cloud",
    ],
    [
      {
        provider: "codex",
        modelId: "gpt-6-astra",
        label: "GPT-6 Astra",
        reasoningEffort: "medium",
      },
      "Codex Cloud",
    ],
  ] as const)(
    "routes the selected $0.provider provider to its hosted agent",
    async (selectedModel, hostedName) => {
      vi.mocked(window.argmax!.cloud.prepare).mockResolvedValue({
        provider: selectedModel.provider,
        repository: "adamthuvesen/commute-cli",
        branch: "main",
        commit: "1234567890abcdef",
        brief: "",
        environmentId: "env_default",
        environmentDescription: "Default",
        environments: [{ id: "env_default", name: "Default" }],
      });
      const { project, launchLocal } = renderLauncher(selectedModel);
      fireEvent.change(await screen.findByLabelText("Task prompt"), {
        target: { value: "Inspect README" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Run location: Local" }));

      expect(screen.getByText(hostedName)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Review cloud task" }));
      const review = await screen.findByRole("dialog", { name: `Send task to ${hostedName}` });
      await within(review).findByText("Inspect README");
      expect(screen.queryByRole("textbox", { name: "Task brief" })).not.toBeInTheDocument();
      expect(window.argmax!.cloud.prepare).toHaveBeenCalledWith({
        projectId: project.id,
        projectFolderId: `${project.id}:primary`,
        provider: selectedModel.provider,
      });
      fireEvent.click(within(review).getByRole("button", { name: "Send task" }));
      expect(
        await screen.findByRole("link", { name: `Open in ${hostedName}` }),
      ).toBeInTheDocument();
      expect(window.argmax!.cloud.launch).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: project.id,
          projectFolderId: `${project.id}:primary`,
          provider: selectedModel.provider,
        }),
      );
      expect(launchLocal).not.toHaveBeenCalled();
    },
  );

  it("keeps a lost submission across launcher restarts and reviews its exact diff offline", async () => {
    const model = {
      provider: "cursor",
      modelId: "composer-2.5",
      label: "Cursor",
      reasoningEffort: "medium",
    } as const;
    const { project } = renderLauncher(model);
    const commit = "a".repeat(40);
    const head = "b".repeat(40);
    const branch = "cursor/result";
    const checkout = { projectId: project.id, projectFolderId: project.id + ":primary" };
    const preview = {
      provider: "cursor" as const,
      repository: "fixture/hosted",
      branch: "main",
      commit,
      brief: "",
      environmentDescription: "Cursor",
      environmentId: "cursor-cloud",
      environments: [],
    };
    vi.mocked(window.argmax!.cloud.prepare).mockResolvedValue(preview);
    const hosted = vi.spyOn(window.argmax!.cloud, "hosted");
    let reviewed = false;
    hosted.mockImplementation((input) => {
      if (input.kind === "account")
        return Promise.resolve({
          kind: "account",
          environmentId: "cursor-cloud",
          userId: "42",
        } as const);
      if (input.kind === "start") return Promise.reject(new Error("Reply lost"));
      const observed = input.kind !== "lookup" && input.kind !== "return";
      if (input.kind === "review") reviewed = true;
      return Promise.resolve<CloudHostedResult>({
        kind: "run",
        run: {
          operationId: input.operationId,
          environmentId: "cursor-cloud",
          userId: "42",
          agentId: "bc-test",
          repository: preview.repository,
          commit,
          runId: observed || reviewed ? "run-1" : null,
          status: observed || reviewed ? "FINISHED" : null,
          reviewedBranch: reviewed ? branch : null,
          reviewedHead: reviewed ? head : null,
          live: observed ? { agentBranches: [branch], latestRunId: "run-1", result: "Done" } : null,
          review:
            reviewed && input.kind !== "lookup"
              ? {
                  branch,
                  pushedHead: head,
                  diff: "+returned change",
                  localBranch:
                    input.kind === "return" && input.createBranchAt
                      ? "argmax/hosted/" + head
                      : null,
                }
              : null,
        },
      });
    });
    const click = async (name: string) =>
      fireEvent.click(await screen.findByRole("button", { name }));
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Private draft" },
    });
    await click("Run location: Local");
    await click("Review cloud task");
    expect(await screen.findByText(commit)).toBeVisible();
    expect(screen.getByText("42")).toBeVisible();
    const send = screen.getByRole("button", { name: "Send task" });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(await screen.findByText("Delivery unconfirmed")).toBeVisible();
    const start = hosted.mock.calls.find(([input]) => input.kind === "start")?.[0];
    if (start?.kind !== "start") throw new Error("no start");
    const { operationId } = start;
    expect(start).toMatchObject({
      userId: "42",
      launch: { ...checkout, commit, brief: "Private draft" },
    });
    expect(window.argmax!.cloud.launch).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Send task" })).toBeNull();
    await click("Close dialog");
    expect(screen.getByLabelText("Task prompt")).toHaveValue("Private draft");
    expect(await screen.findByText("Check delivery")).toBeVisible();
    cleanup();
    renderLauncher(model);
    expect(await screen.findByText("Check delivery")).toBeVisible();
    await click("Cloud tasks");
    fireEvent.click(await screen.findByText("Task details"));
    expect(await screen.findByText(operationId)).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    expect(hosted).toHaveBeenLastCalledWith({ kind: "lookup", operationId });
    await click("Refresh");
    await click("Review " + branch);
    expect(await screen.findByText("+returned change")).toBeVisible();
    expect(hosted).toHaveBeenLastCalledWith({ kind: "review", operationId, checkout, branch });
    await click("Close dialog");
    expect(await screen.findByText("Saved diff")).toBeVisible();
    expect(hosted).toHaveBeenLastCalledWith({ kind: "lookup", operationId });
    await click("Cloud tasks");
    const missing = { sub_code: "CLOUD_RETURN_UNVERIFIED", message: "Cannot verify the diff." };
    hosted.mockRejectedValueOnce(missing);
    await click("Open saved diff");
    const fetch = await screen.findByRole("button", { name: "Fetch saved diff" });
    expect(screen.getByRole("alert")).toHaveTextContent(/Cursor.*GitHub/);
    expect(screen.queryByText("Create local branch")).toBeNull();
    expect(hosted).toHaveBeenLastCalledWith({ kind: "return", operationId, checkout });
    hosted.mockRejectedValueOnce(new Error("Branch changed"));
    fireEvent.click(fetch);
    fireEvent.click(fetch);
    expect(await screen.findByText("Branch changed")).toBeVisible();
    expect(hosted).toHaveBeenLastCalledWith({
      kind: "review",
      operationId,
      checkout,
      branch,
      restoreAt: head,
    });
    expect(hosted.mock.calls.filter(([input]) => input.kind === "review")).toHaveLength(2);
    expect(screen.queryByText("Create local branch")).toBeNull();
    await click("Open saved diff");
    expect(await screen.findByText("+returned change")).toBeVisible();
    expect(hosted).toHaveBeenLastCalledWith({ kind: "return", operationId, checkout });
    const confirm = vi
      .spyOn(window.argmax!.system, "confirm")
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    await click("Create local branch");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create local branch" })).toBeEnabled(),
    );
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(head));
    expect(hosted).toHaveBeenLastCalledWith({ kind: "return", operationId, checkout });
    hosted.mockRejectedValueOnce(missing);
    await click("Create local branch");
    expect(await screen.findByText(missing.message)).toBeVisible();
    expect(screen.queryByText("Fetch saved diff")).toBeNull();
    await click("Open saved diff");
    await click("Create local branch");
    expect(await screen.findByText("argmax/hosted/" + head)).toBeVisible();
    expect(hosted).toHaveBeenLastCalledWith({
      kind: "return",
      operationId,
      checkout,
      createBranchAt: head,
    });
    expect(hosted.mock.calls.filter(([input]) => input.kind === "start")).toHaveLength(1);
    expect(window.argmax!.cloud.prepare).toHaveBeenCalledTimes(1);
  });

  it("keeps unsupported providers local and explains why", () => {
    renderLauncher({
      provider: "opencode",
      modelId: "openai/gpt-5.5",
      label: "GPT-5.5",
      reasoningEffort: "medium",
    });
    fireEvent.click(screen.getByRole("button", { name: "Run location: Local" }));
    expect(screen.getByRole("alert")).toHaveTextContent("OpenCode can’t run cloud tasks");
    expect(screen.getByRole("button", { name: "Run location: Local" })).toBeInTheDocument();
    expect(window.argmax!.cloud.prepare).not.toHaveBeenCalled();
  });

  it("defaults to local and restores local controls without losing the prompt", async () => {
    renderLauncher();
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Inspect README" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run location: Local" }));
    expect(screen.queryByRole("button", { name: "Switch model" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Worktree" })).not.toBeInTheDocument();
    expect(screen.getByText("Claude Cloud")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Run location: Cloud" }));
    expect(screen.getByRole("button", { name: "Switch model" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Worktree" })).toBeInTheDocument();
    expect(screen.getByLabelText("Task prompt")).toHaveValue("Inspect README");
  });

  it("reviews and launches the project brief without starting a local agent", async () => {
    const { project, launchLocal } = renderLauncher();
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Inspect README" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run location: Local" }));
    fireEvent.click(screen.getByRole("button", { name: "Review cloud task" }));
    const review = await screen.findByRole("dialog", { name: "Send task to Claude Cloud" });
    expect(await within(review).findByText("Inspect README")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Task brief" })).not.toBeInTheDocument();
    expect(window.argmax!.cloud.prepare).toHaveBeenCalledWith({
      projectId: project.id,
      projectFolderId: `${project.id}:primary`,
      provider: "claude",
    });
    expect(window.argmax!.cloud.launch).not.toHaveBeenCalled();
    fireEvent.click(within(review).getByRole("button", { name: "Send task" }));
    expect(await screen.findByRole("link", { name: "Open in Claude Cloud" })).toBeInTheDocument();
    expect(window.argmax!.cloud.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: project.id,
        provider: "claude",
        brief: "Inspect README",
      }),
    );
    expect(launchLocal).not.toHaveBeenCalled();
    expect(screen.queryByText("The link is saved in this chat.")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Task prompt")).toHaveValue(""));
  });

  it("keeps the draft when cloud review is cancelled", async () => {
    const { launchLocal } = renderLauncher();
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Keep my draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run location: Local" }));
    fireEvent.click(screen.getByRole("button", { name: "Review cloud task" }));
    await screen.findByText("Keep my draft");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("Task prompt")).toHaveValue("Keep my draft");
    expect(launchLocal).not.toHaveBeenCalled();
    expect(window.argmax!.cloud.launch).not.toHaveBeenCalled();
  });

  it("blocks pasted files and local goals before cloud preparation", async () => {
    renderLauncher();
    const prompt = await screen.findByLabelText("Task prompt");
    fireEvent.click(screen.getByRole("button", { name: "Run location: Local" }));
    fireEvent.paste(prompt, {
      clipboardData: { files: [new File(["image"], "image.png", { type: "image/png" })] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Cloud tasks support text only");
    fireEvent.change(prompt, { target: { value: "/goal fix everything" } });
    fireEvent.click(screen.getByRole("button", { name: "Review cloud task" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Goals run locally");
    expect(window.argmax!.cloud.prepare).not.toHaveBeenCalled();
    expect(prompt).toHaveValue("/goal fix everything");
  });

  it("drops Cloud when a Router row is picked, so returning to the model starts local", () => {
    const opus: ModelPickerSelection = {
      provider: "claude",
      modelId: "claude-opus-5-5",
      label: "Opus 5.5",
      reasoningEffort: "medium",
    };
    const { rerenderWith } = renderLauncher(opus);
    fireEvent.click(screen.getByRole("button", { name: "Run location: Local" }));
    expect(screen.getByRole("button", { name: "Run location: Cloud" })).toBeInTheDocument();

    rerenderWith(autoTierSelection("balanced"));
    rerenderWith(opus);

    expect(screen.getByRole("button", { name: "Run location: Local" })).toBeInTheDocument();
  });
});
