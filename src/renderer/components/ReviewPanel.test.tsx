import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Stub the highlighter so this test never touches shiki.
vi.mock("../lib/highlighter.js", () => ({
  requestHighlight: vi.fn(() => () => {}),
  useHighlightThemeAppearance: vi.fn(() => "light"),
  langFromPath: vi.fn(() => null),
}));

import type { ArgmaxApi } from "../../shared/types.js";
import type { ReviewState } from "../hooks/useReviewState.js";
import { reviewStub as baseReviewStub } from "../../test/reviewFixture.js";
import { resetBrowserTabsForTests } from "../lib/browserPanel.js";
import { requestCloseActiveReviewFileTab } from "../lib/reviewFilePanel.js";
import { addTerminalTab, resetTerminalTabsForTests } from "../lib/terminalTabs.js";
import { ClaudeArtifactsContext } from "../lib/uiPreferences.js";
import { ReviewPanel } from "./ReviewPanel.js";
import { readBundledCss } from "../styles/readBundledCss.js";
import { useProjectFolderChanges } from "../hooks/useProjectFolderChanges.js";

function reviewStub(): ReviewState {
  return baseReviewStub({
    files: [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 1, staged: false }],
    selectedFilePath: "src/a.ts",
    diff: {
      workspaceId: "workspace-1",
      filePath: "src/a.ts",
      content: "@@ -1,1 +1,1 @@\n-old\n+new\n",
      revision: "test-revision",
    },
    diffState: "ready",
    isPanelOpen: true,
    terminalWorkspaceId: "workspace-1",
    openBrowser: vi.fn(),
    openTerminal: vi.fn(),
    setMode: vi.fn(),
    openFile: vi.fn(),
    expandDiffContext: vi.fn(),
    openChangesPanel: vi.fn(),
    openPanelInFilesMode: vi.fn(),
    openInFilesView: vi.fn(),
    setPaneMode: vi.fn(),
    focusPane: vi.fn(),
    splitMode: vi.fn(),
    closePane: vi.fn(),
    setSplitRatio: vi.fn(),
    closePanel: vi.fn(),
    togglePanel: vi.fn(),
    toggleChangesPanel: vi.fn(),
  });
}

function setReviewMode(review: ReviewState, mode: ReviewState["mode"]): void {
  review.mode = mode;
  review.layout = { ...review.layout, modes: [mode], activeIndex: 0 };
}

describe("ReviewPanel changes layout", () => {
  it("shows supplementary diffs without offering the chat checkout's write actions", async () => {
    const original = window.argmax;
    const review = reviewStub();
    review.projectChanges = {
      projectId: "project",
      workingFolderId: "working",
      workingRootPath: "/chat",
      refreshKey: null,
    };
    const loadDiff = vi.fn().mockResolvedValue({
      workspaceId: "other",
      filePath: "src/a.ts",
      content: "@@ -1 +1 @@\n-old\n+other repository\n",
      revision: "other-revision",
    });
    window.argmax = {
      projects: {
        getFolders: vi.fn().mockResolvedValue([
          {
            id: "working",
            projectId: "project",
            name: "working",
            rootPath: "/repo",
            isPrimary: true,
            enabled: true,
            summary: null,
          },
          {
            id: "other",
            projectId: "project",
            name: "other",
            rootPath: "/other",
            isPrimary: false,
            enabled: true,
            summary: null,
          },
        ]),
      },
      review: { listChangedFiles: vi.fn().mockResolvedValue(review.files), loadDiff },
    } as unknown as ArgmaxApi;
    review.files = [
      ...review.files,
      { path: "src/b.ts", status: "added", additions: 3, deletions: 0, staged: false },
    ];
    function PanelWithFolderChanges() {
      const projectFolderChanges = useProjectFolderChanges(review.projectChanges, true);
      return <ReviewPanel review={{ ...review, projectFolderChanges }} />;
    }
    try {
      render(<PanelWithFolderChanges />);
      fireEvent.click(
        await within(
          await screen.findByRole("region", { name: "Other project folders" }),
        ).findByTitle("src/a.ts"),
      );
      await screen.findByText("other repository");
      expect(screen.queryByLabelText("Next changed file")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Total changes")).not.toBeInTheDocument();
      expect(loadDiff).toHaveBeenCalledWith(
        { kind: "projectFolder", id: "other" },
        "src/a.ts",
        "workingTree",
        undefined,
      );
      expect(screen.queryByRole("button", { name: "Stage src/a.ts" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Revert/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/These can include other chats/)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Back to chat changes" }),
      ).not.toBeInTheDocument();
      fireEvent.click(screen.getAllByTitle("src/a.ts")[0]);
      expect(screen.queryByRole("button", { name: "Stage src/a.ts" })).not.toBeInTheDocument();
    } finally {
      cleanup();
      window.argmax = original;
    }
  });

  it("shows changed-file loading failures instead of an empty panel", () => {
    const review = reviewStub();
    review.files = [];
    review.filesState = "error";
    review.filesError = "Git is temporarily unavailable.";
    render(<ReviewPanel review={review} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Git is temporarily unavailable.");
  });

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders changed files as a tree beside the selected file diff", () => {
    const review = reviewStub();
    review.files = [
      { path: "src/a.ts", status: "modified", additions: 1, deletions: 1, staged: false },
      { path: "src/deep/b.ts", status: "added", additions: 12, deletions: 0, staged: false },
    ];
    render(<ReviewPanel review={review} />);
    const body = screen.getByTestId("review-body");
    const leftCol = screen.getByTestId("review-list-col");
    const resizeHandle = screen.getByRole("separator", { name: "Resize changed files width" });
    const changedFilesTree = screen.getByRole("tree", { name: "Changed files" });
    const diff = screen.getByTestId("review-diff");

    expect(body).toBeInTheDocument();
    expect(diff).toBeInTheDocument();
    expect(leftCol).toBeInTheDocument();
    expect(resizeHandle).toBeInTheDocument();
    expect(body).toHaveClass("review-body-changes");
    expect(within(changedFilesTree).getByRole("treeitem", { name: "a.ts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(changedFilesTree).getByRole("treeitem", { name: "b.ts" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Collapse src/a.ts diff" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("src/")).toBeVisible();
    expect(screen.getByText("a.ts", { selector: ".review-diff-heading strong" })).toBeVisible();
    expect(body?.contains(diff)).toBe(true);
  });

  it("routes changed file row expansion through openFile", () => {
    const review = reviewStub();
    const openFile = vi.fn();
    review.openFile = openFile;
    review.files = [
      { path: "src/a.ts", status: "modified", additions: 1, deletions: 1, staged: false },
      { path: "src/deep/b.ts", status: "added", additions: 12, deletions: 0, staged: false },
    ];

    render(<ReviewPanel review={review} />);

    const changedFilesTree = screen.getByRole("tree", { name: "Changed files" });
    fireEvent.click(within(changedFilesTree).getByRole("treeitem", { name: "b.ts" }));

    expect(openFile).toHaveBeenCalledWith("src/deep/b.ts");
  });

  it("stamps a diff note with the comparison its line number came from", () => {
    const review = reviewStub();
    const onAddDiffNote = vi.fn();

    render(<ReviewPanel review={review} onAddDiffNote={onAddDiffNote} />);

    // Both diff lines are numbered 1: the deletion carries the pre-change one.
    fireEvent.click(screen.getAllByRole("button", { name: "Comment on line 1 of src/a.ts" })[0]);
    fireEvent.change(screen.getByLabelText("Comment text"), {
      target: { value: "why drop this?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    expect(onAddDiffNote).toHaveBeenCalledWith({
      filePath: "src/a.ts",
      line: 1,
      side: "deletion",
      lineText: "old",
      comment: "why drop this?",
      base: "the whole branch vs main",
    });
  });

  it("offers no diff-note affordance on a panel with no session behind it", () => {
    render(<ReviewPanel review={reviewStub()} />);

    expect(screen.queryByRole("button", { name: /Comment on line/ })).toBeNull();
  });

  it("does not offer change-scope settings", () => {
    render(<ReviewPanel review={reviewStub()} />);
    expect(screen.queryByRole("button", { name: /Changes shown/ })).not.toBeInTheDocument();
    expect(screen.queryByText("All on branch")).not.toBeInTheDocument();
  });

  it("collapses the expanded changed file row without changing Files mode state", () => {
    const review = reviewStub();
    render(<ReviewPanel review={review} />);

    const row = screen.getByRole("button", { name: "Collapse src/a.ts diff" });
    expect(row).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(row);

    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("review-diff-scroll")).not.toBeInTheDocument();
    expect(review.openFile).not.toHaveBeenCalled();
  });

  it("anchors Files mode with a status bar naming the open file, and drops it in Changes mode", () => {
    const review = reviewStub();
    setReviewMode(review, "files");
    review.workspaceFiles.entries = [{ path: "src/index.ts" }, { path: "README.md" }];
    review.workspaceFiles.selectedPath = "src/index.ts";
    review.workspaceFiles.buffer = "one\ntwo\nthree";
    const { rerender } = render(<ReviewPanel review={review} />);

    const status = screen.getByLabelText("File status");
    expect(status).toHaveTextContent("src/index.ts");
    expect(status).toHaveTextContent("TypeScript");
    expect(status).toHaveTextContent("3 lines");

    const changes = reviewStub();
    setReviewMode(changes, "changes");
    rerender(<ReviewPanel review={changes} />);
    expect(screen.queryByLabelText("File status")).not.toBeInTheDocument();
  });

  it("keeps refresh available with a folded list and omits folder tools for flat changes", () => {
    const review = reviewStub();
    review.refreshChanges = vi.fn();
    review.files = [
      { path: "entry.ts", status: "added", additions: 2, deletions: 0, staged: true },
    ];
    review.selectedFilePath = "entry.ts";
    render(<ReviewPanel review={review} />);

    expect(screen.queryByRole("button", { name: "Collapse all folders" })).toBeNull();
    expect(screen.queryByTitle("File icon for entry.ts")).toBeNull();
    expect(screen.getByLabelText("Total changes")).toHaveTextContent("1 file");
    fireEvent.click(screen.getByRole("button", { name: "Changed files" }));
    expect(screen.getByTestId("review-list-col")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Refresh changed files" }));
    expect(review.refreshChanges).toHaveBeenCalledOnce();
  });

  it("stacks a narrow tree and keeps file navigation available when hidden", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(384);
    try {
      const review = reviewStub();
      review.files = [
        { path: "README.md", status: "added", additions: 1, deletions: 0, staged: false },
        { path: "src/b.ts", status: "added", additions: 3, deletions: 0, staged: false },
        ...review.files,
      ];
      render(<ReviewPanel review={review} />);
      expect(screen.getByTestId("review-body")).toHaveAttribute("data-stacked", "true");
      expect(screen.queryByRole("separator", { name: "Resize changed files width" })).toBeNull();
      const toggle = screen.getByRole("button", { name: "Changed files" });
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByTestId("review-list-col")).not.toBeVisible();
      expect(screen.getByText("1 of 3")).toBeVisible();
      expect(screen.getByRole("button", { name: "Previous changed file" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Next changed file" }));
      expect(review.openFile).toHaveBeenCalledWith("src/b.ts");
      fireEvent.click(toggle);
      expect(screen.getByRole("tree", { name: "Changed files" })).toBeVisible();
    } finally {
      width.mockRestore();
    }
  });

  it("falls back to the workspace file count when nothing is open", () => {
    const review = reviewStub();
    setReviewMode(review, "files");
    review.workspaceFiles.entries = [{ path: "README.md" }];
    render(<ReviewPanel review={review} />);

    expect(screen.getByLabelText("File status")).toHaveTextContent("1 file");
  });

  it("clamps a stored Files column width that would crowd the preview on mount", () => {
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(500);
    window.localStorage.setItem("argmax.reviewPanel.leftColumnWidth", "600");
    const review = reviewStub();
    setReviewMode(review, "files");
    render(<ReviewPanel review={review} />);

    expect(screen.getByTestId("review-list-col").style.width).toBe("250px");
    clientWidth.mockRestore();
  });

  it("keeps room for the preview column when the Files divider is dragged wide", () => {
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(500);
    const review = reviewStub();
    setReviewMode(review, "files");
    render(<ReviewPanel review={review} />);

    const handle = screen.getByRole("separator", { name: "Resize file list width" });
    fireEvent.mouseDown(handle, { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 1000 });
    fireEvent.mouseUp(document);

    expect(window.localStorage.getItem("argmax.reviewPanel.leftColumnWidth")).toBe("250");
    clientWidth.mockRestore();
  });
});

describe("ReviewPanel file tabs", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders open files as an accessible tab strip and routes tab actions", () => {
    const review = reviewStub();
    const selectTab = vi.fn();
    const closeTab = vi.fn();
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      tabs: [
        { path: "src/index.ts", isDirty: true, saveState: "idle", externalChange: false },
        { path: "src/utils.ts", isDirty: false, saveState: "idle", externalChange: false },
      ],
      activeTabPath: "src/index.ts",
      selectedPath: "src/index.ts",
      selectTab,
      closeTab,
    };

    render(<ReviewPanel review={review} />);

    const tablist = screen.getByRole("tablist", { name: "Open files" });
    expect(within(tablist).getByRole("tab", { name: /index\.ts/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(within(tablist).getByRole("tab", { name: "utils.ts" }));
    expect(selectTab).toHaveBeenCalledWith("src/utils.ts");

    fireEvent.click(screen.getByRole("button", { name: "Close src/index.ts" }));
    expect(closeTab).toHaveBeenCalledWith("src/index.ts");
  });

  it("shows the dirty-close prompt with save, discard, and cancel actions", () => {
    const review = reviewStub();
    const saveDirtyTabAndClose = vi.fn().mockResolvedValue(undefined);
    const discardDirtyTabAndClose = vi.fn();
    const cancelDirtyTabClose = vi.fn();
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      tabs: [{ path: "src/index.ts", isDirty: true, saveState: "idle", externalChange: false }],
      activeTabPath: "src/index.ts",
      selectedPath: "src/index.ts",
      dirtyClosePrompt: { path: "src/index.ts", saveError: null },
      saveDirtyTabAndClose,
      discardDirtyTabAndClose,
      cancelDirtyTabClose,
    };

    render(<ReviewPanel review={review} />);

    expect(
      screen.getByRole("alert", { name: "Unsaved changes in src/index.ts" }),
    ).toHaveTextContent("Save changes to index.ts?");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(saveDirtyTabAndClose).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(discardDirtyTabAndClose).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancelDirtyTabClose).toHaveBeenCalled();
  });

  it("routes Cmd+W to the active file tab while Files mode has a tab open", () => {
    const review = reviewStub();
    const closeTab = vi.fn();
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      listState: "ready",
      entries: [{ path: "src/index.ts" }],
      tabs: [{ path: "src/index.ts", isDirty: false, saveState: "idle", externalChange: false }],
      activeTabPath: "src/index.ts",
      selectedPath: "src/index.ts",
      closeTab,
    };

    render(<ReviewPanel review={review} />);

    const wasNotCanceled = fireEvent.keyDown(screen.getByRole("tab", { name: /index\.ts/ }), {
      key: "w",
      metaKey: true,
    });

    expect(wasNotCanceled).toBe(false);
    expect(closeTab).toHaveBeenCalledWith("src/index.ts");
  });

  it("routes Cmd+W from the file tree to the active tab", () => {
    const review = reviewStub();
    const closeTab = vi.fn();
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      listState: "ready",
      entries: [{ path: "index.ts" }],
      tabs: [{ path: "index.ts", isDirty: false, saveState: "idle", externalChange: false }],
      activeTabPath: "index.ts",
      selectedPath: "index.ts",
      closeTab,
    };

    render(<ReviewPanel review={review} />);

    const tree = screen.getByRole("tree", { name: "Workspace files" });
    const fileRow = within(tree).getByTitle("index.ts");
    fireEvent.keyDown(fileRow, { key: "w", metaKey: true });

    expect(closeTab).toHaveBeenCalledWith("index.ts");
  });

  it("registers a menu-level close handler while Files mode has a tab open", () => {
    const review = reviewStub();
    const closeTab = vi.fn();
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      tabs: [{ path: "src/index.ts", isDirty: false, saveState: "idle", externalChange: false }],
      activeTabPath: "src/index.ts",
      selectedPath: "src/index.ts",
      closeTab,
    };

    const { unmount } = render(<ReviewPanel review={review} />);

    expect(requestCloseActiveReviewFileTab()).toBe(true);
    expect(closeTab).toHaveBeenCalledWith("src/index.ts");

    unmount();
    expect(requestCloseActiveReviewFileTab()).toBe(false);
  });

  it("ignores Cmd+W while the pane holding the panel is unfocused", () => {
    const review = reviewStub();
    const closeTab = vi.fn();
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      tabs: [{ path: "src/index.ts", isDirty: false, saveState: "idle", externalChange: false }],
      activeTabPath: "src/index.ts",
      selectedPath: "src/index.ts",
      closeTab,
    };

    render(<ReviewPanel review={review} isFocused={false} />);

    fireEvent.keyDown(document, { key: "w", metaKey: true });

    expect(closeTab).not.toHaveBeenCalled();
  });

  it("saves a dirty file on Cmd+S pressed from the file tab strip", () => {
    const review = reviewStub();
    const saveFile = vi.fn().mockResolvedValue(undefined);
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      tabs: [{ path: "src/index.ts", isDirty: true, saveState: "idle", externalChange: false }],
      activeTabPath: "src/index.ts",
      selectedPath: "src/index.ts",
      isDirty: true,
      saveFile,
    };

    render(<ReviewPanel review={review} />);

    fireEvent.keyDown(screen.getByRole("tab", { name: /index\.ts/ }), { key: "s", metaKey: true });

    expect(saveFile).toHaveBeenCalled();
  });

  it("ignores Cmd+S in Files mode while the file is clean", () => {
    const review = reviewStub();
    const saveFile = vi.fn().mockResolvedValue(undefined);
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      tabs: [{ path: "src/index.ts", isDirty: false, saveState: "idle", externalChange: false }],
      activeTabPath: "src/index.ts",
      selectedPath: "src/index.ts",
      saveFile,
    };

    render(<ReviewPanel review={review} />);

    fireEvent.keyDown(screen.getByRole("tab", { name: /index\.ts/ }), { key: "s", metaKey: true });

    expect(saveFile).not.toHaveBeenCalled();
  });

  it("leaves Cmd+W alone in Files mode when no file tab is open", () => {
    const review = reviewStub();
    const closeTab = vi.fn();
    setReviewMode(review, "files");
    review.workspaceFiles = {
      ...review.workspaceFiles,
      closeTab,
    };

    render(<ReviewPanel review={review} />);

    const wasNotCanceled = fireEvent.keyDown(document, { key: "w", metaKey: true });

    expect(wasNotCanceled).toBe(true);
    expect(closeTab).not.toHaveBeenCalled();
  });
});

/**
 * Mid-drag unmount cleanup detaches document listeners and resets body styles.
 */
describe("ReviewPanel — drag listener cleanup on unmount", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  });

  afterEach(() => {
    cleanup();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  });

  it("removes document listeners and resets body styles when unmounted mid-drag", () => {
    const removeListener = vi.spyOn(document, "removeEventListener");

    const review = reviewStub();
    setReviewMode(review, "files");
    const { unmount } = render(<ReviewPanel review={review} />);

    // Start a drag: mousedown on the resize handle activates the cursor
    // grab and registers two document-level listeners.
    fireEvent.mouseDown(screen.getByRole("separator", { name: "Resize file list width" }), {
      clientX: 120,
    });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    // Mid-drag unmount — without the cleanup ref, listeners would survive.
    unmount();

    // Body styles must be reset to whatever they were before the drag.
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    // Both mousemove and mouseup listeners were detached by the cleanup.
    const detached = removeListener.mock.calls.map(([eventName]) => eventName);
    expect(detached).toContain("mousemove");
    expect(detached).toContain("mouseup");

    removeListener.mockRestore();
  });
});

describe("ReviewPanel browser mode", () => {
  const browserStub = {
    open: vi.fn(() => Promise.resolve({ ok: true as const })),
    navigate: vi.fn(() => Promise.resolve({ ok: true as const })),
    back: vi.fn(() => Promise.resolve({ ok: true as const })),
    forward: vi.fn(() => Promise.resolve({ ok: true as const })),
    reload: vi.fn(() => Promise.resolve({ ok: true as const })),
    setBounds: vi.fn(() => Promise.resolve({ ok: true as const })),
    focus: vi.fn(() => Promise.resolve({ ok: true as const })),
    close: vi.fn(() => Promise.resolve({ ok: true as const })),
    stop: vi.fn(() => Promise.resolve({ ok: true as const })),
    fillCredentials: vi.fn(() => Promise.resolve({ ok: true, itemTitle: "GitHub" })),
    onState: vi.fn(() => () => undefined),
    onNewTab: vi.fn(() => () => undefined),
    onPageCommand: vi.fn(() => () => undefined),
  };

  beforeEach(() => {
    window.localStorage.clear();
    resetBrowserTabsForTests();
    for (const mock of Object.values(browserStub)) mock.mockClear();
    window.argmax = { browser: browserStub } as unknown as ArgmaxApi;
  });

  afterEach(() => {
    cleanup();
    resetBrowserTabsForTests();
    delete (window as { argmax?: ArgmaxApi }).argmax;
  });

  it("offers the Browser tab only where the desktop bridge has one", () => {
    render(<ReviewPanel review={reviewStub()} />);
    expect(screen.getByRole("tab", { name: "Browser" })).toBeInTheDocument();

    cleanup();
    delete (window as { argmax?: ArgmaxApi }).argmax;
    render(<ReviewPanel review={reviewStub()} />);
    expect(screen.queryByRole("tab", { name: "Browser" })).toBeNull();
  });

  it("shows Artifacts only when enabled and opens it in this panel", () => {
    const review = reviewStub();
    const { rerender } = render(
      <ClaudeArtifactsContext.Provider value={false}>
        <ReviewPanel review={review} />
      </ClaudeArtifactsContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: "Artifacts" })).not.toBeInTheDocument();
    rerender(
      <ClaudeArtifactsContext.Provider value>
        <ReviewPanel review={review} />
      </ClaudeArtifactsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Artifacts" }));
    expect(review.setPaneMode).toHaveBeenCalledWith(0, "browser");
    expect(review.openBrowser).toHaveBeenLastCalledWith("https://claude.ai/artifacts");
    rerender(
      <ClaudeArtifactsContext.Provider value={false}>
        <ReviewPanel review={review} />
      </ClaudeArtifactsContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: "Artifacts" })).not.toBeInTheDocument();
  });

  it("opens the browser in the pane whose tab was clicked", () => {
    const review = reviewStub();
    render(<ReviewPanel review={review} />);
    fireEvent.click(screen.getByRole("tab", { name: "Browser" }));
    expect(review.setPaneMode).toHaveBeenCalledWith(0, "browser");
    expect(review.openBrowser).toHaveBeenCalled();
  });

  it("renders the browser chrome for the panel that owns the surface", () => {
    const review = reviewStub();
    setReviewMode(review, "browser");
    review.browserOwner = true;
    review.browserRequest = { url: "https://argmax.dev", seq: 1 };
    render(<ReviewPanel review={review} />);

    expect(screen.getByRole("textbox", { name: "Address" })).toHaveValue("https://argmax.dev");
    expect(screen.getByTestId("review-body")).toHaveClass("review-body-browser");
    // Files-mode furniture stays out of the way.
    expect(screen.queryByTestId("review-list-col")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("File status")).toBeNull();
  });

  it("shows a placeholder in a panel that lost the surface, and claims it back", () => {
    const review = reviewStub();
    setReviewMode(review, "browser");
    review.browserOwner = false;
    render(<ReviewPanel review={review} />);

    expect(screen.queryByRole("textbox", { name: "Address" })).toBeNull();
    expect(screen.getByText("The browser moved to another pane.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show here" }));
    expect(review.openBrowser).toHaveBeenCalled();
  });
});

describe("ReviewPanel terminal mode", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetTerminalTabsForTests();
  });

  afterEach(() => {
    cleanup();
    resetTerminalTabsForTests();
  });

  it("offers the Terminal tab only where a workspace backs the panel", () => {
    render(<ReviewPanel review={reviewStub()} />);
    expect(screen.getByRole("tab", { name: "Terminal" })).toBeInTheDocument();

    cleanup();
    const projectPanel = reviewStub();
    projectPanel.terminalWorkspaceId = null;
    render(<ReviewPanel review={projectPanel} />);
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
  });

  it("opens the terminal in the pane whose tab was clicked", () => {
    const review = reviewStub();
    render(<ReviewPanel review={review} />);
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(review.setPaneMode).toHaveBeenCalledWith(0, "terminal");
  });

  it("gives Terminal mode the body to itself, with no Files or Changes furniture", async () => {
    const review = reviewStub();
    setReviewMode(review, "terminal");
    render(<ReviewPanel review={review} />);

    await waitFor(() => {
      expect(screen.getByTestId("review-body")).toHaveClass("review-body-terminal");
    });
    expect(screen.queryByTestId("review-list-col")).not.toBeInTheDocument();
    expect(screen.queryByTestId("review-diff")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("File status")).toBeNull();
  });

  it("keeps a workspace's terminals mounted, and hidden, behind another mode", async () => {
    addTerminalTab("workspace-1", "zsh");
    const review = reviewStub();
    render(<ReviewPanel review={review} />);

    // The mount is inside the lazy terminal panel’s Suspense boundary.
    await act(async () => vi.dynamicImportSettled());
    await waitFor(() => {
      expect(screen.getByTestId("review-terminal-mount")).toBeInTheDocument();
    });
    expect(screen.getByTestId("review-terminal-mount")).toHaveAttribute("hidden");

    // `hidden` alone would lose to the mount's own `display`, painting the
    // terminal over the Changes list.
    const css = readBundledCss(resolve(dirname(fileURLToPath(import.meta.url)), "../styles.css"));
    const rule = /\.review-terminal-mount\[hidden\]\s*\{(?<body>[^}]+)\}/i.exec(css);
    expect(rule?.groups?.body).toMatch(/display:\s*none/i);
  });

  it("falls back to Changes when the mode outlives the workspace", () => {
    const review = reviewStub();
    setReviewMode(review, "terminal");
    review.terminalWorkspaceId = null;
    render(<ReviewPanel review={review} />);

    expect(screen.getByTestId("review-body")).toHaveClass("review-body-changes");
    expect(screen.queryByTestId("review-terminal-mount")).not.toBeInTheDocument();
  });
});
