import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArgmaxApi, ProjectFolder } from "../../shared/types.js";
import { getProjectFolders, primaryProject, setupAppTestMocks } from "../../test/appTestHarness.js";
import { NO_PROJECT_CHECK } from "../hooks/useProjectCheck.js";
import { LaunchSurface } from "./LaunchSurface.js";
import { useLaunchFolder } from "../hooks/useLaunchFolder.js";

const project = primaryProject();
const folders: ProjectFolder[] = [
  {
    id: "primary",
    projectId: project.id,
    name: "primary",
    rootPath: project.repoPath,
    isPrimary: true,
    enabled: true,
    summary: null,
  },
  {
    id: "secondary",
    projectId: project.id,
    name: "library",
    rootPath: "/repos/library",
    isPrimary: false,
    enabled: true,
    summary: null,
  },
  {
    id: "notes",
    projectId: project.id,
    name: "notes",
    rootPath: "/docs/notes",
    isPrimary: false,
    enabled: true,
    summary: null,
  },
];

function launcher() {
  const launch = vi.fn().mockResolvedValue(undefined);
  render(
    <LaunchSurface
      model={{
        provider: "claude",
        modelId: "claude-fable-5-1",
        label: "Fable",
        reasoningEffort: "medium",
      }}
      project={project}
      projects={[project]}
      onAddProject={vi.fn()}
      onSelectProject={vi.fn()}
      onBranchSwitch={vi.fn()}
      onLaunchTask={launch}
      onModelChange={vi.fn()}
    />,
  );
  return launch;
}

async function pickFolder(name: string) {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Switch project" })).toHaveAttribute(
      "title",
      expect.stringContaining("Right-click"),
    ),
  );
  fireEvent.contextMenu(screen.getByRole("button", { name: "Switch project" }));
  fireEvent.click(
    within(screen.getByRole("listbox", { name: "Work in" })).getByRole("button", { name }),
  );
}

describe("launcher working folder", () => {
  beforeEach(() => {
    setupAppTestMocks();
    getProjectFolders.mockResolvedValue(folders);
    vi.spyOn(window.argmax!.projects, "refreshBranch").mockResolvedValue(project);
    vi.spyOn(window.argmax!.projects, "getFolderContext").mockImplementation(
      ({ projectFolderId }) =>
        Promise.resolve({
          folderId: projectFolderId ?? "primary",
          project: {
            ...project,
            repoPath: folders.find((folder) => folder.id === projectFolderId)!.rootPath,
            currentBranch: "library-main",
          },
          isGit: projectFolderId !== "notes",
        }),
    );
  });
  afterEach(cleanup);

  it("defaults to primary and captures the selected folder and branch for launch", async () => {
    const launch = launcher();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Switch project" })).toHaveAttribute(
        "title",
        expect.stringContaining(`Work in ${project.repoPath.split("/").at(-1)}`),
      ),
    );
    expect(screen.getByRole("button", { name: "Switch project" })).toHaveTextContent(project.name);
    fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
    expect(screen.getByRole("listbox", { name: "Select project" })).toBeInTheDocument();
    expect(screen.queryByRole("listbox", { name: "Work in" })).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Switch project" }));
    expect(
      within(screen.getByRole("listbox", { name: "Work in" })).getByRole("button", {
        name: `${project.repoPath.split("/").at(-1)} Primary`,
      }),
    ).toBeInTheDocument();
    await pickFolder("library");
    expect(screen.getByRole("button", { name: "Switch project" })).toHaveAttribute(
      "title",
      expect.stringContaining("Work in library"),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Switch branch" })).toHaveTextContent(
        "library-main",
      ),
    );
    vi.mocked(window.argmax!.projects.listBranches).mockResolvedValue(["library-main", "feature"]);
    fireEvent.click(screen.getByRole("button", { name: "Switch branch" }));
    fireEvent.click(await screen.findByRole("button", { name: "feature" }));
    expect(window.argmax!.projects.listBranches).toHaveBeenCalledWith(project.id, "secondary");
    await pickFolder("library");
    expect(window.argmax!.projects.configure).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Task prompt"), {
      target: { value: "Fix the library" },
    });
    fireEvent.submit(screen.getByLabelText("Task prompt"));
    await waitFor(() => expect(launch).toHaveBeenCalledOnce());
    expect(launch.mock.calls[0]?.[8]).toMatchObject({
      projectId: project.id,
      projectFolderId: "secondary",
      branch: "feature",
    });
    expect(launch.mock.calls[0]?.[9]).toBe("secondary");
  });

  it("uses current folder mode for a non-Git folder even when worktree was enabled", async () => {
    const launch = launcher();
    fireEvent.click(await screen.findByRole("button", { name: "Worktree" }));
    await pickFolder("notes");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Worktree" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: "Switch branch" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Task prompt"), { target: { value: "Edit notes" } });
    fireEvent.submit(screen.getByLabelText("Task prompt"));
    await waitFor(() => expect(launch).toHaveBeenCalledOnce());
    expect(launch.mock.calls[0]?.[3]).toBe("current");
    expect(launch.mock.calls[0]?.[9]).toBe("notes");
  });

  it("keeps the chosen worktree mode when Project check moves a non-Git folder launch to another project", async () => {
    const other = { ...project, id: "project-other", name: "Other", repoPath: "/repos/other" };
    vi.spyOn(window.argmax!.projects, "checkPrompt").mockResolvedValue({
      ...NO_PROJECT_CHECK,
      decision: "switch",
      checkId: "check-1",
      suggestedProjectId: other.id,
      suggestedProbability: 0.98,
      currentProbability: 0.01,
      reasons: ["Mentions Other"],
    });
    const launch = vi
      .fn()
      .mockResolvedValue({ sessionId: "session-new", workspaceId: "workspace-new" });
    render(
      <LaunchSurface
        autoRouting
        model={{
          provider: "claude",
          modelId: "claude-fable-5-1",
          label: "Fable",
          reasoningEffort: "medium",
        }}
        project={project}
        projects={[project, other]}
        onAddProject={vi.fn()}
        onSelectProject={vi.fn()}
        onBranchSwitch={vi.fn()}
        onLaunchTask={launch}
        onModelChange={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Worktree" }));
    await pickFolder("notes");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Worktree" })).not.toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Task prompt"), {
      target: { value: "Fix the release notes in the other project" },
    });
    fireEvent.submit(screen.getByLabelText("Task prompt"));
    await waitFor(() => expect(launch).toHaveBeenCalledOnce());
    expect(launch.mock.calls[0]?.[6]).toBe(other.id);
    expect(launch.mock.calls[0]?.[3]).toBe("worktree");
    expect(launch.mock.calls[0]?.[9]).toBeUndefined();
  });

  it("blocks launch on a folder read error", async () => {
    const launch = launcher();
    vi.mocked(window.argmax!.projects.getFolderContext).mockRejectedValue(
      new Error("Folder is missing"),
    );
    await pickFolder("library");
    expect(await screen.findByRole("alert")).toHaveTextContent("Folder is missing");
    fireEvent.change(screen.getByLabelText("Task prompt"), { target: { value: "Do work" } });
    fireEvent.submit(screen.getByLabelText("Task prompt"));
    expect(launch).not.toHaveBeenCalled();
    vi.mocked(window.argmax!.projects.getFolderContext).mockResolvedValue({
      folderId: "secondary",
      project: { ...project, repoPath: "/repos/library" },
      isGit: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    fireEvent.submit(screen.getByLabelText("Task prompt"));
    await waitFor(() => expect(launch).toHaveBeenCalledOnce());
  });

  it("hides and restores a Work in shortcut without switching or changing project folders", async () => {
    const remove = vi.spyOn(window.argmax!.projects, "remove");
    launcher();
    const trigger = screen.getByRole("button", { name: "Switch project" });
    await waitFor(() =>
      expect(trigger).toHaveAttribute("title", expect.stringContaining("Right-click")),
    );
    const previous = trigger.title;
    fireEvent.contextMenu(trigger);
    const list = screen.getByRole("listbox", { name: "Work in" });
    fireEvent.click(within(list).getByRole("button", { name: "Hide library from picker" }));
    expect(within(list).queryByRole("button", { name: "library" })).toBeNull();
    expect(trigger.title).toBe(previous);
    expect(remove).not.toHaveBeenCalled();
    expect(window.argmax!.projects.getFolderContext).not.toHaveBeenCalledWith({
      projectId: project.id,
      projectFolderId: "secondary",
    });
    fireEvent.click(within(list).getByRole("button", { name: "Restore hidden folders" }));
    fireEvent.click(within(list).getByRole("button", { name: "library" }));
    await waitFor(() => expect(trigger.title).toContain("Work in library"));
    expect(remove).not.toHaveBeenCalled();
  });

  it("filters folders from the keyboard and shows paths only for duplicate names", async () => {
    getProjectFolders.mockResolvedValue([
      folders[0],
      { ...folders[1], name: "library" },
      { ...folders[2], name: "library", rootPath: "/docs/library" },
    ]);
    launcher();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Switch project" })).toHaveAttribute(
        "title",
        expect.stringContaining("Right-click"),
      ),
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Switch project" }), {
      key: "F10",
      shiftKey: true,
    });
    const list = screen.getByRole("listbox", { name: "Work in" });
    expect(within(list).getByText("/repos/library")).toBeInTheDocument();
    expect(within(list).getByText("/docs/library")).toBeInTheDocument();
    expect(within(list).queryByText(project.repoPath)).not.toBeInTheDocument();
    fireEvent.keyDown(list, { key: "l" });
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() =>
      expect(window.argmax!.projects.getFolderContext).toHaveBeenCalledWith({
        projectId: project.id,
        projectFolderId: "secondary",
      }),
    );
    expect(screen.queryByRole("listbox", { name: "Work in" })).not.toBeInTheDocument();
  });

  it("ignores a stale folder context after another folder was picked", async () => {
    let finish!: (value: Awaited<ReturnType<ArgmaxApi["projects"]["getFolderContext"]>>) => void;
    vi.mocked(window.argmax!.projects.getFolderContext).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const launch = launcher();
    await pickFolder("library");
    await pickFolder("notes");
    await waitFor(() => expect(window.argmax!.projects.getFolderContext).toHaveBeenCalledTimes(2));
    act(() => {
      finish({ folderId: "secondary", project, isGit: true });
    });
    expect(screen.queryByRole("button", { name: "Switch branch" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Task prompt"), { target: { value: "Notes" } });
    fireEvent.submit(screen.getByLabelText("Task prompt"));
    await waitFor(() => expect(launch.mock.calls[0]?.[9]).toBe("notes"));
  });

  it("requires a new selection when the selected folder is removed", async () => {
    const { result, rerender } = renderHook(
      ({ selectedProject }) => useLaunchFolder(selectedProject),
      {
        initialProps: { selectedProject: project },
      },
    );
    await waitFor(() => expect(result.current.folders).toHaveLength(3));
    act(() => result.current.pickFolder(folders[1]));
    await waitFor(() => expect(result.current.ready).toBe(true));
    getProjectFolders.mockResolvedValue([folders[0]]);
    rerender({ selectedProject: { ...project, name: "Updated project" } });
    await waitFor(() => expect(result.current.error).toContain("working folder was removed"));
    expect(result.current.ready).toBe(false);
    expect(result.current.project).toBeNull();
    act(() => result.current.pickFolder(folders[0]));
    expect(result.current.ready).toBe(true);
  });
});
