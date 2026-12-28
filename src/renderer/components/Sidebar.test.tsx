import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  SCRATCH_PROJECT_ID,
  type DashboardSnapshot,
  type SessionSummary,
} from "../../shared/types.js";
import {
  collapsedDateGroupsStorageKey,
  collapsedProjectsStorageKey,
  projectOrderStorageKey,
  projectSortModeStorageKey,
  sidebarViewModeStorageKey,
} from "../lib/projects.js";
import { defaultDashboardSnapshot } from "../../test/fixtures/dashboardSnapshot.js";
import {
  resetSidebarChatNestingForTests,
  setSidebarChatsNested,
} from "../lib/sidebarChatNesting.js";
import { resetSessionUnreadForTests } from "../lib/sessionUnread.js";
import { overlaysSnapshot, resetOverlaysForTests, showArcPage } from "../state/overlays.js";
import { resetWorkspaceDragForTests } from "../state/workspaceDrag.js";
import { Sidebar } from "./Sidebar.js";
import { FIXED_NOW_ISO, freezeClock, isoAgo } from "../../test/fixedClock.js";

freezeClock();

beforeEach(resetSidebarChatNestingForTests);
afterEach(resetSidebarChatNestingForTests);

const projectSettings = {
  mergeCleanup: "off" as const,
  worktreeLocation: "/tmp/worktrees",
  setupCommand: "",
  checkCommands: [],
};

const snapshot: DashboardSnapshot = {
  projects: [
    {
      id: "project-1",
      name: "Argmax",
      repoPath: "/tmp/argmax",
      currentBranch: "main",
      defaultBranch: "main",
      settings: projectSettings,
      counts: { active: 1, blocked: 0, failed: 0, reviewReady: 0 },
      latestActivityAt: "2026-05-12T15:54:00.000Z",
    },
  ],
  workspaces: [
    {
      id: "workspace-1",
      projectId: "project-1",
      taskLabel: "Build dashboard",
      branch: "argmax/dashboard",
      baseRef: "main",
      path: "/tmp/wt",
      state: "running",
      sharedWorkspace: false,
      kind: "git",
      dirty: false,
      changedFiles: 0,
      lastActivityAt: "2026-05-12T15:54:00.000Z",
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
  sessions: [],
  events: [],
  rawOutputs: [],
  approvals: [],
  checks: [],
};

const multiProjectSnapshot: DashboardSnapshot = {
  ...snapshot,
  projects: [
    // Snapshot order mirrors the DB sort (most-recent activity first).
    {
      id: "project-zebra",
      name: "Zebra",
      repoPath: "/tmp/zebra",
      currentBranch: "main",
      defaultBranch: "main",
      settings: projectSettings,
      counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
      latestActivityAt: "2026-05-12T15:54:00.000Z",
    },
    {
      id: "project-argmax",
      name: "Argmax",
      repoPath: "/tmp/argmax",
      currentBranch: "main",
      defaultBranch: "main",
      settings: projectSettings,
      counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
      latestActivityAt: "2026-05-11T15:54:00.000Z",
    },
    {
      id: "project-mango",
      name: "Mango",
      repoPath: "/tmp/mango",
      currentBranch: "main",
      defaultBranch: "main",
      settings: projectSettings,
      counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
      latestActivityAt: "2026-05-10T15:54:00.000Z",
    },
  ],
  workspaces: [],
};

// Per-launch seed marker for session-group collapse, mirrored from Sidebar.tsx.
// Setting it opts a test out of the "collapse every group but Pinned" boot seed.
const bootGroupCollapseSeedKey = "argmax.sidebar.bootGroupCollapseSeeded";

const noop = (): void => {};

const baseProps = {
  loadState: "ready" as const,
  onAddProject: noop,
  onArchiveWorkspace: noop,
  onOpenInIde: noop,
  onOpenLauncher: noop,
  onOpenProject: noop,
  onOpenWorkspaceChat: noop,
  onResizeMouseDown: noop,
  selectedProjectId: null,
  selectedWorkspaceId: null,
  detectedIdes: [],
  defaultIde: null,
  showPriority: false,
};

// Section order assertions: does `later` sit after `earlier` in the rendered
// document? Reads the live DOM order rather than any class or index.
function rendersAfter(earlier: HTMLElement, later: HTMLElement): boolean {
  return Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
}

// The nearest element with this test id that wraps `element`. Wrappers come
// before their contents in document order, so the last match is the closest.
function innermostContaining(testId: string, element: HTMLElement): HTMLElement {
  const match = screen
    .getAllByTestId(testId)
    .filter((candidate) => candidate.contains(element))
    .at(-1);
  if (!match) throw new Error(`expected a ${testId} around the element`);
  return match;
}

function getProjectButtonOrder(): string[] {
  return screen
    .getAllByRole("button")
    .filter((button) => button.classList.contains("project-name"))
    .map((button) => button.textContent ?? "");
}

describe("Sidebar — localStorage write isolation", () => {
  let setItemSpy: MockInstance<(key: string, value: string) => void>;

  beforeEach(() => {
    window.localStorage.clear();
    // Clear the boot-collapse seed marker so the new mount triggers the
    // "collapse every project on launch" behavior these tests exercise.
    window.sessionStorage.clear();
    setItemSpy = vi.spyOn(Storage.prototype, "setItem");
  });

  afterEach(() => {
    cleanup();
    setItemSpy.mockRestore();
  });

  it("writes the collapsed-projects key exactly once per chevron click under StrictMode", () => {
    // Compute `next` outside the state updater so StrictMode's development
    // double-invoke still writes storage exactly once per user action.
    //
    // The sidebar boots every project collapsed (so no sessions are visible
    // on launch), so we first expand the project, then collapse it again
    // and assert that the second (collapse-direction) click writes exactly
    // once with `["project-1"]`.
    render(
      <StrictMode>
        <Sidebar
          loadState="ready"
          onAddProject={noop}
          onArchiveWorkspace={noop}
          onOpenInIde={noop}
          onOpenLauncher={noop}
          onOpenProject={noop}
          onOpenWorkspaceChat={noop}
          onResizeMouseDown={noop}
          selectedProjectId={null}
          selectedWorkspaceId={null}
          snapshot={snapshot}
          detectedIdes={[]}
          defaultIde={null}
          showPriority={false}
        />
      </StrictMode>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));
    setItemSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Hide Argmax chats" }));

    const collapsedWrites = setItemSpy.mock.calls.filter(
      ([key]) => key === collapsedProjectsStorageKey,
    );
    expect(collapsedWrites).toHaveLength(1);
    expect(collapsedWrites[0]?.[1]).toBe(JSON.stringify(["project-1"]));
  });

  it("writes the collapsed-projects key exactly once per expand click under StrictMode", () => {
    // Same property, the inverse direction. The sidebar boots collapsed by
    // default, so we don't need to pre-persist anything — clicking the
    // "Show" chevron once should write `[]` exactly once.

    render(
      <StrictMode>
        <Sidebar
          loadState="ready"
          onAddProject={noop}
          onArchiveWorkspace={noop}
          onOpenInIde={noop}
          onOpenLauncher={noop}
          onOpenProject={noop}
          onOpenWorkspaceChat={noop}
          onResizeMouseDown={noop}
          selectedProjectId={null}
          selectedWorkspaceId={null}
          snapshot={snapshot}
          detectedIdes={[]}
          defaultIde={null}
          showPriority={false}
        />
      </StrictMode>,
    );

    setItemSpy.mockClear();

    const chevron = screen.getByRole("button", { name: "Show Argmax chats" });
    fireEvent.click(chevron);

    const collapsedWrites = setItemSpy.mock.calls.filter(
      ([key]) => key === collapsedProjectsStorageKey,
    );
    expect(collapsedWrites).toHaveLength(1);
    expect(collapsedWrites[0]?.[1]).toBe(JSON.stringify([]));
  });
});

describe("Sidebar — project sort menu", () => {
  let setItemSpy: MockInstance<(key: string, value: string) => void>;

  beforeEach(() => {
    window.localStorage.clear();
    setItemSpy = vi.spyOn(Storage.prototype, "setItem");
  });

  afterEach(() => {
    cleanup();
    setItemSpy.mockRestore();
  });

  it("reorders projects alphabetically and persists the mode exactly once under StrictMode", () => {
    render(
      <StrictMode>
        <Sidebar {...baseProps} snapshot={multiProjectSnapshot} />
      </StrictMode>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Sidebar view options" }));

    const menu = screen.getByRole("menu", { name: "Sidebar view options" });
    const recentItem = within(menu).getByRole("menuitemradio", { name: /Recent Activity/ });
    expect(recentItem.getAttribute("aria-checked")).toBe("true");

    setItemSpy.mockClear();

    fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Alphabetical/ }));

    expect(getProjectButtonOrder()).toEqual(["Argmax", "Mango", "Zebra"]);

    const sortWrites = setItemSpy.mock.calls.filter(([key]) => key === projectSortModeStorageKey);
    expect(sortWrites).toHaveLength(1);
    expect(sortWrites[0]?.[1]).toBe(JSON.stringify("alphabetical"));

    expect(screen.queryByRole("menu", { name: "Sidebar view options" })).toBeNull();
  });

  it("reads the persisted sort mode on mount", () => {
    window.localStorage.setItem(projectSortModeStorageKey, JSON.stringify("alphabetical"));

    render(<Sidebar {...baseProps} snapshot={multiProjectSnapshot} />);

    expect(getProjectButtonOrder()).toEqual(["Argmax", "Mango", "Zebra"]);

    fireEvent.click(screen.getByRole("button", { name: "Sidebar view options" }));
    const alphabeticalItem = screen.getByRole("menuitemradio", { name: /Alphabetical/ });
    expect(alphabeticalItem.getAttribute("aria-checked")).toBe("true");
  });

  it("flips to manual mode when the user drags a project while sorted non-manually", () => {
    render(<Sidebar {...baseProps} snapshot={multiProjectSnapshot} />);

    // Start in default "recent" order: Zebra, Argmax, Mango.
    expect(getProjectButtonOrder()).toEqual(["Zebra", "Argmax", "Mango"]);

    // Only project groups are draggable. The "Projects" header and the
    // Pinned / Priority sections share the class but never reorder.
    const groups = screen.getAllByTestId("sidebar-project-group");
    expect(groups).toHaveLength(3);
    for (const group of groups) expect(group).toHaveAttribute("draggable", "true");
    const zebra = groups[0];
    const mango = groups[2];
    if (!zebra || !mango) throw new Error("expected project groups to render");

    // Drag Mango onto Zebra (move Mango to the top).
    const dataTransfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: vi.fn(),
      getData: vi.fn(),
    };
    fireEvent.dragStart(mango, { dataTransfer });
    fireEvent.dragOver(zebra, { dataTransfer });
    fireEvent.drop(zebra, { dataTransfer });

    // Mode flipped to manual and the drag order was persisted.
    expect(window.localStorage.getItem(projectSortModeStorageKey)).toBe(JSON.stringify("manual"));
    const persistedOrder = JSON.parse(
      window.localStorage.getItem(projectOrderStorageKey) ?? "[]",
    ) as string[];
    expect(persistedOrder[0]).toBe("project-mango");

    // The rendered order reflects the drag — Mango is now first.
    expect(getProjectButtonOrder()[0]).toBe("Mango");

    // The menu now reports Manual as the active radio.
    fireEvent.click(screen.getByRole("button", { name: "Sidebar view options" }));
    const manualItem = screen.getByRole("menuitemradio", { name: /Manual/ });
    expect(manualItem.getAttribute("aria-checked")).toBe("true");
  });
});

describe("Sidebar — project removal menu", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    resetOverlaysForTests();
  });

  it("pins a project above the sort order and keeps it pinned across mounts", () => {
    window.localStorage.setItem(projectSortModeStorageKey, JSON.stringify("alphabetical"));
    const { unmount } = render(
      <Sidebar {...baseProps} snapshot={multiProjectSnapshot} onRemoveProject={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Actions for Zebra" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin Project" }));

    expect(getProjectButtonOrder()).toEqual(["Zebra", "Argmax", "Mango"]);
    expect(screen.getByRole("button", { name: "Zebra Pinned" })).toBeInTheDocument();

    unmount();
    render(<Sidebar {...baseProps} snapshot={multiProjectSnapshot} onRemoveProject={vi.fn()} />);
    expect(getProjectButtonOrder()).toEqual(["Zebra", "Argmax", "Mango"]);

    fireEvent.click(screen.getByRole("button", { name: "Actions for Zebra" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin Project" }));
    expect(getProjectButtonOrder()).toEqual(["Argmax", "Mango", "Zebra"]);
  });

  it("opens the clicked project's folder settings and closes the menu", () => {
    render(<Sidebar {...baseProps} snapshot={multiProjectSnapshot} onRemoveProject={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Actions for Zebra" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit Project" }));

    expect(overlaysSnapshot().settingsNavigation).toMatchObject({
      group: "projects",
      sectionId: "settings-project-folders",
      projectId: "project-zebra",
    });
    expect(screen.queryByRole("menu", { name: "Zebra actions" })).not.toBeInTheDocument();
  });

  it("opens a confirm step in-place and calls onRemoveProject only after confirmation", () => {
    const onRemoveProject = vi.fn();

    render(
      <Sidebar {...baseProps} snapshot={multiProjectSnapshot} onRemoveProject={onRemoveProject} />,
    );

    // First click on the per-project "Actions" trigger — opens the menu.
    fireEvent.click(screen.getByRole("button", { name: "Actions for Zebra" }));
    const removeItem = screen.getByRole("menuitem", { name: /Remove Project/ });
    expect(removeItem).toBeInTheDocument();

    // Click "Remove project" — must NOT trigger removal yet; it swaps to confirm.
    fireEvent.click(removeItem);
    expect(onRemoveProject).not.toHaveBeenCalled();
    expect(screen.getByText(/and all its chats/)).toBeInTheDocument();

    // Cancel returns to nothing and does not remove.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onRemoveProject).not.toHaveBeenCalled();
    expect(screen.queryByText(/and all its chats/)).toBeNull();

    // Re-open and confirm — now the callback fires with the project id.
    fireEvent.click(screen.getByRole("button", { name: "Actions for Zebra" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Remove Project/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Remove$/ }));

    expect(onRemoveProject).toHaveBeenCalledTimes(1);
    expect(onRemoveProject).toHaveBeenCalledWith("project-zebra");
  });
});

describe("Sidebar — workspaces without sessions", () => {
  beforeEach(() => {
    // Clear the boot-collapse seed so each test starts with all projects
    // collapsed (matching the real per-launch behavior).
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("hides workspaces that have no matching session in the snapshot", () => {
    // Two workspaces — one with a session row, one without. The renderer
    // can't open a workspace without a session (the grid needs a sessionId),
    // so the orphan row must not show.
    const baseWorkspace = snapshot.workspaces[0];
    if (!baseWorkspace) throw new Error("snapshot fixture missing workspace");
    const snapshotWithOrphan: DashboardSnapshot = {
      ...snapshot,
      workspaces: [
        baseWorkspace,
        {
          id: "workspace-orphan",
          projectId: "project-1",
          taskLabel: "What is this project about?",
          branch: "argmax/orphan",
          baseRef: "main",
          path: "/tmp/orphan",
          state: "complete",
          sharedWorkspace: false,
          kind: "git",
          dirty: false,
          changedFiles: 0,
          lastActivityAt: "2026-05-12T15:54:00.000Z",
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
      sessions: [
        {
          id: "session-1",
          workspaceId: "workspace-1",
          provider: "codex",
          modelLabel: "GPT-5.3 Codex",
          modelId: "gpt-5.5",
          permissionMode: "auto-approve",
          agentMode: "auto",
          providerConversationId: null,
          state: "running",
          attention: "normal",
          startedAt: "2026-05-12T15:54:00.000Z",
          completedAt: null,
          lastActivityAt: "2026-05-12T15:54:00.000Z",
          prompt: "Build the dashboard",
          costUsd: 0,
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextTokens: 0,
          imported: false,
          launchKind: "agent",
        },
      ],
    };

    render(<Sidebar {...baseProps} snapshot={snapshotWithOrphan} />);

    // Sidebar boots every project collapsed; expand to see its sessions.
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));

    // The session-backed workspace is visible.
    expect(screen.getByRole("button", { name: /Build dashboard/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /What is this project about/ })).toBeNull();
  });

  it("keeps the working mark on a chat whose multitask is still running", () => {
    // The parent stays active while its launched chat is still working.
    const parentWorkspace = snapshot.workspaces[0];
    if (!parentWorkspace) throw new Error("snapshot fixture missing workspace");
    const settledSession: SessionSummary = {
      id: "session-parent",
      workspaceId: "workspace-1",
      provider: "codex",
      modelLabel: "GPT-5.3 Codex",
      modelId: "gpt-5.5",
      permissionMode: "auto-approve",
      agentMode: "auto",
      providerConversationId: null,
      state: "complete",
      attention: "normal",
      startedAt: "2026-05-12T15:54:00.000Z",
      completedAt: "2026-05-12T15:58:00.000Z",
      lastActivityAt: "2026-05-12T15:58:00.000Z",
      prompt: "Build the dashboard",
      costUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextTokens: 0,
      imported: false,
      launchKind: "agent",
    };
    const withMultitask: DashboardSnapshot = {
      ...snapshot,
      workspaces: [
        { ...parentWorkspace, state: "complete" },
        { ...parentWorkspace, id: "workspace-child", taskLabel: "Fix the heading" },
      ],
      sessions: [
        settledSession,
        {
          ...settledSession,
          id: "session-child",
          workspaceId: "workspace-child",
          state: "running",
          completedAt: null,
          launchKind: "multitask",
          launchedBySessionId: "session-parent",
        },
      ],
    };

    render(<Sidebar {...baseProps} snapshot={withMultitask} />);
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));

    const parentRow = screen.getByRole("button", { name: "Build dashboard" });
    const marker = within(parentRow).getByTestId("working-nest");
    expect(marker).toHaveClass("status-marker");
    expect(marker).toHaveAttribute("data-working", "true");
    const children = screen.getByRole("group", { name: "Chats launched from Build dashboard" });
    expect(within(children).getByRole("button", { name: /Fix the heading/ })).toBeInTheDocument();
  });

  it("boots with every project collapsed so no workspaces are visible on startup", () => {
    // Even if a previous session expanded the project (persisted as []
    // in collapsedProjectsStorageKey), each new launch should re-collapse
    // everything so the sidebar starts empty.
    window.localStorage.setItem(collapsedProjectsStorageKey, JSON.stringify([]));

    render(<Sidebar {...baseProps} snapshot={snapshot} />);

    expect(screen.getByRole("button", { name: "Show Argmax chats" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Build dashboard/ })).toBeNull();
  });
});

describe("Sidebar — date (sessions) view mode", () => {
  // Two projects, one session each, on different days so they fall into
  // distinct date buckets. System time is pinned so the buckets are stable.
  const session = (workspaceId: string, lastActivityAt: string) => ({
    id: `session-${workspaceId}`,
    workspaceId,
    provider: "codex" as const,
    modelLabel: "GPT-5.3 Codex",
    modelId: "gpt-5.5",
    permissionMode: "auto-approve" as const,
    agentMode: "auto" as const,
    providerConversationId: null,
    state: "complete" as const,
    attention: "normal" as const,
    startedAt: lastActivityAt,
    completedAt: lastActivityAt,
    lastActivityAt,
    prompt: "Do the thing",
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextTokens: 0,
    imported: false,
    launchKind: "agent",
  });

  const workspace = (id: string, projectId: string, taskLabel: string, lastActivityAt: string) => ({
    id,
    projectId,
    taskLabel,
    branch: `argmax/${id}`,
    baseRef: "main",
    path: `/tmp/${id}`,
    state: "complete" as const,
    sharedWorkspace: false,
    kind: "git" as const,
    dirty: false,
    changedFiles: 0,
    lastActivityAt,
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
  });

  const TODAY = new Date(2026, 5, 5, 9, 0, 0).toISOString();
  const RECENTLY = isoAgo(5 * 60 * 1000);
  const APRIL = new Date(2026, 3, 2, 9, 0, 0).toISOString();

  const viewSnapshot: DashboardSnapshot = {
    ...multiProjectSnapshot,
    projects: [multiProjectSnapshot.projects[0], multiProjectSnapshot.projects[1]],
    workspaces: [
      workspace("w-zebra", "project-zebra", "Zebra task today", TODAY),
      workspace("w-argmax", "project-argmax", "Argmax task in april", APRIL),
    ],
    sessions: [session("w-zebra", TODAY), session("w-argmax", APRIL)],
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    // These tests are about bucketing, ordering, and overflow, so they opt out
    // of the per-launch "collapse every group but Pinned" seed. The seed itself
    // is covered in "Sidebar — boot collapse defaults".
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 5, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("flattens sessions from every project under date headers with no project rows", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    render(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    // No section title bar: the recency labels name the list on their own.
    expect(screen.queryByText("Sessions")).toBeNull();

    // Date buckets render, newest first. Anything past 30 days lands in the
    // single Older bucket rather than a per-month header.
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.getByText("Older")).toBeInTheDocument();

    // Both sessions are visible immediately (no per-project collapse), across
    // both projects.
    expect(screen.getByRole("button", { name: /Zebra task today/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Argmax task in april/ })).toBeInTheDocument();

    // No project rows in this view.
    expect(getProjectButtonOrder()).toEqual([]);
  });

  it("orders recency buckets Today, Yesterday, Last 7 Days, Older", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    const YESTERDAY = new Date(2026, 5, 4, 9, 0, 0).toISOString();
    const THIS_WEEK = new Date(2026, 5, 2, 9, 0, 0).toISOString();
    const workspaces = [
      workspace("w-today", "project-zebra", "Task today", TODAY),
      workspace("w-yesterday", "project-zebra", "Task yesterday", YESTERDAY),
      workspace("w-week", "project-zebra", "Task this week", THIS_WEEK),
      workspace("w-older", "project-zebra", "Task long ago", APRIL),
    ];

    render(
      <Sidebar
        {...baseProps}
        snapshot={{
          ...viewSnapshot,
          workspaces,
          sessions: workspaces.map((row) => session(row.id, row.lastActivityAt)),
        }}
      />,
    );

    const today = screen.getByText("Today");
    const yesterday = screen.getByText("Yesterday");
    const week = screen.getByText("Last 7 Days");
    const older = screen.getByText("Older");
    expect(rendersAfter(today, yesterday)).toBe(true);
    expect(rendersAfter(yesterday, week)).toBe(true);
    expect(rendersAfter(week, older)).toBe(true);

    // Each bucket holds its own session, and no session is repeated.
    expect(screen.getAllByRole("button", { name: /Task today/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Task this week/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Task yesterday/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Task long ago/ })).toHaveLength(1);
  });

  it("floats a pinned session into a Pinned section and out of its date bucket", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    const pinnedSnapshot: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces: [
        { ...workspace("w-zebra", "project-zebra", "Zebra task today", TODAY), pinned: true },
        workspace("w-argmax", "project-argmax", "Argmax task in april", APRIL),
      ],
      sessions: [session("w-zebra", TODAY), session("w-argmax", APRIL)],
    };

    render(<Sidebar {...baseProps} snapshot={pinnedSnapshot} />);

    // The pinned session renders inside the Pinned section.
    const pinnedGroup = screen.getByTestId("sidebar-pinned-group");
    expect(within(pinnedGroup).getByText("Pinned")).toBeInTheDocument();
    expect(
      within(pinnedGroup).getByRole("button", { name: /Zebra task today/ }),
    ).toBeInTheDocument();

    // It's pulled out of its date bucket — it was the only Today session, so the
    // Today bucket is gone, and it appears exactly once (not duplicated).
    expect(screen.queryByText("Today")).toBeNull();
    expect(screen.getByText("Older")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Zebra task today/ })).toHaveLength(1);
  });

  it("reorders pinned chats by drag and persists the order", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    const pinnedSnapshot: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces: [
        { ...workspace("w-a", "project-zebra", "Alpha chat", TODAY), pinned: true },
        { ...workspace("w-b", "project-zebra", "Bravo chat", APRIL), pinned: true },
      ],
      sessions: [session("w-a", TODAY), session("w-b", APRIL)],
    };

    render(<Sidebar {...baseProps} snapshot={pinnedSnapshot} />);
    const pinnedRows = (): HTMLElement[] =>
      within(screen.getByTestId("sidebar-pinned-group")).getAllByTestId("sidebar-pinned-row");
    const pinnedNames = (): string[] => pinnedRows().map((row) => row.textContent ?? "");
    expect(pinnedNames()[0]).toContain("Alpha chat");

    const rows = pinnedRows();
    const data = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    fireEvent.dragStart(rows[1], { dataTransfer: data });
    fireEvent.dragOver(rows[0], { dataTransfer: data });
    fireEvent.drop(rows[0], { dataTransfer: data });

    expect(pinnedNames()[0]).toContain("Bravo chat");
    expect(
      JSON.parse(window.localStorage.getItem("argmax.sidebar.workspaceOrder") ?? "{}"),
    ).toEqual({
      pinned: ["w-b", "w-a"],
    });
  });

  it("collapses a date bucket with the chevron and caps overflow behind Show more", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    // 12 sessions, all Today → over the 5-row cap.
    const workspaces = Array.from({ length: 12 }, (_, i) =>
      workspace(
        `w-${i}`,
        "project-zebra",
        `Today task ${i}`,
        new Date(2026, 5, 5, 6, i).toISOString(),
      ),
    );
    const overflowSnapshot: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces,
      sessions: workspaces.map((w) => session(w.id, w.lastActivityAt)),
    };

    render(<Sidebar {...baseProps} snapshot={overflowSnapshot} />);

    // Only the first 5 render; the rest hide behind "Show more".
    expect(screen.getAllByRole("button", { name: /Today task/ })).toHaveLength(5);
    const showMore = screen.getByRole("button", { name: /Show 7 more Today chats/ });
    fireEvent.click(showMore);
    expect(screen.getAllByRole("button", { name: /Today task/ })).toHaveLength(12);

    // The chevron collapses the whole bucket.
    fireEvent.click(screen.getByRole("button", { name: "Hide Today chats" }));
    expect(screen.queryByRole("button", { name: /Today task/ })).toBeNull();
    expect(window.localStorage.getItem(collapsedDateGroupsStorageKey)).toBe(
      JSON.stringify(["today"]),
    );
  });

  it("show less returns an overflowed date bucket to five rows when the selected session is older", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    const workspaces = Array.from({ length: 12 }, (_, i) =>
      workspace(
        `w-${i}`,
        "project-zebra",
        `Today task ${i}`,
        new Date(2026, 5, 5, 6, i).toISOString(),
      ),
    );
    const overflowSnapshot: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces,
      sessions: workspaces.map((w) => session(w.id, w.lastActivityAt)),
    };

    render(<Sidebar {...baseProps} selectedWorkspaceId="w-0" snapshot={overflowSnapshot} />);

    expect(screen.getAllByRole("button", { name: /Today task/ })).toHaveLength(5);
    expect(screen.getByRole("button", { name: /Today task 0/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Show 7 more Today chats/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Show 7 more Today chats/ }));
    expect(screen.getAllByRole("button", { name: /Today task/ })).toHaveLength(12);

    fireEvent.click(screen.getByRole("button", { name: /Show fewer Today chats/ }));
    expect(screen.getAllByRole("button", { name: /Today task/ })).toHaveLength(5);
    expect(screen.getByRole("button", { name: /Today task 0/ })).toBeInTheDocument();
  });

  it("show less returns an overflowed project to five rows when the selected session is older", () => {
    const workspaces = Array.from({ length: 12 }, (_, i) =>
      workspace(
        `w-${i}`,
        "project-zebra",
        `Zebra task ${i}`,
        new Date(2026, 5, 5, 6, i).toISOString(),
      ),
    );
    const overflowSnapshot: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces,
      sessions: workspaces.map((w) => session(w.id, w.lastActivityAt)),
    };

    render(<Sidebar {...baseProps} selectedWorkspaceId="w-0" snapshot={overflowSnapshot} />);

    // The selected session auto-expands its project group at mount, so the
    // capped five rows are visible without a manual "Show" click.
    expect(screen.getAllByRole("button", { name: /Zebra task/ })).toHaveLength(5);
    expect(screen.getByRole("button", { name: /Zebra task 0/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Show 7 more Zebra chats/ }));
    expect(screen.getAllByRole("button", { name: /Zebra task/ })).toHaveLength(12);

    fireEvent.click(screen.getByRole("button", { name: /Show fewer Zebra chats/ }));
    expect(screen.getAllByRole("button", { name: /Zebra task/ })).toHaveLength(5);
    expect(screen.getByRole("button", { name: /Zebra task 0/ })).toBeInTheDocument();
  });

  it("auto-expands the collapsed bucket that hosts the selected session", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    window.localStorage.setItem(collapsedDateGroupsStorageKey, JSON.stringify(["today"]));

    render(<Sidebar {...baseProps} selectedWorkspaceId="w-zebra" snapshot={viewSnapshot} />);

    // A launch selects the new session; its bucket must not hide the row.
    expect(screen.getByRole("button", { name: /Zebra task today/ })).toBeInTheDocument();
    expect(window.localStorage.getItem(collapsedDateGroupsStorageKey)).toBe(JSON.stringify([]));
  });

  it("reveals a newly appeared Today session without unfolding Older", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    window.localStorage.setItem(collapsedDateGroupsStorageKey, JSON.stringify(["today", "older"]));

    const THIS_WEEK = new Date(2026, 5, 2, 9, 0, 0).toISOString();
    const seeded: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces: [workspace("w-seed", "project-zebra", "Seed task", THIS_WEEK)],
      sessions: [session("w-seed", THIS_WEEK)],
    };

    const { rerender } = render(<Sidebar {...baseProps} snapshot={seeded} />);

    // One delta adds a Today row and an Older row. Only Today should open.
    rerender(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    expect(screen.getByRole("button", { name: /Zebra task today/ })).toBeInTheDocument();
    // Older is a history dump, not a launch confirmation. A stale row landing
    // in the same delta must not unfold it.
    expect(screen.queryByRole("button", { name: /Argmax task in april/ })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(collapsedDateGroupsStorageKey) ?? "[]")).toEqual([
      "older",
    ]);
  });

  it("does not auto-expand Older when its session is selected", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    window.localStorage.setItem(collapsedDateGroupsStorageKey, JSON.stringify(["older"]));

    render(<Sidebar {...baseProps} selectedWorkspaceId="w-argmax" snapshot={viewSnapshot} />);

    expect(screen.queryByRole("button", { name: /Argmax task in april/ })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(collapsedDateGroupsStorageKey) ?? "[]")).toEqual([
      "older",
    ]);
  });

  it("does not re-expand a group when a workspace drops out of the snapshot and returns", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    window.localStorage.setItem(collapsedDateGroupsStorageKey, JSON.stringify(["today"]));

    const { rerender } = render(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    expect(screen.queryByRole("button", { name: /Zebra task today/ })).toBeNull();

    const withoutToday: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces: viewSnapshot.workspaces.filter((row) => row.id !== "w-zebra"),
      sessions: viewSnapshot.sessions.filter((row) => row.workspaceId !== "w-zebra"),
    };
    rerender(<Sidebar {...baseProps} snapshot={withoutToday} />);
    rerender(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    expect(screen.queryByRole("button", { name: /Zebra task today/ })).toBeNull();
    expect(
      JSON.parse(window.localStorage.getItem(collapsedDateGroupsStorageKey) ?? "[]"),
    ).toContain("today");
  });

  it("toggles a date bucket by clicking the row, not just the chevron", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    render(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    // Sessions start visible; click the date header row itself (its label) to
    // collapse — no chevron needed.
    expect(screen.getByRole("button", { name: /Zebra task today/ })).toBeInTheDocument();
    fireEvent.click(screen.getByText("Today"));
    expect(screen.queryByRole("button", { name: /Zebra task today/ })).toBeNull();
    expect(window.localStorage.getItem(collapsedDateGroupsStorageKey)).toBe(
      JSON.stringify(["today"]),
    );

    // Clicking the row again expands it back.
    fireEvent.click(screen.getByText("Today"));
    expect(screen.getByRole("button", { name: /Zebra task today/ })).toBeInTheDocument();
  });

  it("toggles a project's sessions by clicking the project row background", () => {
    // Default (projects) view boots collapsed. Clicking the row container —
    // not the project-name button, not the chevron — expands it.
    render(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    const zebraName = screen.getByRole("button", { name: "Zebra" });
    const zebraRow = innermostContaining("sidebar-header-row", zebraName);

    expect(screen.queryByRole("button", { name: /Zebra task today/ })).toBeNull();
    fireEvent.click(zebraRow);
    expect(screen.getByRole("button", { name: /Zebra task today/ })).toBeInTheDocument();
    fireEvent.click(zebraRow);
    expect(screen.queryByRole("button", { name: /Zebra task today/ })).toBeNull();
  });

  it("switches to date mode from the menu and persists the choice", () => {
    render(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    // Defaults to project grouping: project rows, no recency buckets.
    expect(getProjectButtonOrder()).toEqual(["Zebra", "Argmax"]);
    expect(screen.queryByText("Today")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Sidebar view options" }));
    const menu = screen.getByRole("menu", { name: "Sidebar view options" });
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Date" }));

    expect(window.localStorage.getItem(sidebarViewModeStorageKey)).toBe(JSON.stringify("sessions"));
    expect(screen.queryByText("Sessions")).toBeNull();
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(getProjectButtonOrder()).toEqual([]);

    // Choosing a grouping closes the menu like any other menu choice.
    expect(screen.queryByRole("menu", { name: "Sidebar view options" })).toBeNull();

    // The trigger follows the relocated cluster onto the Today header, so the
    // user can switch back from there.
    const trigger = screen.getByRole("button", { name: "Sidebar view options" });
    expect(innermostContaining("sidebar-header-row", trigger)).toBe(
      innermostContaining("sidebar-header-row", screen.getByText("Today")),
    );
    fireEvent.click(trigger);
    const relocated = screen.getByRole("menu", { name: "Sidebar view options" });
    fireEvent.click(within(relocated).getByRole("menuitemradio", { name: "Projects" }));
    expect(window.localStorage.getItem(sidebarViewModeStorageKey)).toBe(JSON.stringify("projects"));
    expect(getProjectButtonOrder()).toEqual(["Zebra", "Argmax"]);
  });

  // Structural helper: which header row hosts a given label?
  function headerRowFor(label: string): HTMLElement {
    return innermostContaining("sidebar-header-row", screen.getByText(label));
  }

  it("hosts the new-session and view-options actions on the newest recency header", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    render(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    const today = headerRowFor("Today");
    expect(within(today).getByRole("button", { name: "Add Project" })).toBeInTheDocument();
    expect(within(today).getByRole("button", { name: "Sidebar view options" })).toBeInTheDocument();
    // The header still collapses its own rows.
    expect(within(today).getByRole("button", { name: "Hide Today chats" })).toBeInTheDocument();

    // Older buckets stay plain collapsible labels.
    const older = headerRowFor("Older");
    expect(within(older).queryByRole("button", { name: "Add Project" })).toBeNull();
    expect(within(older).queryByRole("button", { name: "Sidebar view options" })).toBeNull();
  });

  it("hosts the same actions on the Projects header in projects view", () => {
    render(<Sidebar {...baseProps} snapshot={viewSnapshot} />);

    // Projects view gets a real list header instead of a label-less strip, so
    // the … / + cluster sits on the same line the recency header uses.
    const header = headerRowFor("Projects");
    expect(within(header).getByRole("button", { name: "Add Project" })).toBeInTheDocument();
    expect(
      within(header).getByRole("button", { name: "Sidebar view options" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("rail-heading")).toBeNull();
  });

  it("falls through to the next bucket when the newest one is empty", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    // The only Today session is pinned, so the Today bucket is omitted.
    const pinnedSnapshot: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces: [
        { ...workspace("w-zebra", "project-zebra", "Zebra task today", TODAY), pinned: true },
        workspace("w-argmax", "project-argmax", "Argmax task in april", APRIL),
      ],
    };

    render(<Sidebar {...baseProps} snapshot={pinnedSnapshot} />);

    expect(screen.queryByText("Today")).toBeNull();
    const older = headerRowFor("Older");
    expect(within(older).getByRole("button", { name: "Add Project" })).toBeInTheDocument();
    expect(within(older).getByRole("button", { name: "Sidebar view options" })).toBeInTheDocument();

    // Pinned keeps its plain header.
    const pinned = headerRowFor("Pinned");
    expect(within(pinned).queryByRole("button", { name: "Add Project" })).toBeNull();
  });

  it("keeps the actions off the Pinned and Priority headers", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    const attentionSnapshot: DashboardSnapshot = {
      ...viewSnapshot,
      workspaces: [
        { ...workspace("w-pinned", "project-zebra", "Pinned task", TODAY), pinned: true },
        workspace("w-blocked", "project-zebra", "Blocked task", TODAY),
        workspace("w-plain", "project-zebra", "Plain task", TODAY),
      ],
      sessions: [
        session("w-pinned", TODAY),
        {
          // Recent enough to still be triage: Priority drops a row 30 minutes
          // after its last message.
          ...session("w-blocked", TODAY),
          state: "waiting" as const,
          attention: "blocked" as const,
          attentionChangedAt: RECENTLY,
          lastActivityAt: RECENTLY,
        },
        session("w-plain", TODAY),
      ],
    };

    render(<Sidebar {...baseProps} showPriority snapshot={attentionSnapshot} />);

    for (const label of ["Pinned", "Priority"]) {
      const row = headerRowFor(label);
      expect(within(row).queryByRole("button", { name: "Add Project" })).toBeNull();
      expect(within(row).queryByRole("button", { name: "Sidebar view options" })).toBeNull();
    }

    expect(
      within(headerRowFor("Today")).getByRole("button", { name: "Add Project" }),
    ).toBeInTheDocument();
  });

  it("does not collapse the newest group when the new-session action is clicked", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    const onAddProject = vi.fn();

    render(<Sidebar {...baseProps} onAddProject={onAddProject} snapshot={viewSnapshot} />);

    fireEvent.click(screen.getByRole("button", { name: "Add Project" }));

    expect(onAddProject).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Zebra task today/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide Today chats" })).toBeInTheDocument();
  });
});

describe("Sidebar — Priority section", () => {
  const MINUTES_AGO_5 = isoAgo(5 * 60 * 1000);
  const MINUTES_AGO_10 = isoAgo(10 * 60 * 1000);
  const MINUTES_AGO_15 = isoAgo(15 * 60 * 1000);
  const MINUTES_AGO_45 = isoAgo(45 * 60 * 1000);

  const session = (
    workspaceId: string,
    attention: "normal" | "blocked" | "review-ready",
    attentionChangedAt: string,
  ) => ({
    id: `session-${workspaceId}`,
    workspaceId,
    provider: "codex" as const,
    modelLabel: "GPT-5.3 Codex",
    modelId: "gpt-5.5",
    permissionMode: "auto-approve" as const,
    agentMode: "auto" as const,
    providerConversationId: null,
    state: attention === "blocked" ? ("waiting" as const) : ("complete" as const),
    attention,
    attentionChangedAt,
    startedAt: "2026-05-12T15:00:00.000Z",
    completedAt: null,
    lastActivityAt: attentionChangedAt,
    prompt: "Do the thing",
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextTokens: 0,
    imported: false,
    launchKind: "agent",
  });

  const workspace = (id: string, taskLabel: string, priorityDismissedAt?: string) => ({
    id,
    projectId: "project-1",
    taskLabel,
    branch: `argmax/${id}`,
    baseRef: "main",
    path: `/tmp/${id}`,
    state: "running" as const,
    sharedWorkspace: false,
    kind: "git" as const,
    dirty: false,
    changedFiles: 0,
    lastActivityAt: "2026-05-12T15:54:00.000Z",
    pinned: false,
    priorityDismissedAt: priorityDismissedAt ?? null,
    priorityAddedAt: null,
    prState: null,
    prNumber: null,
    icon: null,
    iconColor: null,
    prCreatedAt: null,
    prMergedAt: null,
    prCheckState: null,
    prActivityAt: null,
  });

  const prioritySnapshot: DashboardSnapshot = {
    ...snapshot,
    workspaces: [workspace("w-blocked", "Blocked task"), workspace("w-calm", "Calm task")],
    sessions: [
      session("w-blocked", "blocked", MINUTES_AGO_10),
      session("w-calm", "normal", MINUTES_AGO_10),
    ],
  };

  beforeEach(() => {
    window.localStorage.clear();
    // Projects still boot collapsed here, but Priority starts expanded so these
    // tests can assert on its rows. The launch seed is covered separately.
    window.sessionStorage.clear();
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("floats attention-worthy sessions above collapsed projects", () => {
    render(<Sidebar {...baseProps} showPriority snapshot={prioritySnapshot} />);

    // The priority row is visible even though its project boots collapsed;
    // the calm workspace stays hidden inside the collapsed project group.
    expect(screen.getByText("Priority")).toBeInTheDocument();
    const blockedRow = screen.getByRole("button", { name: /Blocked task/ });
    expect(blockedRow).toHaveAttribute("title", expect.stringContaining("waiting for input"));
    expect(screen.queryByRole("button", { name: /Calm task/ })).toBeNull();
  });

  it("keeps a read reply in Priority until leaving the selected chat", () => {
    const data = {
      ...prioritySnapshot,
      workspaces: [
        {
          ...workspace("w-review", "Review task"),
          lastViewedAt: MINUTES_AGO_15,
          lastActivityAt: MINUTES_AGO_5,
        },
      ],
      sessions: [session("w-review", "review-ready", MINUTES_AGO_5)],
    };
    const props = { ...baseProps, showPriority: true, snapshot: data };
    const { rerender } = render(<Sidebar {...props} selectedWorkspaceId={null} />);
    expect(screen.getByRole("button", { name: /Review task/ })).toBeInTheDocument();
    rerender(<Sidebar {...props} selectedWorkspaceId="w-review" />);
    expect(screen.getByRole("button", { name: /Review task/ })).toBeInTheDocument();
    const readData = {
      ...data,
      workspaces: data.workspaces.map((row) => ({ ...row, lastViewedAt: MINUTES_AGO_5 })),
    };
    rerender(<Sidebar {...props} snapshot={readData} selectedWorkspaceId={null} />);
    expect(screen.queryByText("Priority")).not.toBeInTheDocument();
    rerender(<Sidebar {...props} snapshot={readData} selectedWorkspaceId="w-review" />);
    expect(screen.queryByText("Priority")).not.toBeInTheDocument();
  });

  it("renders nothing when the setting is off", () => {
    render(<Sidebar {...baseProps} showPriority={false} snapshot={prioritySnapshot} />);
    expect(screen.queryByText("Priority")).toBeNull();
  });

  it("persists dragged Priority order across remounts, activity changes, and sidebar views", () => {
    const orderedSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      workspaces: [
        workspace("w-blocked", "Blocked task"),
        { ...workspace("w-review", "Review task"), priorityAddedAt: MINUTES_AGO_10 },
      ],
      sessions: [
        session("w-blocked", "blocked", MINUTES_AGO_10),
        session("w-review", "review-ready", MINUTES_AGO_5),
      ],
    };
    window.localStorage.setItem(
      "argmax.sidebar.workspaceOrder",
      JSON.stringify({ pinned: ["w-pin"] }),
    );
    const props = { ...baseProps, showPriority: true, snapshot: orderedSnapshot };
    const { unmount } = render(<Sidebar {...props} />);
    const names = () =>
      screen
        .getAllByRole("button", { name: /Blocked task|Review task|New task/ })
        .map((row) => row.getAttribute("title")?.split(" — ")[0]);
    expect(names()).toEqual(["Blocked task", "Review task"]);

    const source = innermostContaining(
      "sidebar-priority-row",
      screen.getByRole("button", { name: /Review task/ }),
    );
    const target = innermostContaining(
      "sidebar-priority-row",
      screen.getByRole("button", { name: /Blocked task/ }),
    );
    expect(source).toHaveAttribute("draggable", "true");
    const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    fireEvent.dragEnd(source, { dataTransfer });
    expect(names()).toEqual(["Review task", "Blocked task"]);
    expect(JSON.parse(window.localStorage.getItem("argmax.sidebar.workspaceOrder")!)).toEqual({
      pinned: ["w-pin"],
      priority: ["w-review", "w-blocked"],
    });

    unmount();
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    render(
      <Sidebar
        {...props}
        snapshot={{
          ...orderedSnapshot,
          workspaces: [...orderedSnapshot.workspaces, workspace("w-new", "New task")],
          sessions: [
            session("w-blocked", "blocked", MINUTES_AGO_5),
            session("w-review", "normal", MINUTES_AGO_5),
            { ...session("w-new", "normal", MINUTES_AGO_5), state: "running" },
          ],
        }}
      />,
    );
    expect(names()).toEqual(["Review task", "Blocked task", "New task"]);
  });

  it("reorders Priority by dragging a chat title without opening the chat", () => {
    const onOpenWorkspaceChat = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        onOpenWorkspaceChat={onOpenWorkspaceChat}
        showPriority
        snapshot={{
          ...prioritySnapshot,
          workspaces: [
            workspace("w-blocked", "Blocked task"),
            workspace("w-second", "Second task"),
          ],
          sessions: [
            session("w-blocked", "blocked", MINUTES_AGO_5),
            session("w-second", "blocked", MINUTES_AGO_10),
          ],
        }}
      />,
    );
    const source = screen.getByRole("button", { name: /Second task/ });
    const target = screen.getByRole("button", { name: /Blocked task/ });
    const rect = vi
      .spyOn(innermostContaining("session-row", target), "getBoundingClientRect")
      .mockReturnValue({
        left: 0,
        right: 200,
        top: 0,
        bottom: 40,
        x: 0,
        y: 0,
        width: 200,
        height: 40,
        toJSON: () => ({}),
      });
    const pointer = (type: string, clientY: number) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 30,
        clientY,
      });
      Object.defineProperty(event, "pointerId", { value: 7 });
      return event;
    };
    try {
      fireEvent(source, pointer("pointerdown", 60));
      fireEvent(window, pointer("pointermove", 20));
      fireEvent(window, pointer("pointerup", 20));
      fireEvent.click(source);
      expect(onOpenWorkspaceChat).not.toHaveBeenCalled();
      expect(screen.getAllByRole("button", { name: /Blocked task|Second task/ })[0]).toBe(source);
      expect(JSON.parse(window.localStorage.getItem("argmax.sidebar.workspaceOrder")!)).toEqual({
        priority: ["w-second", "w-blocked"],
      });
    } finally {
      rect.mockRestore();
      resetWorkspaceDragForTests();
    }
  });

  it("removes a priority row from its home group", () => {
    render(<Sidebar {...baseProps} showPriority snapshot={prioritySnapshot} />);

    // Expanding the project group must not produce a second copy of the
    // blocked row — a workspace lives in exactly one section at a time.
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));
    expect(screen.getAllByRole("button", { name: /Blocked task/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Calm task/ })).toBeInTheDocument();
  });

  it("clears read inactive priority chats from the action on the section header", () => {
    const onClearPriority = vi.fn();
    const mixedSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      workspaces: [
        workspace("w-blocked", "Blocked task"),
        { ...workspace("w-calm", "Calm task"), priorityAddedAt: MINUTES_AGO_15 },
        { ...workspace("w-running", "Active task"), priorityAddedAt: MINUTES_AGO_15 },
        {
          ...workspace("w-unread", "Unread task"),
          priorityAddedAt: MINUTES_AGO_15,
          lastViewedAt: "2026-05-12T14:00:00.000Z",
        },
      ],
      sessions: [
        ...prioritySnapshot.sessions,
        { ...session("w-running", "normal", MINUTES_AGO_10), state: "running" },
        session("w-unread", "normal", MINUTES_AGO_10),
      ],
    };

    render(
      <Sidebar
        {...baseProps}
        showPriority
        onClearPriority={onClearPriority}
        snapshot={mixedSnapshot}
      />,
    );

    const header = innermostContaining("sidebar-header-row", screen.getByText("Priority"));
    fireEvent.click(within(header).getByRole("button", { name: "Clear Priority" }));

    // A running chat stays in Priority; an unread one clears with the rest.
    expect(onClearPriority).toHaveBeenCalledWith(["w-blocked", "w-calm", "w-unread"]);
    // The click belongs to the button, not the header's collapse toggle.
    expect(screen.getByRole("button", { name: "Hide Priority chats" })).toBeInTheDocument();
  });

  it("shows a project subtitle on priority rows but not under project groups", () => {
    render(<Sidebar {...baseProps} showPriority snapshot={prioritySnapshot} />);

    // The priority row carries the owning project's name as a second line.
    const blockedRow = screen.getByRole("button", { name: /Blocked task/ });
    expect(within(blockedRow).getByText("Argmax")).toBeInTheDocument();

    // A row under its project group skips the subtitle — the header names it.
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));
    const calmRow = screen.getByRole("button", { name: /Calm task/ });
    expect(within(calmRow).queryByText("Argmax")).toBeNull();
  });

  it("keeps a pinned session in Pinned even when it qualifies for Priority", () => {
    const pinnedAttentionSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      workspaces: [
        ...prioritySnapshot.workspaces,
        { ...workspace("w-pinned-blocked", "Pinned blocked"), pinned: true },
      ],
      sessions: [
        ...prioritySnapshot.sessions,
        session("w-pinned-blocked", "blocked", MINUTES_AGO_10),
      ],
    };

    render(<Sidebar {...baseProps} showPriority snapshot={pinnedAttentionSnapshot} />);

    const pinnedGroup = screen.getByTestId("sidebar-pinned-group");
    const priorityGroup = screen.getByTestId("sidebar-priority-group");
    expect(within(pinnedGroup).getByRole("button", { name: /Pinned blocked/ })).toBeInTheDocument();
    expect(within(priorityGroup).getByRole("button", { name: /Blocked task/ })).toBeInTheDocument();
    expect(within(priorityGroup).queryByRole("button", { name: /Pinned blocked/ })).toBeNull();
  });

  it("does not offer Add to priority on a pinned row", () => {
    const onAddToPriority = vi.fn();
    const pinnedSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      workspaces: [
        ...prioritySnapshot.workspaces,
        { ...workspace("w-pinned", "Pinned task"), pinned: true },
      ],
      sessions: [...prioritySnapshot.sessions, session("w-pinned", "normal", MINUTES_AGO_10)],
    };

    render(
      <Sidebar
        {...baseProps}
        showPriority
        onAddToPriority={onAddToPriority}
        snapshot={pinnedSnapshot}
      />,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: /Pinned task/ }));
    expect(screen.queryByRole("menuitem", { name: "Add to Priority" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Mark Done" })).toBeNull();
  });

  it("collapses and expands the Priority section from its header chevron", () => {
    render(<Sidebar {...baseProps} showPriority snapshot={prioritySnapshot} />);

    // The chevron sits inside the label cluster so it hugs the word, matching
    // every recency header.
    const chevron = screen.getByRole("button", { name: "Hide Priority chats" });
    const label = screen.getByTestId("sidebar-priority-label");
    expect(label).toContainElement(chevron);
    expect(label).toContainElement(screen.getByText("Priority"));

    fireEvent.click(chevron);
    expect(screen.queryByRole("button", { name: /Blocked task/ })).toBeNull();
    expect(screen.getByText("Priority")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show Priority chats" }));
    expect(screen.getByRole("button", { name: /Blocked task/ })).toBeInTheDocument();
  });

  it("persists the Priority collapse alongside the date groups", () => {
    render(<Sidebar {...baseProps} showPriority snapshot={prioritySnapshot} />);

    fireEvent.click(screen.getByRole("button", { name: "Hide Priority chats" }));

    expect(
      JSON.parse(window.localStorage.getItem(collapsedDateGroupsStorageKey) ?? "[]"),
    ).toContain("priority");

    cleanup();
    render(<Sidebar {...baseProps} showPriority snapshot={prioritySnapshot} />);
    expect(screen.getByRole("button", { name: "Show Priority chats" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Blocked task/ })).toBeNull();
  });

  it("collapses Pinned the same way, and keeps it above Priority", () => {
    const pinnedSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      workspaces: [
        ...prioritySnapshot.workspaces,
        { ...workspace("w-pinned", "Pinned task"), pinned: true },
      ],
      sessions: [...prioritySnapshot.sessions, session("w-pinned", "normal", MINUTES_AGO_10)],
    };

    render(<Sidebar {...baseProps} showPriority snapshot={pinnedSnapshot} />);

    expect(rendersAfter(screen.getByText("Pinned"), screen.getByText("Priority"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Hide Pinned chats" }));
    expect(screen.queryByRole("button", { name: /Pinned task/ })).toBeNull();
    // Collapsing one section leaves the other alone.
    expect(screen.getByRole("button", { name: /Blocked task/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show Pinned chats" }));
    expect(screen.getByRole("button", { name: /Pinned task/ })).toBeInTheDocument();
  });

  it("marks a priority row done from the context menu", () => {
    const onRemoveFromPriority = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        showPriority
        onRemoveFromPriority={onRemoveFromPriority}
        snapshot={prioritySnapshot}
      />,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: /Blocked task/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark Done" }));

    expect(onRemoveFromPriority).toHaveBeenCalledWith("w-blocked");
  });

  it("adds a non-priority row from the context menu", () => {
    const onAddToPriority = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        showPriority
        onAddToPriority={onAddToPriority}
        snapshot={prioritySnapshot}
      />,
    );

    // The calm row sits in its project group; its menu offers Add, not Done.
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));
    fireEvent.contextMenu(screen.getByRole("button", { name: /Calm task/ }));
    expect(screen.queryByRole("menuitem", { name: "Mark Done" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to Priority" }));

    expect(onAddToPriority).toHaveBeenCalledWith("w-calm");
  });

  it("floats a manually added workspace without attention", () => {
    const manualSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      workspaces: [
        workspace("w-blocked", "Blocked task"),
        { ...workspace("w-calm", "Calm task"), priorityAddedAt: MINUTES_AGO_15 },
      ],
    };
    render(<Sidebar {...baseProps} showPriority snapshot={manualSnapshot} />);

    // Both rows float: the blocked one by attention, the calm one manually.
    expect(screen.getByText("Priority")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Calm task/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Blocked task/ })).toBeInTheDocument();
  });

  it("keeps an unresolved row after more than 30 minutes", () => {
    const quietSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      sessions: [
        session("w-blocked", "blocked", MINUTES_AGO_45),
        session("w-calm", "normal", MINUTES_AGO_45),
      ],
    };
    render(<Sidebar {...baseProps} showPriority snapshot={quietSnapshot} />);
    expect(screen.getByText("Priority")).toBeInTheDocument();
  });

  it("keeps an unresolved row when time passes without a delta", () => {
    vi.useFakeTimers();
    try {
      render(<Sidebar {...baseProps} showPriority snapshot={prioritySnapshot} />);
      expect(screen.getByRole("button", { name: /Blocked task/ })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(21 * 60 * 1000);
      });
      expect(screen.getByText("Priority")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides a dismissed workspace whose attention has not changed since", () => {
    const dismissedSnapshot: DashboardSnapshot = {
      ...prioritySnapshot,
      workspaces: [
        // Dismissed after the attention change, so the row stays down.
        workspace("w-blocked", "Blocked task", MINUTES_AGO_5),
        workspace("w-calm", "Calm task"),
      ],
    };
    render(<Sidebar {...baseProps} showPriority snapshot={dismissedSnapshot} />);
    expect(screen.queryByText("Priority")).toBeNull();
  });
});

describe("Sidebar — working rows in Priority", () => {
  const MINUTES_AGO_10 = isoAgo(10 * 60 * 1000);
  const workingWorkspace = (
    id: string,
    taskLabel: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    id,
    projectId: "project-1",
    taskLabel,
    branch: `argmax/${id}`,
    baseRef: "main",
    path: `/tmp/${id}`,
    state: "running" as const,
    sharedWorkspace: false,
    kind: "git" as const,
    dirty: false,
    changedFiles: 0,
    lastActivityAt: MINUTES_AGO_10,
    pinned: false,
    priorityDismissedAt: null,
    priorityAddedAt: null,
    prState: null,
    prNumber: null,
    prCreatedAt: null,
    prMergedAt: null,
    prCheckState: null,
    prActivityAt: null,
    icon: null,
    iconColor: null,
    ...overrides,
  });

  const workingSession = (workspaceId: string, state: "running" | "complete" = "running") => ({
    id: `session-${workspaceId}`,
    workspaceId,
    provider: "codex" as const,
    modelLabel: "GPT-5.3 Codex",
    modelId: "gpt-5.5",
    permissionMode: "auto-approve" as const,
    agentMode: "auto" as const,
    providerConversationId: null,
    state,
    attention: "normal" as const,
    attentionChangedAt: MINUTES_AGO_10,
    startedAt: MINUTES_AGO_10,
    completedAt: null,
    lastActivityAt: MINUTES_AGO_10,
    prompt: "Do the thing",
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextTokens: 0,
    imported: false,
    launchKind: "agent",
  });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("floats a running session into Priority, out of its date bucket", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={{
          ...snapshot,
          workspaces: [workingWorkspace("w-live", "Live task")],
          sessions: [workingSession("w-live")],
        }}
      />,
    );

    expect(screen.getByText("Priority")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Live task/ })).toBeInTheDocument();
    // The row left its date bucket, so Today holds nothing and never renders.
    expect(screen.queryByText("Today")).toBeNull();
  });

  it("drops a session back into its date bucket when the turn ends", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={{
          ...snapshot,
          workspaces: [workingWorkspace("w-live", "Live task")],
          sessions: [workingSession("w-live", "complete")],
        }}
      />,
    );

    expect(screen.queryByText("Priority")).toBeNull();
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Live task/ })).toBeInTheDocument();
  });

  it("sorts a working row above the attention rows and out of the project groups", () => {
    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={{
          ...snapshot,
          workspaces: [
            workingWorkspace("w-live", "Live task"),
            workingWorkspace("w-failed", "Failed task"),
          ],
          sessions: [
            workingSession("w-live"),
            {
              ...workingSession("w-failed"),
              state: "failed" as const,
              attention: "failed" as const,
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Priority")).toBeInTheDocument();
    expect(
      rendersAfter(
        screen.getByRole("button", { name: /Live task/ }),
        screen.getByRole("button", { name: /Failed task/ }),
      ),
    ).toBe(true);
    // Both rows left their project group: expanding it must not duplicate them.
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));
    expect(screen.getAllByRole("button", { name: /Live task/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Failed task/ })).toHaveLength(1);
  });

  it("keeps a pinned working session in Pinned", () => {
    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={{
          ...snapshot,
          workspaces: [workingWorkspace("w-live", "Live task", { pinned: true })],
          sessions: [workingSession("w-live")],
        }}
      />,
    );

    expect(screen.queryByText("Priority")).toBeNull();
    expect(screen.getByRole("button", { name: /Live task/ })).toBeInTheDocument();
  });

  it("sorts all working rows at top (newest first) followed by non-working rows (newest first)", () => {
    const t1 = isoAgo(1 * 60 * 1000);
    const t2 = isoAgo(2 * 60 * 1000);
    const t5 = isoAgo(5 * 60 * 1000);
    const t8 = isoAgo(8 * 60 * 1000);

    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={{
          ...snapshot,
          workspaces: [
            workingWorkspace("w-work-old", "Working Old", { lastActivityAt: t5 }),
            workingWorkspace("w-work-new", "Working New", { lastActivityAt: t1 }),
            workingWorkspace("w-attn-new", "Attn New", { lastActivityAt: t2 }),
            workingWorkspace("w-attn-old", "Attn Old", { lastActivityAt: t8 }),
          ],
          sessions: [
            { ...workingSession("w-work-old"), lastActivityAt: t5 },
            { ...workingSession("w-work-new"), lastActivityAt: t1 },
            {
              ...workingSession("w-attn-new", "complete"),
              state: "waiting" as const,
              attention: "blocked" as const,
              attentionChangedAt: t2,
              lastActivityAt: t2,
            },
            {
              // Same reason as "Attn New", so this pair still tests recency
              // rather than the rank that would otherwise separate them.
              ...workingSession("w-attn-old", "complete"),
              state: "waiting" as const,
              attention: "blocked" as const,
              attentionChangedAt: t8,
              lastActivityAt: t8,
            },
          ],
        }}
      />,
    );

    const btnWorkNew = screen.getByRole("button", { name: /Working New/ });
    const btnWorkOld = screen.getByRole("button", { name: /Working Old/ });
    const btnAttnNew = screen.getByRole("button", { name: /Attn New/ });
    const btnAttnOld = screen.getByRole("button", { name: /Attn Old/ });

    expect(rendersAfter(btnWorkNew, btnWorkOld)).toBe(true);
    expect(rendersAfter(btnWorkOld, btnAttnNew)).toBe(true);
    expect(rendersAfter(btnAttnNew, btnAttnOld)).toBe(true);
  });

  it("puts the stronger reason above the newer one", () => {
    // Recency only decides between rows with the same claim on the reader. An
    // approval parks the agent until someone answers it; a chat merely waiting
    // for input does not, however fresh it is.
    const recent = isoAgo(60 * 1000);
    const older = isoAgo(9 * 60 * 1000);

    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={{
          ...snapshot,
          workspaces: [
            workingWorkspace("w-blocked", "Fresh Blocked", { lastActivityAt: recent }),
            workingWorkspace("w-approval", "Stale Approval", { lastActivityAt: older }),
          ],
          sessions: [
            {
              ...workingSession("w-blocked", "complete"),
              state: "waiting" as const,
              attention: "blocked" as const,
              attentionChangedAt: recent,
              lastActivityAt: recent,
            },
            {
              ...workingSession("w-approval", "complete"),
              state: "waiting" as const,
              attention: "approval-needed" as const,
              attentionChangedAt: older,
              lastActivityAt: older,
            },
          ],
        }}
      />,
    );

    expect(
      rendersAfter(
        screen.getByRole("button", { name: /Stale Approval/ }),
        screen.getByRole("button", { name: /Fresh Blocked/ }),
      ),
    ).toBe(true);
  });
});

describe("Sidebar — boot collapse defaults", () => {
  const MINUTES_AGO_10 = isoAgo(10 * 60 * 1000);
  const LONG_AGO = new Date(2024, 0, 4, 9, 0, 0).toISOString();

  const bootWorkspace = (id: string, taskLabel: string, lastActivityAt: string) => ({
    id,
    projectId: "project-1",
    taskLabel,
    branch: `argmax/${id}`,
    baseRef: "main",
    path: `/tmp/${id}`,
    state: "running" as const,
    sharedWorkspace: false,
    kind: "git" as const,
    dirty: false,
    changedFiles: 0,
    lastActivityAt,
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
  });

  const bootSession = (workspaceId: string, attention: "normal" | "blocked") => ({
    id: `session-${workspaceId}`,
    workspaceId,
    provider: "codex" as const,
    modelLabel: "GPT-5.3 Codex",
    modelId: "gpt-5.5",
    permissionMode: "auto-approve" as const,
    agentMode: "auto" as const,
    providerConversationId: null,
    state: attention === "blocked" ? ("waiting" as const) : ("complete" as const),
    attention,
    attentionChangedAt: MINUTES_AGO_10,
    startedAt: "2026-05-12T15:00:00.000Z",
    completedAt: null,
    lastActivityAt: MINUTES_AGO_10,
    prompt: "Do the thing",
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextTokens: 0,
    imported: false,
    launchKind: "agent",
  });

  const bootSnapshot: DashboardSnapshot = {
    ...snapshot,
    workspaces: [
      { ...bootWorkspace("w-pinned", "Pinned task", MINUTES_AGO_10), pinned: true },
      bootWorkspace("w-blocked", "Blocked task", MINUTES_AGO_10),
      bootWorkspace("w-old", "Ancient task", LONG_AGO),
    ],
    sessions: [
      bootSession("w-pinned", "normal"),
      bootSession("w-blocked", "blocked"),
      bootSession("w-old", "normal"),
    ],
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    // A previous session left every group expanded; a launch must ignore that.
    window.localStorage.setItem(collapsedDateGroupsStorageKey, JSON.stringify([]));
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("opens with Pinned expanded and every other group collapsed", () => {
    render(<Sidebar {...baseProps} showPriority snapshot={bootSnapshot} />);

    expect(screen.getByRole("button", { name: "Hide Pinned chats" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pinned task/ })).toBeInTheDocument();

    for (const label of ["Priority", "Older"]) {
      expect(screen.getByRole("button", { name: `Show ${label} chats` })).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: /Blocked task/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ancient task/ })).toBeNull();
  });

  it("lets a group stay expanded for the rest of the session", () => {
    render(<Sidebar {...baseProps} showPriority snapshot={bootSnapshot} />);

    fireEvent.click(screen.getByRole("button", { name: "Show Older chats" }));
    expect(screen.getByRole("button", { name: /Ancient task/ })).toBeInTheDocument();

    // A re-mount inside the same launch respects the toggle; only a new launch
    // (a cleared sessionStorage marker) re-seeds the collapsed set.
    cleanup();
    render(<Sidebar {...baseProps} showPriority snapshot={bootSnapshot} />);
    expect(screen.getByRole("button", { name: /Ancient task/ })).toBeInTheDocument();

    window.sessionStorage.clear();
    cleanup();
    render(<Sidebar {...baseProps} showPriority snapshot={bootSnapshot} />);
    expect(screen.queryByRole("button", { name: /Ancient task/ })).toBeNull();
  });
});

describe("Sidebar — repo-less chats", () => {
  const TODAY = new Date(2026, 5, 5, 9, 0, 0).toISOString();

  const session = (workspaceId: string) => ({
    id: `session-${workspaceId}`,
    workspaceId,
    provider: "codex" as const,
    modelLabel: "GPT-5.3 Codex",
    modelId: "gpt-5.5",
    permissionMode: "auto-approve" as const,
    agentMode: "auto" as const,
    providerConversationId: null,
    state: "complete" as const,
    attention: "normal" as const,
    startedAt: TODAY,
    completedAt: TODAY,
    lastActivityAt: TODAY,
    prompt: "Do the thing",
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextTokens: 0,
    imported: false,
    launchKind: "agent",
  });

  const workspace = (
    id: string,
    projectId: string,
    taskLabel: string,
    kind: "git" | "scratch",
  ) => ({
    id,
    projectId,
    taskLabel,
    branch: "main",
    baseRef: "main",
    path: `/tmp/${id}`,
    state: "complete" as const,
    sharedWorkspace: kind === "scratch",
    kind,
    dirty: false,
    changedFiles: 0,
    lastActivityAt: TODAY,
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
  });

  const scratchProject = {
    id: SCRATCH_PROJECT_ID,
    name: "Chat",
    repoPath: "/tmp/side-chats",
    currentBranch: "main",
    defaultBranch: "main",
    settings: projectSettings,
    counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
    latestActivityAt: TODAY,
  };

  const sideChatSnapshot: DashboardSnapshot = {
    ...snapshot,
    projects: [...snapshot.projects, scratchProject],
    workspaces: [
      workspace("w-repo", "project-1", "Repo task", "git"),
      workspace("w-chat", SCRATCH_PROJECT_ID, "Explain quantization", "scratch"),
    ],
    sessions: [session("w-repo"), session("w-chat")],
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 5, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("groups chats under Chat below the project groups in projects view", () => {
    render(<Sidebar {...baseProps} snapshot={sideChatSnapshot} />);

    // The hidden scratch project never renders as a project row.
    expect(getProjectButtonOrder()).toEqual(["Argmax"]);

    const header = screen.getByRole("button", { name: "Hide chats" });
    expect(screen.getByRole("button", { name: /Explain quantization/ })).toBeInTheDocument();
    // Bottom of the list: after the project group rows.
    expect(rendersAfter(screen.getByRole("button", { name: /Argmax chats/ }), header)).toBe(true);
  });

  it("files chats into the date buckets in sessions view, with no section of their own", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));

    render(<Sidebar {...baseProps} snapshot={sideChatSnapshot} onNewSideChat={vi.fn()} />);

    const today = screen.getByText("Today");
    expect(rendersAfter(today, screen.getByRole("button", { name: /Repo task/ }))).toBe(true);
    expect(rendersAfter(today, screen.getByRole("button", { name: /Explain quantization/ }))).toBe(
      true,
    );
    // Calm chat and repo rows lead with the same resting dot; the subtitle says which is which.
    expect(
      within(screen.getByRole("button", { name: /Explain quantization/ })).getByTestId(
        "session-lead-dot",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("button", { name: /Repo task/ })).getByTestId("session-lead-dot"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hide chats" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New chat without a repository" })).toBeNull();
  });

  it.each([false, true])("reveals a running chat with Priority enabled: %s", (showPriority) => {
    const homeGroup = showPriority ? "priority" : "side-chats";
    window.localStorage.setItem(collapsedDateGroupsStorageKey, JSON.stringify([homeGroup]));

    render(
      <Sidebar
        {...baseProps}
        showPriority={showPriority}
        selectedWorkspaceId="w-chat"
        snapshot={{
          ...sideChatSnapshot,
          sessions: [session("w-repo"), { ...session("w-chat"), state: "running" as const }],
        }}
      />,
    );

    if (showPriority) {
      expect(screen.getByRole("button", { name: "Hide Priority chats" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Hide chats" })).toBeNull();
    } else {
      expect(screen.queryByText("Priority")).toBeNull();
      expect(screen.getByRole("button", { name: "Hide chats" })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: /Explain quantization/ })).toBeInTheDocument();
    expect(window.localStorage.getItem(collapsedDateGroupsStorageKey)).toBe(JSON.stringify([]));
  });

  it.each([
    ["projects", "running"],
    ["projects", "approval-needed"],
    ["projects", "review-ready"],
    ["projects", "manual"],
    ["sessions", "running"],
    ["sessions", "approval-needed"],
    ["sessions", "review-ready"],
    ["sessions", "manual"],
  ] as const)("promotes a %s chat for %s and returns it when resolved", (viewMode, reason) => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify(viewMode));
    const now = FIXED_NOW_ISO;
    const activeSnapshot: DashboardSnapshot = {
      ...sideChatSnapshot,
      workspaces: sideChatSnapshot.workspaces.map((workspace) =>
        workspace.id === "w-chat"
          ? { ...workspace, lastActivityAt: now, priorityAddedAt: reason === "manual" ? now : null }
          : workspace,
      ),
      sessions: [
        session("w-repo"),
        {
          ...session("w-chat"),
          state: reason === "running" ? "running" : "complete",
          attention: reason === "approval-needed" || reason === "review-ready" ? reason : "normal",
          attentionChangedAt: now,
          lastActivityAt: now,
        },
      ],
    };
    const { rerender } = render(<Sidebar {...baseProps} showPriority snapshot={activeSnapshot} />);

    expect(screen.getByRole("button", { name: "Hide Priority chats" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Explain quantization/ })).toHaveLength(1);
    expect(
      rendersAfter(
        screen.getByText("Priority"),
        screen.getByRole("button", {
          name: /Explain quantization/,
        }),
      ),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Hide chats" })).toBeNull();

    rerender(<Sidebar {...baseProps} showPriority snapshot={sideChatSnapshot} />);

    expect(screen.queryByText("Priority")).toBeNull();
    expect(screen.getAllByRole("button", { name: /Explain quantization/ })).toHaveLength(1);
    const homeGroup =
      viewMode === "projects"
        ? screen.getByRole("button", { name: "Hide chats" })
        : screen.getByText("Today");
    expect(
      rendersAfter(
        homeGroup,
        screen.getByRole("button", {
          name: /Explain quantization/,
        }),
      ),
    ).toBe(true);
  });

  it("hides the Chat group entirely without chats or a launch handler", () => {
    render(<Sidebar {...baseProps} snapshot={snapshot} />);
    expect(screen.queryByRole("button", { name: "Hide chats" })).toBeNull();
  });
});

describe("Sidebar — archived chats", () => {
  const archivedSnapshot: DashboardSnapshot = {
    ...snapshot,
    workspaces: [
      {
        ...snapshot.workspaces[0],
        id: "archived-chat",
        taskLabel: "Old discussion",
        state: "archived",
      },
    ],
    sessions: [
      {
        id: "archived-session",
        workspaceId: "archived-chat",
        provider: "codex",
        modelLabel: "Codex",
        modelId: "gpt-5.5",
        permissionMode: "auto-approve",
        providerConversationId: null,
        state: "complete",
        attention: "normal",
        startedAt: "2026-05-12T15:00:00.000Z",
        completedAt: "2026-05-12T15:54:00.000Z",
        lastActivityAt: "2026-05-12T15:54:00.000Z",
        prompt: "Old discussion",
        costUsd: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextTokens: 0,
        imported: false,
        launchKind: "agent",
      },
    ],
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => cleanup());

  it.each(["projects", "sessions"] as const)(
    "hides archived rows by default in %s view and opens them on request",
    (viewMode) => {
      window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify(viewMode));
      const onOpenWorkspaceChat = vi.fn();
      render(
        <Sidebar
          {...baseProps}
          snapshot={archivedSnapshot}
          onOpenWorkspaceChat={onOpenWorkspaceChat}
        />,
      );

      expect(screen.getByRole("button", { name: "Show Archived chats" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      expect(screen.queryByRole("button", { name: /Old discussion/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show Archived chats" }));
      fireEvent.click(screen.getByRole("button", { name: /Old discussion/ }));
      expect(onOpenWorkspaceChat).toHaveBeenCalledWith("archived-chat", {
        ctrlOrMeta: false,
        alt: false,
      });
      fireEvent.click(screen.getByRole("button", { name: "Hide Archived chats" }));
      expect(screen.queryByRole("button", { name: /Old discussion/ })).toBeNull();
    },
  );

  it.each(["projects", "sessions"] as const)(
    "keeps a merged chat whose worktree was removed in its %s section",
    (viewMode) => {
      window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify(viewMode));
      const mergedSnapshot: DashboardSnapshot = {
        ...archivedSnapshot,
        workspaces: [
          { ...archivedSnapshot.workspaces[0], checkoutRemovedAt: "2026-05-12T16:00:00.000Z" },
        ],
      };
      render(<Sidebar {...baseProps} snapshot={mergedSnapshot} />);

      expect(screen.queryByRole("button", { name: "Show Archived chats" })).toBeNull();
      // The project group or the Older bucket, collapsed for a chat this old.
      fireEvent.click(
        screen.getByRole("button", {
          name: viewMode === "projects" ? "Show Argmax chats" : "Show Older chats",
        }),
      );
      expect(screen.getByRole("button", { name: /Old discussion/ })).toBeInTheDocument();
    },
  );

  it("removes the Archived section when the setting is off", () => {
    const { rerender } = render(
      <Sidebar {...baseProps} snapshot={archivedSnapshot} showArchived={false} />,
    );
    expect(screen.queryByRole("button", { name: "Show Archived chats" })).toBeNull();

    rerender(<Sidebar {...baseProps} snapshot={archivedSnapshot} showArchived />);
    expect(screen.getByRole("button", { name: "Show Archived chats" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

describe("Sidebar — unread response mark", () => {
  const earlier = "2026-05-12T15:54:00.000Z";
  const later = "2026-05-12T16:10:00.000Z";
  const baseWorkspace = snapshot.workspaces[0];
  if (!baseWorkspace) throw new Error("snapshot fixture missing workspace");

  const unreadWorkspace = {
    ...baseWorkspace,
    id: "workspace-unread",
    taskLabel: "Background reply",
    state: "complete" as const,
    lastActivityAt: earlier,
    icon: "Brain",
    iconColor: "violet",
  };

  const unreadSnapshot = (activityAt: string): DashboardSnapshot => ({
    ...snapshot,
    workspaces: [{ ...unreadWorkspace, lastActivityAt: activityAt }],
    sessions: [
      {
        id: "session-unread",
        workspaceId: "workspace-unread",
        provider: "codex",
        modelLabel: "GPT-5.3 Codex",
        modelId: "gpt-5.5",
        permissionMode: "auto-approve",
        agentMode: "auto",
        providerConversationId: null,
        state: "complete",
        attention: "normal",
        startedAt: earlier,
        completedAt: activityAt,
        lastActivityAt: activityAt,
        prompt: "Do the thing",
        costUsd: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextTokens: 0,
        imported: false,
        launchKind: "agent",
      },
    ],
  });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    resetSessionUnreadForTests();
  });

  afterEach(() => {
    cleanup();
    resetSessionUnreadForTests();
  });

  it("dots a chat that responded while it was not open, then restores the icon when opened", () => {
    const { rerender } = render(
      <Sidebar {...baseProps} snapshot={unreadSnapshot(earlier)} selectedWorkspaceId={null} />,
    );

    const first = screen.getByRole("button", { name: "Background reply" });
    expect(first.getAttribute("title")).toBe("Background reply — complete");
    expect(within(first).queryByTestId("session-unread-marker")).toBeNull();
    expect(within(first).getByTestId("session-custom-icon")).toBeInTheDocument();

    rerender(
      <Sidebar {...baseProps} snapshot={unreadSnapshot(later)} selectedWorkspaceId={null} />,
    );
    const unread = screen.getByRole("button", { name: "Background reply" });
    expect(unread.getAttribute("title")).toBe("Background reply — complete — unread response");
    expect(within(unread).getByTestId("session-unread-marker")).toBeInTheDocument();
    expect(within(unread).queryByTestId("session-custom-icon")).toBeNull();

    rerender(
      <Sidebar
        {...baseProps}
        snapshot={unreadSnapshot(later)}
        selectedWorkspaceId="workspace-unread"
      />,
    );
    const viewed = screen.getByRole("button", { name: "Background reply" });
    expect(viewed.getAttribute("title")).toBe("Background reply — complete");
    expect(within(viewed).queryByTestId("session-unread-marker")).toBeNull();
    expect(within(viewed).getByTestId("session-custom-icon")).toBeInTheDocument();
  });
});

describe("Sidebar — Arcs section", () => {
  const arcSnapshot: DashboardSnapshot = {
    projects: [
      {
        id: "project-1",
        name: "Argmax",
        repoPath: "/tmp/argmax",
        currentBranch: "main",
        defaultBranch: "main",
        settings: projectSettings,
        counts: { active: 1, blocked: 0, failed: 0, reviewReady: 0 },
        latestActivityAt: "2026-05-12T15:54:00.000Z",
      },
    ],
    workspaces: [
      {
        id: "workspace-member",
        projectId: "project-1",
        taskLabel: "Ship the pricing page",
        branch: "argmax/pricing",
        baseRef: "main",
        path: "/tmp/wt",
        state: "running",
        sharedWorkspace: false,
        kind: "git",
        dirty: false,
        changedFiles: 0,
        lastActivityAt: "2026-05-12T15:54:00.000Z",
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
    sessions: [
      {
        id: "session-member",
        workspaceId: "workspace-member",
        provider: "claude",
        modelLabel: "Sonnet",
        modelId: "sonnet",
        permissionMode: "auto-approve",
        providerConversationId: null,
        prompt: "Ship the pricing page",
        state: "running",
        attention: "normal",
        startedAt: "2026-05-12T15:30:00.000Z",
        completedAt: null,
        lastActivityAt: "2026-05-12T15:54:00.000Z",
        costUsd: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextTokens: 0,
        imported: false,
        launchKind: "agent",
        arcId: "arc-1",
      },
    ],
    events: [],
    rawOutputs: [],
    approvals: [],
    checks: [],
    arcs: [
      {
        id: "arc-1",
        name: "Pricing rollout",
        state: "active",
        homeProjectId: "project-1",
        coordinatorSessionId: null,
        dir: "/tmp/arcs/arc-1",
        memberCount: 1,
        updatedAt: "2026-05-12T15:54:00.000Z",
        lastEventAt: null,
        archivedAt: null,
      },
    ],
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetSessionUnreadForTests();
    resetOverlaysForTests();
  });

  afterEach(() => {
    cleanup();
    resetSessionUnreadForTests();
    resetOverlaysForTests();
  });

  it("lists arcs from the snapshot and opens the Arc page on click", () => {
    render(<Sidebar {...baseProps} snapshot={arcSnapshot} onOpenArc={showArcPage} />);

    const row = screen.getByRole("button", { name: "Pricing rollout" });
    fireEvent.click(row);

    expect(overlaysSnapshot().standalonePage).toBeNull();
    expect(overlaysSnapshot().selectedArcId).toBe("arc-1");
  });

  it("keeps archived arcs behind a toggle at the foot of the list", () => {
    const archivedSnapshot = {
      ...arcSnapshot,
      arcs: (arcSnapshot.arcs ?? []).map((arc) => ({
        ...arc,
        state: "done" as const,
        archivedAt: "2026-05-13T09:00:00.000Z",
      })),
    };
    render(<Sidebar {...baseProps} snapshot={archivedSnapshot} />);
    expect(screen.queryByRole("button", { name: /^Pricing rollout/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show 1 archived" }));
    expect(screen.getByRole("button", { name: /^Pricing rollout/ })).toHaveTextContent("Archived");
  });

  it("hides arcs without hiding their member chats", () => {
    const { rerender } = render(<Sidebar {...baseProps} snapshot={arcSnapshot} showArcs={false} />);
    expect(screen.queryByText("Arcs")).toBeNull();
    expect(screen.queryByRole("button", { name: "Pricing rollout" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New arc" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));
    expect(screen.getByRole("button", { name: /^Ship the pricing page/ })).toBeInTheDocument();

    rerender(<Sidebar {...baseProps} snapshot={arcSnapshot} showArcs />);
    expect(screen.getByRole("button", { name: "Pricing rollout" })).toBeInTheDocument();
  });

  it("marks the launcher only while selected and keeps the palette in the identity menu", () => {
    const { rerender } = render(<Sidebar {...baseProps} snapshot={arcSnapshot} launcherSelected />);
    const primary = screen.getByRole("navigation", { name: "Primary" });
    expect(primary).not.toHaveTextContent(/⌘[NK,]/);
    const nav = within(primary);
    expect(nav.getByRole("button", { name: "New chat" })).toHaveAttribute("aria-current", "page");
    rerender(<Sidebar {...baseProps} snapshot={arcSnapshot} launcherSelected={false} />);
    expect(nav.getByRole("button", { name: "New chat" })).not.toHaveAttribute("aria-current");
    expect(nav.queryByRole("button", { name: /command palette/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Argmax menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Command Palette/ }));
    expect(overlaysSnapshot()).toMatchObject({ paletteOpen: true, paletteScope: "all" });
  });

  it("omits empty section headings and keeps arc creation available", () => {
    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={{ ...arcSnapshot, arcs: [], workspaces: [], sessions: [] }}
      />,
    );
    for (const label of ["Arcs", "Pinned", "Priority"]) {
      expect(screen.queryByText(label)).toBeNull();
    }
    const nav = screen.getByRole("navigation", { name: "Primary" });
    const navButtons = within(nav)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(navButtons.slice(0, 2)).toEqual(["New chat", "New arc"]);
    fireEvent.click(within(nav).getByRole("button", { name: "New arc" }));
    expect(screen.getByRole("dialog", { name: "New arc" })).toBeInTheDocument();
  });

  it("collapses the Arcs section from its chevron and keeps New arc on the header", () => {
    render(<Sidebar {...baseProps} snapshot={arcSnapshot} />);

    fireEvent.click(screen.getByRole("button", { name: "Hide arcs" }));
    expect(screen.queryByRole("button", { name: "Pricing rollout" })).toBeNull();
    expect(screen.getByRole("button", { name: "New arc" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show arcs" }));
    expect(screen.getByRole("button", { name: "Pricing rollout" })).not.toBeNull();
  });

  it("shows a member badge naming the arc on a chat that belongs to one", () => {
    render(<Sidebar {...baseProps} snapshot={arcSnapshot} />);

    // Sidebar boots every project collapsed; expand to see its chats.
    fireEvent.click(screen.getByRole("button", { name: "Show Argmax chats" }));

    expect(screen.getByTitle("Part of arc Pricing rollout")).not.toBeNull();
  });
});

describe("Sidebar — snooze shelf", () => {
  const NOW = new Date(2026, 5, 5, 12, 0, 0);
  const TODAY = new Date(2026, 5, 5, 9, 0, 0).toISOString();
  const inMinutes = (minutes: number): string =>
    new Date(NOW.getTime() + minutes * 60_000).toISOString();

  const session = (workspaceId: string, attention: "normal" | "approval-needed" = "normal") => ({
    id: `session-${workspaceId}`,
    workspaceId,
    provider: "codex" as const,
    modelLabel: "GPT-5.3 Codex",
    modelId: "gpt-5.5",
    permissionMode: "auto-approve" as const,
    agentMode: "auto" as const,
    providerConversationId: null,
    state: attention === "approval-needed" ? ("waiting" as const) : ("complete" as const),
    attention,
    startedAt: TODAY,
    completedAt: TODAY,
    lastActivityAt: TODAY,
    prompt: "Do the thing",
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextTokens: 0,
    imported: false,
    launchKind: "agent",
  });

  const workspace = (id: string, taskLabel: string, snoozedUntil: string | null = null) => ({
    id,
    projectId: "project-1",
    taskLabel,
    branch: `argmax/${id}`,
    baseRef: "main",
    path: `/tmp/${id}`,
    state: "complete" as const,
    sharedWorkspace: false,
    kind: "git" as const,
    dirty: false,
    changedFiles: 0,
    lastActivityAt: TODAY,
    pinned: false,
    priorityDismissedAt: null,
    priorityAddedAt: null,
    snoozedUntil,
    prState: null,
    prNumber: null,
    icon: null,
    iconColor: null,
    prCreatedAt: null,
    prMergedAt: null,
    prCheckState: null,
    prActivityAt: null,
  });

  const shelfSnapshot = (
    snoozedUntil: string,
    attention: "normal" | "approval-needed" = "normal",
  ): DashboardSnapshot => ({
    ...snapshot,
    workspaces: [
      workspace("w-snoozed", "Snoozed task", snoozedUntil),
      workspace("w-calm", "Calm task"),
    ],
    sessions: [session("w-snoozed", attention), session("w-calm")],
  });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("sessions"));
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    window.localStorage.clear();
  });

  it("lifts a snoozed row out of its bucket into a shelf that starts collapsed", () => {
    render(<Sidebar {...baseProps} snapshot={shelfSnapshot(inMinutes(60))} />);

    expect(screen.getByRole("button", { name: /Calm task/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Snoozed task/ })).toBeNull();
    expect(screen.getByText("Snoozed")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show Snoozed chats" }));
    expect(screen.getByRole("button", { name: /Snoozed task/ })).toBeInTheDocument();
  });

  it("returns the row to its bucket at expiry without a snapshot or a poll", () => {
    render(<Sidebar {...baseProps} snapshot={shelfSnapshot(inMinutes(30))} />);
    expect(screen.queryByRole("button", { name: /Snoozed task/ })).toBeNull();

    act(() => {
      vi.advanceTimersByTime(31 * 60_000);
    });

    expect(screen.getByRole("button", { name: /Snoozed task/ })).toBeInTheDocument();
    expect(screen.queryByText("Snoozed")).toBeNull();
  });

  it("keeps a row an agent is waiting on in its bucket while it is snoozed", () => {
    render(<Sidebar {...baseProps} snapshot={shelfSnapshot(inMinutes(60), "approval-needed")} />);

    expect(screen.getByRole("button", { name: /Snoozed task/ })).toBeInTheDocument();
    expect(screen.queryByText("Snoozed")).toBeNull();
  });

  it("offers Unsnooze on a shelved row and Snooze choices on an ordinary one", () => {
    const onSnoozeWorkspace = vi.fn();
    const onUnsnoozeWorkspace = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        onSnoozeWorkspace={onSnoozeWorkspace}
        onUnsnoozeWorkspace={onUnsnoozeWorkspace}
        snapshot={shelfSnapshot(inMinutes(60))}
      />,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: /Calm task/ }));
    expect(screen.queryByRole("menuitem", { name: "Snooze for 1 hour" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Snooze for a week" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Snooze Until Tomorrow" }));
    expect(onSnoozeWorkspace).toHaveBeenCalledTimes(1);
    const [workspaceId, until] = onSnoozeWorkspace.mock.calls[0] as [string, string];
    expect(workspaceId).toBe("w-calm");
    const tomorrow = new Date(NOW);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    expect(Date.parse(until)).toBe(tomorrow.getTime());

    fireEvent.click(screen.getByRole("button", { name: "Show Snoozed chats" }));
    fireEvent.contextMenu(screen.getByRole("button", { name: /Snoozed task/ }));
    expect(screen.queryByRole("menuitem", { name: "Snooze Until Tomorrow" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Unsnooze" }));
    expect(onUnsnoozeWorkspace).toHaveBeenCalledWith("w-snoozed");
  });
  it("keeps a snoozed chat that was archived in the Archived section, not in a void", () => {
    const archivedSnapshot: DashboardSnapshot = {
      ...snapshot,
      workspaces: [
        { ...workspace("w-archived", "Archived task", inMinutes(60)), state: "archived" as const },
        workspace("w-calm", "Calm task"),
      ],
      sessions: [session("w-archived"), session("w-calm")],
    };
    render(<Sidebar {...baseProps} showArchived snapshot={archivedSnapshot} />);

    // No shelf: the only snooze belongs to an archived row.
    expect(screen.queryByText("Snoozed")).toBeNull();
    expect(screen.getByText("Archived")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show Archived chats" }));
    expect(screen.getByRole("button", { name: /Archived task/ })).toBeInTheDocument();
  });

  it("marks a shelved chat viewed when it is opened", () => {
    const markWorkspacesViewed = vi.fn().mockResolvedValue([]);
    Object.defineProperty(window, "argmax", {
      configurable: true,
      value: { markWorkspacesViewed },
    });
    try {
      const unread: DashboardSnapshot = {
        ...shelfSnapshot(inMinutes(60)),
        workspaces: [
          {
            ...workspace("w-snoozed", "Snoozed task", inMinutes(60)),
            lastViewedAt: new Date(2026, 5, 5, 8, 0, 0).toISOString(),
          },
          workspace("w-calm", "Calm task"),
        ],
      };
      render(<Sidebar {...baseProps} selectedWorkspaceId="w-snoozed" snapshot={unread} />);

      expect(markWorkspacesViewed).toHaveBeenCalledWith({
        workspaces: [{ workspaceId: "w-snoozed", observedActivityAt: TODAY }],
      });
      // Selecting a shelved chat opens the shelf.
      expect(screen.getByRole("button", { name: /Snoozed task/ })).toBeInTheDocument();
    } finally {
      delete (window as unknown as { argmax?: unknown }).argmax;
    }
  });

  describe("a selected chat on the shelf", () => {
    const withCalmLabel = (
      label: string,
      snoozedUntil: string | null = inMinutes(60),
    ): DashboardSnapshot => ({
      ...shelfSnapshot(snoozedUntil ?? inMinutes(60)),
      workspaces: [
        workspace("w-snoozed", "Snoozed task", snoozedUntil),
        workspace("w-calm", label),
      ],
    });

    it("stays collapsed after the user closes it, through a dashboard refresh that changes nothing on the shelf", () => {
      const props = { ...baseProps, selectedWorkspaceId: "w-snoozed" };
      const { rerender } = render(<Sidebar {...props} snapshot={withCalmLabel("Calm task")} />);
      // Selecting a shelved chat opens the shelf; the user then closes it.
      expect(screen.getByRole("button", { name: /Snoozed task/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Hide Snoozed chats" }));
      expect(screen.queryByRole("button", { name: /Snoozed task/ })).toBeNull();

      // An unrelated row changes, so the snapshot has new rows and the shelf is
      // derived again with the same members.
      rerender(<Sidebar {...props} snapshot={withCalmLabel("Calm task, renamed")} />);

      expect(screen.getByRole("button", { name: /Calm task, renamed/ })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Snoozed task/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Show Snoozed chats" })).toBeInTheDocument();
    });

    it("opens again when the chat is unsnoozed and snoozed once more", () => {
      const props = { ...baseProps, selectedWorkspaceId: "w-snoozed" };
      const { rerender } = render(<Sidebar {...props} snapshot={withCalmLabel("Calm task")} />);
      fireEvent.click(screen.getByRole("button", { name: "Hide Snoozed chats" }));
      expect(screen.queryByRole("button", { name: /Snoozed task/ })).toBeNull();

      rerender(<Sidebar {...props} snapshot={withCalmLabel("Calm task", null)} />);
      expect(screen.queryByText("Snoozed")).toBeNull();
      rerender(<Sidebar {...props} snapshot={withCalmLabel("Calm task", inMinutes(90))} />);

      expect(screen.getByRole("button", { name: /Snoozed task/ })).toBeInTheDocument();
    });

    it("opens when selection moves to another shelved chat", () => {
      const twoShelved: DashboardSnapshot = {
        ...snapshot,
        workspaces: [
          workspace("w-snoozed", "Snoozed task", inMinutes(60)),
          workspace("w-second", "Second snoozed task", inMinutes(60)),
          workspace("w-calm", "Calm task"),
        ],
        sessions: [session("w-snoozed"), session("w-second"), session("w-calm")],
      };
      const { rerender } = render(
        <Sidebar {...baseProps} selectedWorkspaceId="w-snoozed" snapshot={twoShelved} />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Hide Snoozed chats" }));
      expect(screen.queryByRole("button", { name: /Second snoozed task/ })).toBeNull();

      rerender(<Sidebar {...baseProps} selectedWorkspaceId="w-second" snapshot={twoShelved} />);

      expect(screen.getByRole("button", { name: /Second snoozed task/ })).toBeInTheDocument();
    });
  });

  it("does not unfold a collapsed group for a row that was snoozed at launch and then returns", () => {
    const { rerender } = render(<Sidebar {...baseProps} snapshot={shelfSnapshot(inMinutes(30))} />);
    const group = (): HTMLElement | null => screen.queryByRole("button", { name: /Calm task/ });
    expect(group()).toBeInTheDocument();
    // Collapse the bucket that holds the calm row.
    fireEvent.click(screen.getByRole("button", { name: /^Hide .* chats$/ }));
    expect(group()).toBeNull();

    act(() => {
      vi.advanceTimersByTime(31 * 60_000);
    });
    rerender(<Sidebar {...baseProps} snapshot={shelfSnapshot(inMinutes(-1))} />);

    // The returning row is the same chat the user already knew, not an arrival.
    expect(screen.queryByRole("button", { name: /Snoozed task/ })).toBeNull();
    expect(group()).toBeNull();
  });
});

describe("Sidebar — launched chat nesting", () => {
  const workspace = (
    id: string,
    taskLabel: string,
    overrides: Partial<DashboardSnapshot["workspaces"][number]> = {},
  ) => ({
    ...snapshot.workspaces[0],
    id,
    taskLabel,
    state: "complete" as const,
    ...overrides,
  });
  const session = (id: string, workspaceId: string, parentId?: string): SessionSummary => ({
    ...defaultDashboardSnapshot.sessions[0],
    id,
    workspaceId,
    state: "complete",
    attention: "normal",
    launchedBySessionId: parentId ?? null,
  });
  const launchedSnapshot = (): DashboardSnapshot => ({
    ...snapshot,
    workspaces: [workspace("parent", "Parent chat"), workspace("child", "Launched chat")],
    sessions: [
      session("parent-session", "parent"),
      session("child-session", "child", "parent-session"),
    ],
  });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
    window.sessionStorage.setItem("argmax.sidebar.bootCollapseSeeded", "1");
    window.localStorage.setItem(collapsedProjectsStorageKey, JSON.stringify([]));
    resetSidebarChatNestingForTests();
  });
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("nests launched chats by default and lets the parent collapse and reopen them", () => {
    const onOpenWorkspaceChat = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        snapshot={launchedSnapshot()}
        onOpenWorkspaceChat={onOpenWorkspaceChat}
      />,
    );
    const children = screen.getByRole("group", { name: "Chats launched from Parent chat" });
    fireEvent.click(within(children).getByRole("button", { name: "Launched chat" }));
    expect(onOpenWorkspaceChat).toHaveBeenCalledWith("child", expect.any(Object));
    fireEvent.contextMenu(screen.getByTitle("Parent chat — complete"));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Collapse chats launched from Parent chat" }),
    );
    expect(screen.queryByRole("button", { name: "Launched chat" })).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByTitle("Parent chat — complete"));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Expand chats launched from Parent chat" }),
    );
    expect(screen.getByRole("button", { name: "Launched chat" })).toBeInTheDocument();
  });

  it("keeps a collapsed parent collapsed when a new launched chat appears, and opens it when that chat is selected", () => {
    const { rerender } = render(<Sidebar {...baseProps} snapshot={launchedSnapshot()} />);
    fireEvent.contextMenu(screen.getByTitle("Parent chat — complete"));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Collapse chats launched from Parent chat" }),
    );
    const withSecondChild = launchedSnapshot();
    withSecondChild.workspaces.push(workspace("second-child", "Second launched chat"));
    withSecondChild.sessions.push(
      session("second-child-session", "second-child", "parent-session"),
    );

    rerender(<Sidebar {...baseProps} snapshot={withSecondChild} />);
    expect(
      screen.queryByRole("group", { name: "Chats launched from Parent chat" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Second launched chat" })).not.toBeInTheDocument();

    rerender(
      <Sidebar {...baseProps} selectedWorkspaceId="second-child" snapshot={withSecondChild} />,
    );
    expect(screen.getByRole("button", { name: "Second launched chat" })).toBeInTheDocument();
  });

  it("remembers a collapsed parent after the sidebar remounts", () => {
    const { unmount } = render(<Sidebar {...baseProps} snapshot={launchedSnapshot()} />);
    fireEvent.contextMenu(screen.getByTitle("Parent chat — complete"));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Collapse chats launched from Parent chat" }),
    );
    unmount();
    render(<Sidebar {...baseProps} snapshot={launchedSnapshot()} />);
    expect(
      screen.queryByRole("group", { name: "Chats launched from Parent chat" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Launched chat" })).not.toBeInTheDocument();
  });

  it("applies the Separate preference immediately and restores nesting when it is enabled", () => {
    render(<Sidebar {...baseProps} snapshot={launchedSnapshot()} />);
    act(() => setSidebarChatsNested(false));
    expect(
      screen.queryByRole("group", { name: "Chats launched from Parent chat" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Launched chat/ })).toBeInTheDocument();
    act(() => setSidebarChatsNested(true));
    expect(
      screen.getByRole("group", { name: "Chats launched from Parent chat" }),
    ).toBeInTheDocument();
  });

  it("keeps a detached chat at the top level after a dashboard update", () => {
    const { rerender } = render(<Sidebar {...baseProps} snapshot={launchedSnapshot()} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Launched chat" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Detach to Top Level" }));
    expect(
      screen.queryByRole("group", { name: "Chats launched from Parent chat" }),
    ).not.toBeInTheDocument();
    rerender(<Sidebar {...baseProps} snapshot={launchedSnapshot()} />);
    expect(screen.getByRole("button", { name: /Launched chat/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Chats launched from Parent chat" }),
    ).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole("button", { name: /Launched chat/ }));
    expect(screen.queryByRole("menuitem", { name: "Detach to Top Level" })).not.toBeInTheDocument();
  });

  it("names the project on a child launched into another project", () => {
    const crossProject = launchedSnapshot();
    crossProject.projects = [...crossProject.projects, multiProjectSnapshot.projects[0]];
    crossProject.workspaces = crossProject.workspaces.map((row) =>
      row.id === "child" ? { ...row, projectId: "project-zebra" } : row,
    );
    render(<Sidebar {...baseProps} snapshot={crossProject} />);
    const children = screen.getByRole("group", { name: "Chats launched from Parent chat" });
    expect(within(children).getByRole("button", { name: /Launched chat/ })).toHaveTextContent(
      "Zebra",
    );
    expect(screen.getAllByRole("button", { name: /Launched chat/ })).toHaveLength(1);
  });

  it("keeps a priority child nested and makes Done act on that child", () => {
    const needsAttention = launchedSnapshot();
    needsAttention.sessions = needsAttention.sessions.map((row) =>
      row.workspaceId === "child"
        ? {
            ...row,
            state: "waiting",
            attention: "blocked",
            attentionChangedAt: FIXED_NOW_ISO,
            lastActivityAt: FIXED_NOW_ISO,
          }
        : row,
    );
    const onRemoveFromPriority = vi.fn();
    const onClearPriority = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        showPriority
        snapshot={needsAttention}
        onRemoveFromPriority={onRemoveFromPriority}
        onClearPriority={onClearPriority}
      />,
    );
    expect(screen.getByText("Priority")).toBeInTheDocument();
    const children = screen.getByRole("group", { name: "Chats launched from Parent chat" });
    fireEvent.contextMenu(within(children).getByRole("button", { name: "Launched chat" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark Done" }));
    expect(onRemoveFromPriority).toHaveBeenCalledExactlyOnceWith("child");
    fireEvent.contextMenu(screen.getByTitle("Parent chat — complete"));
    expect(screen.queryByRole("menuitem", { name: "Mark Done" })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Clear Priority" }));
    expect(onClearPriority).toHaveBeenCalledWith(["child"]);
  });

  it("uses saved root order when children bring their parents into Priority", () => {
    const ordered = launchedSnapshot();
    const now = FIXED_NOW_ISO;
    ordered.workspaces.push(
      workspace("second-parent", "Second parent"),
      workspace("second-child", "Second child"),
    );
    ordered.sessions.push(
      session("second-parent-session", "second-parent"),
      session("second-child-session", "second-child", "second-parent-session"),
    );
    ordered.sessions = ordered.sessions.map((row) =>
      row.workspaceId === "child" || row.workspaceId === "second-child"
        ? {
            ...row,
            state: "waiting",
            attention: "blocked",
            attentionChangedAt: now,
            lastActivityAt: row.workspaceId === "child" ? now : isoAgo(60_000),
          }
        : row,
    );
    window.localStorage.setItem(
      "argmax.sidebar.workspaceOrder",
      JSON.stringify({ priority: ["second-parent", "parent"] }),
    );
    render(<Sidebar {...baseProps} showPriority snapshot={ordered} />);
    const first = screen.getByRole("button", { name: "Second parent Argmax" });
    const second = screen.getByRole("button", { name: "Parent chat Argmax" });
    expect(rendersAfter(first, second)).toBe(true);
    expect(
      within(screen.getByRole("group", { name: "Chats launched from Parent chat" })).getByRole(
        "button",
        {
          name: "Launched chat",
        },
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Chats launched from Second parent" })).getByRole(
        "button",
        {
          name: "Second child",
        },
      ),
    ).toBeInTheDocument();
  });

  it("reveals an older parent beyond the five-row limit when its child is selected", () => {
    const manyChats = launchedSnapshot();
    const newerRoots = Array.from({ length: 6 }, (_, index) =>
      workspace(`new-${index}`, `New chat ${index}`, {
        lastActivityAt: `2026-10-18T10:0${index}:00.000Z`,
      }),
    );
    manyChats.workspaces = [...newerRoots, ...manyChats.workspaces];
    manyChats.sessions = [
      ...newerRoots.map((row) => session(`session-${row.id}`, row.id)),
      ...manyChats.sessions,
    ];
    const { rerender } = render(<Sidebar {...baseProps} snapshot={manyChats} />);
    expect(screen.queryByRole("button", { name: "Parent chat" })).not.toBeInTheDocument();
    rerender(<Sidebar {...baseProps} snapshot={manyChats} selectedWorkspaceId="child" />);
    expect(screen.getByRole("button", { name: "Parent chat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Launched chat" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });
});

describe("Sidebar — status grouping", () => {
  const at = "2026-10-18T12:00:00.000Z";
  function statusSnapshot(
    rows: Array<{
      id: string;
      state?: SessionSummary["state"];
      attention?: SessionSummary["attention"];
      pinned?: boolean;
      manual?: boolean;
      parent?: string;
      pr?: "success" | "failure";
      archived?: boolean;
      unread?: boolean;
    }>,
  ): DashboardSnapshot {
    return {
      ...defaultDashboardSnapshot,
      workspaces: rows.map((row) => ({
        ...defaultDashboardSnapshot.workspaces[0],
        id: row.id,
        taskLabel: row.id,
        state: row.archived ? "archived" : (row.state ?? "complete"),
        pinned: row.pinned ?? false,
        priorityAddedAt: row.manual ? at : null,
        prState: row.pr ? "OPEN" : null,
        prCheckState: row.pr ?? null,
        prActivityAt: row.pr ? at : null,
        lastActivityAt: at,
        lastViewedAt: row.unread ? "2026-10-18T11:00:00.000Z" : at,
      })),
      sessions: rows.map((row) => ({
        ...defaultDashboardSnapshot.sessions[0],
        id: `session-${row.id}`,
        workspaceId: row.id,
        state: row.state ?? "complete",
        attention: row.attention ?? "normal",
        attentionChangedAt: row.attention ? at : null,
        launchedBySessionId: row.parent ? `session-${row.parent}` : undefined,
        lastActivityAt: at,
      })),
    };
  }

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(bootGroupCollapseSeedKey, "1");
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("status"));
    resetSessionUnreadForTests();
  });
  afterEach(cleanup);

  it("switches to Status from Group by and restores the saved choice", () => {
    window.localStorage.removeItem(sidebarViewModeStorageKey);
    const data = statusSnapshot([{ id: "Finished" }]);
    const { unmount } = render(<Sidebar {...baseProps} snapshot={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Sidebar view options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Status" }));
    expect(window.localStorage.getItem(sidebarViewModeStorageKey)).toBe(JSON.stringify("status"));
    expect(screen.getByRole("group", { name: "Completed chats" })).toBeInTheDocument();
    expect(screen.queryByText("Working")).not.toBeInTheDocument();
    unmount();
    render(<Sidebar {...baseProps} snapshot={data} />);
    expect(screen.getByRole("group", { name: "Completed chats" })).toBeInTheDocument();
  });

  it.each(["running", "failed"] as const)(
    "can manually prioritize a %s chat from its status group",
    (state) => {
      const onAddToPriority = vi.fn();
      render(
        <Sidebar
          {...baseProps}
          showPriority
          onAddToPriority={onAddToPriority}
          snapshot={statusSnapshot([
            { id: "Status task", state, attention: state === "failed" ? "failed" : "normal" },
          ])}
        />,
      );
      fireEvent.contextMenu(screen.getByRole("button", { name: /Status task/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Add to Priority" }));
      expect(onAddToPriority).toHaveBeenCalledWith("Status task");
    },
  );

  it("keeps manual Priority separate and groups automatic status without duplicates", () => {
    const data = statusSnapshot([
      { id: "Pinned task", pinned: true, state: "running" },
      { id: "Manual task", manual: true },
      { id: "Active task", state: "running" },
      { id: "Failed task", state: "failed", attention: "failed" },
      { id: "Finished task" },
      { id: "Future task", state: "created" },
      { id: "Old task", archived: true },
    ]);
    render(<Sidebar {...baseProps} showPriority snapshot={data} />);
    const working = screen.getByRole("group", { name: "Working chats" });
    expect(within(working).getByRole("button", { name: /Active task/ })).toBeInTheDocument();
    expect(within(working).queryByRole("button", { name: /Pinned task/ })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Needs attention chats" })).getByRole("button", {
        name: /Failed task/,
      }),
    ).toBeInTheDocument();
    const completed = screen.getByRole("group", { name: "Completed chats" });
    expect(within(completed).getByRole("button", { name: /Finished task/ })).toBeInTheDocument();
    expect(
      within(completed).queryByRole("button", { name: /Manual task/ }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Not started chats" })).getByRole("button", {
        name: /Future task/,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Priority")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Manual task/ })).toHaveLength(1);
    expect(rendersAfter(screen.getByText("Pinned"), screen.getByText("Priority"))).toBe(true);
    expect(rendersAfter(screen.getByText("Priority"), screen.getByText("Working"))).toBe(true);
    expect(screen.getByRole("button", { name: "Show Archived chats" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Old task/ })).not.toBeInTheDocument();
  });

  it("classifies attention even with Priority hidden and ignores an open PR alone", () => {
    const data = statusSnapshot([
      { id: "Approval task", state: "waiting", attention: "approval-needed" },
      { id: "Question task", state: "waiting", attention: "question-asked" },
      { id: "Blocked task", state: "blocked", attention: "blocked" },
      { id: "Legacy failure", state: "failed" },
      { id: "Red checks", pr: "failure" },
      { id: "Unread reply", attention: "review-ready", unread: true },
      { id: "Read reply", attention: "review-ready" },
      { id: "Open pull request", pr: "success" },
    ]);
    render(<Sidebar {...baseProps} snapshot={data} />);
    const attention = screen.getByRole("group", { name: "Needs attention chats" });
    fireEvent.click(
      within(attention).getByRole("button", { name: "Show 1 more Needs attention chats" }),
    );
    for (const name of [
      "Approval task",
      "Question task",
      "Blocked task",
      "Legacy failure",
      "Red checks",
      "Unread reply",
    ]) {
      expect(within(attention).getByRole("button", { name: new RegExp(name) })).toBeInTheDocument();
    }
    const completed = screen.getByRole("group", { name: "Completed chats" });
    expect(within(completed).getByRole("button", { name: /Read reply/ })).toBeInTheDocument();
    expect(
      within(completed).getByRole("button", { name: /Open pull request/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Priority")).not.toBeInTheDocument();
  });

  it("keeps a read reply in Needs attention until the selected chat is left", () => {
    const data = statusSnapshot([
      { id: "New reply", attention: "review-ready", unread: true },
      { id: "Other chat" },
    ]);
    const { rerender } = render(<Sidebar {...baseProps} snapshot={data} />);
    rerender(<Sidebar {...baseProps} selectedWorkspaceId="New reply" snapshot={data} />);
    expect(
      within(screen.getByRole("group", { name: "Needs attention chats" })).getByRole("button", {
        name: /New reply/,
      }),
    ).toBeInTheDocument();
    const readData = {
      ...data,
      workspaces: data.workspaces.map((workspace) => ({ ...workspace, lastViewedAt: at })),
    };
    rerender(<Sidebar {...baseProps} selectedWorkspaceId="Other chat" snapshot={readData} />);
    expect(screen.queryByRole("group", { name: "Needs attention chats" })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Completed chats" })).getByRole("button", {
        name: /New reply/,
      }),
    ).toBeInTheDocument();
  });

  it("reveals the selected chat when switching to Status and respects a later manual collapse", () => {
    window.localStorage.setItem(sidebarViewModeStorageKey, JSON.stringify("projects"));
    window.localStorage.setItem(
      collapsedDateGroupsStorageKey,
      JSON.stringify(["status-completed"]),
    );
    const data = statusSnapshot([{ id: "Selected task" }]);
    const { rerender } = render(
      <Sidebar {...baseProps} selectedWorkspaceId="Selected task" snapshot={data} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sidebar view options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Status" }));
    const completed = screen.getByRole("group", { name: "Completed chats" });
    expect(within(completed).getByRole("button", { name: /Selected task/ })).toBeInTheDocument();
    fireEvent.click(within(completed).getByRole("button", { name: "Hide Completed chats" }));
    rerender(<Sidebar {...baseProps} selectedWorkspaceId="Selected task" snapshot={{ ...data }} />);
    expect(
      within(completed).queryByRole("button", { name: /Selected task/ }),
    ).not.toBeInTheDocument();
  });

  it("reveals the selected chat's new status when its turn needs attention", () => {
    window.localStorage.setItem(
      collapsedDateGroupsStorageKey,
      JSON.stringify(["status-attention"]),
    );
    const { rerender } = render(
      <Sidebar
        {...baseProps}
        selectedWorkspaceId="Selected task"
        snapshot={statusSnapshot([{ id: "Selected task", state: "running" }])}
      />,
    );
    expect(
      within(screen.getByRole("group", { name: "Working chats" })).getByRole("button", {
        name: /Selected task/,
      }),
    ).toBeInTheDocument();
    rerender(
      <Sidebar
        {...baseProps}
        selectedWorkspaceId="Selected task"
        snapshot={statusSnapshot([
          { id: "Selected task", state: "waiting", attention: "approval-needed" },
        ])}
      />,
    );
    expect(
      within(screen.getByRole("group", { name: "Needs attention chats" })).getByRole("button", {
        name: /Selected task/,
      }),
    ).toBeInTheDocument();
  });

  it("places a nested tree in Working for an active child and reveals its selected section", () => {
    const data = statusSnapshot([
      { id: "Parent task" },
      { id: "Child task", state: "running", parent: "Parent task" },
    ]);
    window.localStorage.setItem(collapsedDateGroupsStorageKey, JSON.stringify(["status-working"]));
    render(<Sidebar {...baseProps} selectedWorkspaceId="Child task" snapshot={data} />);
    const working = screen.getByRole("group", { name: "Working chats" });
    expect(within(working).getByRole("button", { name: /Parent task/ })).toBeInTheDocument();
    const children = within(working).getByRole("group", {
      name: "Chats launched from Parent task",
    });
    expect(within(children).getByRole("button", { name: /Child task/ })).toBeInTheDocument();
    expect(screen.queryByText("Completed")).not.toBeInTheDocument();
  });
});
