import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArcRecord, ArgmaxApi, ProjectSummary, Routine } from "../../../shared/types.js";
import { resetToastForTests, toastSnapshot } from "../../state/toast.js";
import { ScheduledTasksPanel } from "./ScheduledTasksPanel.js";

function routine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: "r1",
    name: "Morning triage",
    projectId: "p1",
    prompt: "Triage the board",
    provider: "claude",
    modelLabel: "Opus 5",
    modelId: "claude-opus-5",
    worktree: true,
    runTarget: "worktree",
    lastSessionId: null,
    arcId: null,
    cronExpr: "0 0 9 * * *",
    runOnceAt: null,
    enabled: true,
    lastRunAt: null,
    nextRunAt: "2026-09-01T09:00:00.000Z",
    lastError: null,
    createdBy: "user",
    createdAt: "2026-08-30T08:00:00.000Z",
    updatedAt: "2026-08-30T08:00:00.000Z",
    ...overrides,
  };
}

function arc(overrides: Partial<ArcRecord> = {}): ArcRecord {
  return {
    id: "arc-1",
    name: "Payments migration",
    brief: "",
    state: "active",
    homeProjectId: "p1",
    coordinatorSessionId: "coord-1",
    dir: "/tmp/arcs/arc-1",
    createdAt: "2026-08-30T08:00:00.000Z",
    updatedAt: "2026-08-30T08:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}

function project(): ProjectSummary {
  return {
    id: "p1",
    name: "Argmax",
    repoPath: "/tmp/argmax",
    currentBranch: "main",
    defaultBranch: "main",
    settings: {
      mergeCleanup: "off",
      worktreeLocation: "/tmp/worktrees",
      setupCommand: "",
      checkCommands: [],
    },
    counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
    latestActivityAt: null,
  };
}

const routinesStub = {
  list: vi.fn<ArgmaxApi["routines"]["list"]>(),
  upsert: vi.fn<ArgmaxApi["routines"]["upsert"]>(),
  delete: vi.fn<ArgmaxApi["routines"]["delete"]>(),
  setEnabled: vi.fn<ArgmaxApi["routines"]["setEnabled"]>(),
  runNow: vi.fn<ArgmaxApi["routines"]["runNow"]>(),
  resetSession: vi.fn<ArgmaxApi["routines"]["resetSession"]>(),
};

const systemStub = {
  confirm: vi.fn<ArgmaxApi["system"]["confirm"]>(),
};

const arcsStub = {
  list: vi.fn<ArgmaxApi["arcs"]["list"]>(),
};

beforeEach(() => {
  resetToastForTests();
  vi.restoreAllMocks();
  routinesStub.list.mockReset();
  routinesStub.upsert.mockReset();
  routinesStub.delete.mockReset();
  routinesStub.setEnabled.mockReset();
  routinesStub.runNow.mockReset();
  routinesStub.resetSession.mockReset();
  systemStub.confirm.mockReset();
  arcsStub.list.mockReset();
  routinesStub.list.mockResolvedValue([routine()]);
  routinesStub.delete.mockResolvedValue(null);
  routinesStub.upsert.mockImplementation((input) =>
    Promise.resolve(
      routine({
        ...input,
        enabled: input.enabled ?? true,
        runTarget: input.runTarget ?? (input.worktree ? "worktree" : "new_session"),
        arcId: input.arcId ?? null,
      }),
    ),
  );
  routinesStub.setEnabled.mockImplementation((id, enabled) =>
    Promise.resolve(routine({ id, enabled })),
  );
  routinesStub.runNow.mockImplementation((id) => Promise.resolve(routine({ id, enabled: false })));
  routinesStub.resetSession.mockImplementation((id) =>
    Promise.resolve(routine({ id, runTarget: "same_session", lastSessionId: null })),
  );
  systemStub.confirm.mockResolvedValue(true);
  arcsStub.list.mockResolvedValue([arc()]);
  window.argmax = {
    routines: routinesStub,
    system: systemStub,
    arcs: arcsStub,
  } as unknown as ArgmaxApi;
});

afterEach(() => {
  cleanup();
  delete (window as { argmax?: ArgmaxApi }).argmax;
});

describe("ScheduledTasksPanel", () => {
  it("lists tasks with their friendly schedule and next run", async () => {
    render(<ScheduledTasksPanel projects={[project()]} />);

    const row = await screen.findByRole("listitem");
    expect(row).toHaveTextContent("Morning triage");
    expect(row).toHaveTextContent("Argmax");
    expect(row).toHaveTextContent("Claude Opus 5");
    expect(row).toHaveTextContent("Daily at 09:00");
  });

  it("counts the tasks and calls out the paused ones", async () => {
    routinesStub.list.mockResolvedValue([
      routine(),
      routine({ id: "r2", name: "Nightly", enabled: false }),
    ]);
    render(<ScheduledTasksPanel projects={[project()]} />);

    expect(await screen.findByText(/2 tasks/)).toBeInTheDocument();
    expect(screen.getByText(/1 paused/)).toBeInTheDocument();
  });

  it("run-now launches the task and reports it", async () => {
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Run Morning triage now" }));

    await waitFor(() => expect(routinesStub.runNow).toHaveBeenCalledWith("r1"));
    expect(await screen.findByRole("status")).toHaveTextContent(/Started/);
  });

  it("shows and saves a task stored on a retired model as its successor", async () => {
    routinesStub.list.mockResolvedValue([
      routine({ modelLabel: "Sonnet 5", modelId: "claude-sonnet-5" }),
    ]);
    render(<ScheduledTasksPanel projects={[project()]} />);

    expect(await screen.findByRole("listitem")).toHaveTextContent("Claude Sonnet 5.5");
    fireEvent.click(screen.getByRole("button", { name: "Edit Morning triage" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(routinesStub.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ modelLabel: "Sonnet 5.5", modelId: "claude-sonnet-5-5" }),
      ),
    );
  });

  it("keeps the saved version on the trigger without offering it for new picks", async () => {
    routinesStub.list.mockResolvedValue([
      routine({ modelLabel: "Opus 5.5", modelId: "claude-opus-5-5" }),
    ]);
    render(<ScheduledTasksPanel projects={[project()]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Morning triage" }));
    const picker = screen.getByRole("button", { name: "Model" });
    expect(picker).toHaveTextContent("Opus 5.5");
    fireEvent.click(picker);
    expect(screen.queryByRole("option", { name: "Opus 5.5" })).toBeNull();
    expect(screen.getByRole("option", { name: "Opus 5.6" })).toBeInTheDocument();
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(routinesStub.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ modelLabel: "Opus 5.5", modelId: "claude-opus-5-5" }),
      ),
    );
  });

  it("creates a task through the editor with the generated daily cron", async () => {
    routinesStub.list.mockResolvedValue([]);
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    expect(screen.getByText(/use the permission setting for their provider/)).toHaveTextContent(
      "Scheduled runs use the permission setting for their provider and may wait for approval.",
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Nightly triage" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Triage the board" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));

    await waitFor(() =>
      expect(routinesStub.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Nightly triage",
          projectId: "p1",
          provider: "claude",
          cronExpr: "0 0 9 * * *",
          runOnceAt: null,
          worktree: true,
          runTarget: "worktree",
        }),
      ),
    );
  });

  it("saves an arc_coordinator task with the chosen arc", async () => {
    routinesStub.list.mockResolvedValue([]);
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Status check" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Report status" } });

    fireEvent.click(screen.getByRole("button", { name: "Run in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Arc coordinator" }));

    fireEvent.click(await screen.findByRole("button", { name: "Arc" }));
    fireEvent.click(await screen.findByRole("button", { name: "Payments migration" }));

    fireEvent.click(screen.getByRole("button", { name: "Create task" }));

    await waitFor(() =>
      expect(routinesStub.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Status check",
          runTarget: "arc_coordinator",
          arcId: "arc-1",
        }),
      ),
    );
  });

  it("hides the model picker for an arc_coordinator task and shows a note instead", async () => {
    routinesStub.list.mockResolvedValue([]);
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    expect(screen.getByRole("button", { name: "Agent" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Model" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Run in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Arc coordinator" }));

    expect(screen.queryByRole("button", { name: "Agent" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Model" })).not.toBeInTheDocument();
    expect(screen.getByText("Runs on the coordinator's own model.")).toBeInTheDocument();
  });

  it("surfaces a failed Arc list inline instead of an empty picker", async () => {
    arcsStub.list.mockRejectedValue(new Error("arcs unavailable"));
    routinesStub.list.mockResolvedValue([]);
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    fireEvent.click(screen.getByRole("button", { name: "Run in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Arc coordinator" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("arcs unavailable");
    expect(screen.queryByRole("button", { name: "Arc" })).not.toBeInTheDocument();
  });

  it("blocks saving an arc_coordinator task with no arc chosen", async () => {
    arcsStub.list.mockResolvedValue([]);
    routinesStub.list.mockResolvedValue([]);
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Status check" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Report status" } });

    fireEvent.click(screen.getByRole("button", { name: "Run in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Arc coordinator" }));
    expect(await screen.findByRole("button", { name: "Arc" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Create task" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Choose an Arc for this task's coordinator.",
    );
    expect(routinesStub.upsert).not.toHaveBeenCalled();
  });

  it("offers open chat and reset for same-session tasks", async () => {
    const onOpenSession = vi.fn();
    routinesStub.list.mockResolvedValue([
      routine({ runTarget: "same_session", lastSessionId: "s-shared", worktree: false }),
    ]);
    render(<ScheduledTasksPanel projects={[project()]} onOpenSession={onOpenSession} />);

    fireEvent.click(await screen.findByRole("button", { name: "Open chat" }));
    expect(onOpenSession).toHaveBeenCalledWith("s-shared");

    fireEvent.click(screen.getByRole("button", { name: "Fresh chat next run" }));
    await waitFor(() => expect(routinesStub.resetSession).toHaveBeenCalledWith("r1"));
  });

  it("waits for delete confirmation before mutating the routine", async () => {
    let settleConfirmation: (confirmed: boolean) => void;
    systemStub.confirm.mockReturnValue(
      new Promise((resolve) => {
        settleConfirmation = resolve;
      }),
    );
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Morning triage" }));

    expect(routinesStub.delete).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete Morning triage" })).toBeDisabled();

    settleConfirmation!(false);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete Morning triage" })).toBeEnabled(),
    );
    expect(routinesStub.delete).not.toHaveBeenCalled();
  });

  it("deletes the confirmed routine exactly once", async () => {
    systemStub.confirm.mockResolvedValue(true);
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Morning triage" }));

    await waitFor(() => expect(routinesStub.delete).toHaveBeenCalledWith("r1"));
    expect(routinesStub.delete).toHaveBeenCalledTimes(1);
  });

  it("reports a rejected delete confirmation without deleting", async () => {
    systemStub.confirm.mockRejectedValue(new Error("confirmation unavailable"));
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Morning triage" }));

    await waitFor(() => expect(toastSnapshot()?.message).toContain("confirmation unavailable"));
    expect(routinesStub.delete).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reports a failed confirmed deletion as a toast without a success status", async () => {
    routinesStub.delete.mockRejectedValue(new Error("routine not found: r1"));
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Morning triage" }));

    await waitFor(() => expect(toastSnapshot()?.message).toContain("routine not found: r1"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  // With nowhere to run, the screen explains the next step instead of
  // offering a button that can only fail.
  it("withholds the create action until a repository exists", async () => {
    routinesStub.list.mockResolvedValue([]);
    render(<ScheduledTasksPanel projects={[]} />);

    expect(await screen.findByText(/No repositories yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New task/ })).toBeNull();
  });

  it("surfaces the backend validation error in a toast instead of saving", async () => {
    routinesStub.upsert.mockRejectedValue(
      new Error("provide a cron expression or a one-shot time"),
    );
    render(<ScheduledTasksPanel projects={[project()]} />);

    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Broken" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Do things" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));

    await waitFor(() =>
      expect(toastSnapshot()?.message).toContain("provide a cron expression or a one-shot time"),
    );
    expect(routinesStub.list).toHaveBeenCalledTimes(1);
  });
});
