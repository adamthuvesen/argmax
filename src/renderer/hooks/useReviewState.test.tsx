import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArgmaxApi, ProjectSummary, WorkspaceSummary } from "../../shared/types.js";
import { useReviewState, type ReviewSource } from "./useReviewState.js";
import {
  getBrowserTabs,
  markBrowserTabMaterialized,
  resetBrowserTabsForTests,
} from "../lib/browserPanel.js";
import { resetTerminalTabsForTests, setTerminalShowing } from "../lib/terminalTabs.js";

function workspaceSource(workspace: WorkspaceSummary): ReviewSource {
  return { kind: "workspace", workspace };
}

function projectSource(project: ProjectSummary): ReviewSource {
  return { kind: "project", project, projectFolderId: null };
}

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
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
    changedFiles: 3,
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
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: "project-1",
    name: "Argmax",
    repoPath: "/tmp/repo",
    currentBranch: "main",
    defaultBranch: "main",
    settings: {
      mergeCleanup: "off",
      worktreeLocation: "/tmp/wt",
      setupCommand: "",
      checkCommands: [],
    },
    counts: { active: 0, blocked: 0, failed: 0, reviewReady: 0 },
    latestActivityAt: "2026-05-12T15:54:00.000Z",
    ...overrides,
  };
}

describe("useReviewState — IPC fan-out resistance", () => {
  let listChangedFiles: ReturnType<typeof vi.fn<ArgmaxApi["review"]["listChangedFiles"]>>;
  let listWorkspaceFiles: ReturnType<typeof vi.fn<ArgmaxApi["workspace"]["listFiles"]>>;
  let readWorkspaceFile: ReturnType<typeof vi.fn<ArgmaxApi["workspace"]["readFile"]>>;
  let writeWorkspaceFile: ReturnType<typeof vi.fn<ArgmaxApi["workspace"]["writeFile"]>>;
  let statWorkspaceFile: ReturnType<typeof vi.fn<ArgmaxApi["workspace"]["statFile"]>>;
  let readProjectFile: ReturnType<typeof vi.fn<ArgmaxApi["workspace"]["readFile"]>>;
  let readExternalFile: ReturnType<typeof vi.fn<ArgmaxApi["workspace"]["readExternalFile"]>>;
  let writeProjectFile: ReturnType<typeof vi.fn<ArgmaxApi["workspace"]["writeFile"]>>;

  it("remembers each session's panel visibility after leaving and returning", () => {
    const source = workspaceSource(makeWorkspace());
    const first = renderHook(() => useReviewState(source, { sessionId: "session-1" }));
    act(() => first.result.current.openChangesPanel());
    first.unmount();

    const other = renderHook(() => useReviewState(source, { sessionId: "session-2" }));
    expect(other.result.current.isPanelOpen).toBe(false);
    other.unmount();

    const restored = renderHook(() => useReviewState(source, { sessionId: "session-1" }));
    expect(restored.result.current.isPanelOpen).toBe(true);
    act(() => restored.result.current.closePanel());
    restored.unmount();

    const closed = renderHook(() => useReviewState(source, { sessionId: "session-1" }));
    expect(closed.result.current.isPanelOpen).toBe(false);
  });

  it.each(["browser", "files", "agents", "terminal", "changes"] as const)(
    "remembers panel mode %s per session after leaving and returning",
    (mode) => {
      if (mode === "browser") {
        (window.argmax as ArgmaxApi).browser = {} as ArgmaxApi["browser"];
      }
      const source = workspaceSource(makeWorkspace());
      const first = renderHook(() => useReviewState(source, { sessionId: "session-1" }));
      act(() => {
        first.result.current.openChangesPanel();
        first.result.current.setMode(mode);
      });
      first.unmount();

      const other = renderHook(() => useReviewState(source, { sessionId: "session-2" }));
      act(() => other.result.current.openChangesPanel());
      expect(other.result.current.mode).toBe("changes");
      other.unmount();

      const restored = renderHook(() => useReviewState(source, { sessionId: "session-1" }));
      expect(restored.result.current.isPanelOpen).toBe(true);
      expect(restored.result.current.mode).toBe(mode);
      if (mode === "browser") expect(restored.result.current.browserOwner).toBe(true);
      act(() => restored.result.current.closePanel());
      restored.unmount();

      const closed = renderHook(() => useReviewState(source, { sessionId: "session-1" }));
      expect(closed.result.current.isPanelOpen).toBe(false);
      expect(closed.result.current.mode).toBe(mode);
    },
  );

  it.each(["new", "changes"] as const)(
    "reopens only New tab after closing the final %s tab",
    (mode) => {
      const source = workspaceSource(makeWorkspace());
      const first = renderHook(() => useReviewState(source, { sessionId: "last-tab" }));
      act(() => first.result.current.tabs!.openTool(mode));
      for (const tab of first.result.current.tabs!.items.filter(
        (item) => item.id !== `tool:${mode}`,
      )) {
        act(() => first.result.current.tabs!.close(tab.id));
      }
      act(() => first.result.current.tabs!.close(`tool:${mode}`));
      expect(first.result.current.isPanelOpen).toBe(false);
      first.unmount();

      const restored = renderHook(() => useReviewState(source, { sessionId: "last-tab" }));
      act(() => restored.result.current.togglePanel());
      expect(restored.result.current.isPanelOpen).toBe(true);
      expect(restored.result.current.tabs!.items.map((tab) => tab.id)).toEqual(["tool:new"]);
      expect(restored.result.current.mode).toBe("new");
    },
  );

  it("preserves tabs but shows New tab when reopening a saved split layout", () => {
    const source = workspaceSource(makeWorkspace());
    const first = renderHook(() => useReviewState(source, { sessionId: "session-split" }));
    act(() => {
      first.result.current.openChangesPanel();
      first.result.current.splitMode("files", "bottom");
      first.result.current.setSplitRatio(0.65);
      first.result.current.closePanel();
    });
    first.unmount();

    const restored = renderHook(() => useReviewState(source, { sessionId: "session-split" }));
    expect(restored.result.current.isPanelOpen).toBe(false);
    expect(restored.result.current.layout).toEqual({
      modes: ["changes", "files"],
      activeIndex: 1,
      ratio: 0.65,
    });

    act(() => restored.result.current.togglePanel());
    expect(restored.result.current.isPanelOpen).toBe(true);
    expect(restored.result.current.layout.modes).toEqual(["new"]);
    expect(restored.result.current.tabs?.items.map((tab) => tab.id)).toEqual(
      expect.arrayContaining(["tool:changes", "tool:files", "tool:new"]),
    );
    act(() => restored.result.current.openChangesPanel());
    expect(restored.result.current.mode).toBe("changes");
  });

  it("restores the legacy per-session mode when no layout has been saved yet", () => {
    window.localStorage.setItem("argmax.reviewPanel.mode.session-legacy", "terminal");

    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { sessionId: "session-legacy" }),
    );

    expect(result.current.layout).toEqual({ modes: ["terminal"], activeIndex: 0, ratio: 0.5 });
  });

  it("focuses visible modes, swaps duplicate pane selections, and promotes a survivor", () => {
    const source = workspaceSource(makeWorkspace());
    const { result } = renderHook(() => useReviewState(source, { sessionId: "session-layout" }));
    act(() => {
      result.current.openChangesPanel();
      result.current.splitMode("files", "bottom");
      result.current.setMode("changes");
    });
    expect(result.current.layout).toMatchObject({ modes: ["changes", "files"], activeIndex: 0 });

    act(() => result.current.setPaneMode(0, "files"));
    expect(result.current.layout).toMatchObject({ modes: ["files", "changes"], activeIndex: 0 });

    act(() => result.current.closePane(0));
    expect(result.current.isPanelOpen).toBe(true);
    expect(result.current.layout).toMatchObject({ modes: ["changes"], activeIndex: 0 });

    act(() => result.current.closePane(0));
    expect(result.current.isPanelOpen).toBe(false);
    expect(result.current.layout.modes).toEqual(["changes"]);
  });

  it("removes a visible terminal pane when toggled and leaves its neighbour open", () => {
    const source = workspaceSource(makeWorkspace());
    const { result } = renderHook(() => useReviewState(source, { sessionId: "session-terminal" }));
    act(() => {
      result.current.openChangesPanel();
      result.current.splitMode("terminal", "bottom");
    });

    act(() => result.current.toggleTerminal());
    expect(result.current.isPanelOpen).toBe(true);
    expect(result.current.layout.modes).toEqual(["changes"]);
  });

  it("normalizes modes that a project-backed launcher cannot show", () => {
    window.localStorage.setItem(
      "argmax.reviewPanel.layout.launcher",
      JSON.stringify({ modes: ["terminal", "agents"], activeIndex: 1, ratio: 0.6 }),
    );

    const { result } = renderHook(() => useReviewState(projectSource(makeProject())));
    expect(result.current.layout).toEqual({
      modes: ["changes", "files"],
      activeIndex: 0,
      ratio: 0.6,
    });
  });

  it.each([false, true])(
    "starts a launcher closed with checkout terminal visibility %s",
    (showing) => {
      resetTerminalTabsForTests();
      setTerminalShowing("workspace-1", showing);
      window.localStorage.setItem(
        "argmax.reviewPanel.layout.launcher",
        JSON.stringify({ modes: ["changes"], activeIndex: 0, ratio: 0.5 }),
      );

      const { result, unmount } = renderHook(() =>
        useReviewState(projectSource(makeProject()), {
          terminalWorkspaceId: "workspace-1",
        }),
      );

      expect(result.current.isPanelOpen).toBe(false);
      act(() => result.current.togglePanel());
      expect(result.current.isPanelOpen).toBe(true);
      expect(result.current.mode).toBe("new");
      unmount();
      resetTerminalTabsForTests();
    },
  );

  it("keeps an explicitly open mobile-style review surface unsplit", () => {
    window.localStorage.setItem(
      "argmax.reviewPanel.layout.session-mobile",
      JSON.stringify({ modes: ["changes", "files"], activeIndex: 1, ratio: 0.6 }),
    );

    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), {
        editable: false,
        initiallyOpen: true,
        sessionId: "session-mobile",
      }),
    );
    expect(result.current.isPanelOpen).toBe(true);
    expect(result.current.layout).toEqual({ modes: ["changes"], activeIndex: 0, ratio: 0.5 });
  });

  beforeEach(() => {
    // The Local/Branch toggle persists to localStorage; clear it so each test
    // starts from the "local" default regardless of run order.
    window.localStorage.clear();
    listChangedFiles = vi.fn<ArgmaxApi["review"]["listChangedFiles"]>().mockResolvedValue([]);
    listWorkspaceFiles = vi.fn<ArgmaxApi["workspace"]["listFiles"]>().mockResolvedValue([]);
    readWorkspaceFile = vi
      .fn<ArgmaxApi["workspace"]["readFile"]>()
      .mockResolvedValue({ kind: "text", content: "", size: 0, mtimeMs: 0 });
    writeWorkspaceFile = vi
      .fn<ArgmaxApi["workspace"]["writeFile"]>()
      .mockResolvedValue({ ok: "true", mtimeMs: 2, size: 0 });
    statWorkspaceFile = vi
      .fn<ArgmaxApi["workspace"]["statFile"]>()
      .mockResolvedValue({ mtimeMs: 1, size: 0 });
    readProjectFile = vi
      .fn<ArgmaxApi["workspace"]["readFile"]>()
      .mockResolvedValue({ kind: "text", content: "project\n", size: 8, mtimeMs: 10 });
    readExternalFile = vi
      .fn<ArgmaxApi["workspace"]["readExternalFile"]>()
      .mockResolvedValue({ kind: "text", content: "outside\n", size: 8, mtimeMs: 5 });
    writeProjectFile = vi
      .fn<ArgmaxApi["workspace"]["writeFile"]>()
      .mockResolvedValue({ ok: "true", mtimeMs: 11, size: 0 });

    Object.defineProperty(window, "argmax", {
      configurable: true,
      writable: true,
      value: {
        review: {
          listChangedFiles,
          loadDiff: vi.fn().mockResolvedValue(null),
          stageFile: vi.fn().mockResolvedValue(undefined),
          unstageFile: vi.fn().mockResolvedValue(undefined),
          revertFile: vi.fn().mockResolvedValue(undefined),
          stageHunk: vi.fn().mockResolvedValue(undefined),
          unstageHunk: vi.fn().mockResolvedValue(undefined),
          revertHunk: vi.fn().mockResolvedValue(undefined),
        },
        workspace: {
          listFiles: listWorkspaceFiles,
          readFile: (target, path) =>
            target.kind === "project"
              ? readProjectFile(target, path)
              : readWorkspaceFile(target, path),
          writeFile: (target, path, content, mtime) =>
            target.kind === "project"
              ? writeProjectFile(target, path, content, mtime)
              : writeWorkspaceFile(target, path, content, mtime),
          statFile: statWorkspaceFile,
          readExternalFile: readExternalFile,
          statExternalFile: vi.fn().mockResolvedValue({ mtimeMs: 1, size: 5 }),
          grepContent: vi.fn().mockResolvedValue({ files: [], truncated: false }),
        },
      } satisfies Partial<ArgmaxApi>,
    });
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as { argmax?: unknown }).argmax;
  });

  it("opens the new-tab chooser without browser support and replaces it for each chosen tool", async () => {
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    act(() => result.current.tabs!.openTool("new"));
    expect(result.current.mode).toBe("new");
    expect(result.current.isPanelOpen).toBe(true);
    act(() => result.current.openInFilesView("chosen.ts"));
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    expect(result.current.tabs!.items.some((tab) => tab.id === "tool:new")).toBe(false);
    act(() => result.current.tabs!.openTool("new"));
    act(() => result.current.tabs!.openTerminal());
    expect(result.current.mode).toBe("terminal");
    expect(result.current.tabs!.items.some((tab) => tab.id === "tool:new")).toBe(false);
    act(() => result.current.tabs!.openTool("new"));
    act(() => result.current.tabs!.openTool("changes"));
    expect(result.current.mode).toBe("changes");
    expect(result.current.tabs!.items.some((tab) => tab.id === "tool:new")).toBe(false);
  });

  it("can display the new-tab chooser before a project is selected", () => {
    const { result } = renderHook(() => useReviewState(null));
    act(() => result.current.tabs!.openTool("new"));
    expect(result.current.mode).toBe("new");
    expect(result.current.isPanelOpen).toBe(true);
  });

  it("adopts, closes, and reopens a side chat without changing its session lifecycle", () => {
    const closeBrowser = vi.fn();
    const terminateTerminal = vi.fn();
    const launchSession = vi.fn();
    Object.assign(window.argmax!, {
      browser: { close: closeBrowser },
      terminal: { terminate: terminateTerminal },
      session: { multitask: launchSession },
    });
    const { result, rerender } = renderHook(
      ({ workspace }: { workspace: WorkspaceSummary }) =>
        useReviewState(workspaceSource(workspace), { sessionId: "parent-chat" }),
      { initialProps: { workspace: makeWorkspace() } },
    );
    act(() => result.current.tabs!.openTool("side-chat"));
    expect(result.current.mode).toBe("side-chat");
    const formId = result.current.tabs!.paneTabIds[0];
    act(() => result.current.tabs!.openSideChat("child-session", "shared-checkout", formId));
    const sideChat = result.current.tabs!.items.find((tab) => tab.kind === "side-chat")!;
    expect(sideChat).toEqual({
      id: "side-chat:child-session",
      kind: "side-chat",
      sessionId: "child-session",
      workspaceId: "shared-checkout",
    });
    expect(
      result.current.tabs!.items.some((tab) => tab.kind === "tool" && tab.mode === "side-chat"),
    ).toBe(false);
    rerender({ workspace: makeWorkspace({ id: "another-checkout" }) });
    expect(result.current.tabs!.items.some((tab) => tab.id === sideChat.id)).toBe(true);
    act(() => result.current.tabs!.close(sideChat.id));
    expect(result.current.tabs!.items.some((tab) => tab.id === sideChat.id)).toBe(false);
    act(() => result.current.tabs!.reopenClosed());
    expect(result.current.tabs!.items.find((tab) => tab.id === sideChat.id)).toEqual(sideChat);
    expect(closeBrowser).not.toHaveBeenCalled();
    expect(terminateTerminal).not.toHaveBeenCalled();
    expect(launchSession).not.toHaveBeenCalled();
  });

  it("adopts an asynchronous side-chat launch into its original form without stealing the selected tab", () => {
    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { sessionId: "parent-chat" }),
    );
    act(() => result.current.tabs!.openTool("side-chat"));
    const sourceTabId = result.current.tabs!.paneTabIds[0];
    act(() => result.current.tabs!.openTool("files"));
    const selected = result.current.tabs!.paneTabIds[0];
    act(() => result.current.tabs!.openSideChat("async-child", "shared-checkout", sourceTabId));
    expect(result.current.tabs!.paneTabIds[0]).toBe(selected);
    expect(result.current.tabs!.items.some((tab) => tab.id === sourceTabId)).toBe(false);
    expect(result.current.tabs!.items.some((tab) => tab.id === "side-chat:async-child")).toBe(true);
    expect(result.current.mode).toBe("files");
  });

  it("retains an asynchronous side-chat result in the background if its launch form was closed", () => {
    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { sessionId: "parent-chat" }),
    );
    act(() => result.current.tabs!.openTool("side-chat"));
    const sourceTabId = result.current.tabs!.paneTabIds[0];
    act(() => result.current.tabs!.close(sourceTabId));
    act(() => result.current.closePanel());
    const selected = result.current.tabs!.paneTabIds[0];
    act(() => result.current.tabs!.openSideChat("async-child", "shared-checkout", sourceTabId));
    expect(result.current.tabs!.paneTabIds[0]).toBe(selected);
    expect(result.current.tabs!.items.some((tab) => tab.id === "side-chat:async-child")).toBe(true);
    expect(result.current.isPanelOpen).toBe(false);
  });

  it("keeps a reopened side-chat form when an older launch finishes", () => {
    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { sessionId: "parent-chat" }),
    );
    act(() => result.current.tabs!.openTool("side-chat"));
    const oldFormId = result.current.tabs!.paneTabIds[0];
    act(() => result.current.tabs!.close(oldFormId));
    act(() => result.current.tabs!.openTool("side-chat"));
    const newFormId = result.current.tabs!.paneTabIds[0];
    expect(newFormId).not.toBe(oldFormId);
    act(() => result.current.tabs!.openSideChat("older-launch", "shared-checkout", oldFormId));
    expect(result.current.tabs!.paneTabIds[0]).toBe(newFormId);
    expect(result.current.tabs!.items.find((tab) => tab.id === newFormId)).toMatchObject({
      kind: "tool",
      mode: "side-chat",
    });
    expect(result.current.tabs!.items.some((tab) => tab.id === "side-chat:older-launch")).toBe(
      true,
    );
  });

  it("does not offer the side-chat form outside a parent chat", () => {
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    act(() => result.current.tabs!.openTool("side-chat"));
    expect(result.current.mode).toBe("changes");
    expect(
      result.current.tabs!.items.some((tab) => tab.kind === "tool" && tab.mode === "side-chat"),
    ).toBe(false);
  });

  it("does not apply a delayed browser close to a newly selected source", async () => {
    let finishNativeClose: () => void = () => undefined;
    const nativeClose = new Promise<void>((resolve) => {
      finishNativeClose = resolve;
    });
    Object.assign(window.argmax!, { browser: { close: vi.fn().mockReturnValue(nativeClose) } });
    const { result, rerender } = renderHook(
      ({ workspace }: { workspace: WorkspaceSummary }) =>
        useReviewState(workspaceSource(workspace), { sessionId: "source-close-race" }),
      { initialProps: { workspace: makeWorkspace() } },
    );
    act(() => result.current.tabs!.openBrowser("https://example.com/closing"));
    const closing = getBrowserTabs("source-close-race")[0];
    markBrowserTabMaterialized(closing.id);
    act(() => result.current.tabs!.close(`browser:${closing.id}`));
    rerender({ workspace: makeWorkspace({ id: "new-source" }) });
    act(() => result.current.tabs!.openTool("new"));
    const selected = result.current.tabs!.paneTabIds;
    await act(async () => {
      finishNativeClose();
      await nativeClose;
    });
    expect(result.current.isPanelOpen).toBe(true);
    expect(result.current.tabs!.paneTabIds).toEqual(selected);
    expect(result.current.tabs!.canReopen).toBe(false);
    expect(getBrowserTabs("source-close-race")).toHaveLength(0);
    resetBrowserTabsForTests();
  });

  it("keeps dirty file tabs until the user confirms closure, then activates the surviving file", async () => {
    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { sessionId: "dirty-tabs" }),
    );
    act(() => result.current.openInFilesView("one.ts"));
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    act(() => result.current.workspaceFiles.editFile("unsaved"));
    act(() => result.current.openInFilesView("two.ts"));
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    const first = result.current.tabs!.items.find(
      (tab) => tab.kind === "file" && tab.path === "one.ts",
    )!;
    act(() => result.current.tabs!.close(first.id));
    expect(result.current.workspaceFiles.dirtyClosePrompt?.path).toBe("one.ts");
    expect(result.current.tabs!.items.some((tab) => tab.id === first.id)).toBe(true);
    act(() => result.current.workspaceFiles.cancelDirtyTabClose());
    expect(result.current.tabs!.canReopen).toBe(false);
    expect(result.current.tabs!.items.some((tab) => tab.id === first.id)).toBe(true);
    act(() => result.current.tabs!.close(first.id));
    act(() => result.current.workspaceFiles.discardDirtyTabAndClose());
    expect(result.current.tabs!.items.some((tab) => tab.id === first.id)).toBe(false);
    expect(result.current.tabs!.canReopen).toBe(true);
    expect(result.current.workspaceFiles.activeTabPath).toBe("two.ts");
    act(() => result.current.tabs!.reopenClosed());
    await waitFor(() => expect(result.current.workspaceFiles.activeTabPath).toBe("one.ts"));
    expect(result.current.workspaceFiles.buffer).toBe("");
  });

  it("closes a background file tab without changing the visible panes", async () => {
    resetTerminalTabsForTests();
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    act(() => result.current.openInFilesView("hidden.ts"));
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    const hidden = result.current.tabs!.items.find((tab) => tab.kind === "file")!;
    act(() => result.current.tabs!.openTool("changes"));
    act(() => result.current.tabs!.close(hidden.id));
    expect(result.current.tabs!.paneTabIds).toEqual(["tool:changes"]);
    expect(result.current.tabs!.items.some((tab) => tab.id === hidden.id)).toBe(false);

    act(() => result.current.openInFilesView("hidden.ts"));
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    const reopened = result.current.tabs!.items.find((tab) => tab.kind === "file")!;
    act(() => result.current.tabs!.openTerminal());
    act(() => result.current.tabs!.split("tool:changes", "top"));
    const split = result.current.tabs!.paneTabIds;
    expect(split).toHaveLength(2);
    act(() => result.current.tabs!.close(reopened.id));
    expect(result.current.tabs!.paneTabIds).toEqual(split);
    expect(result.current.tabs!.items.some((tab) => tab.id === reopened.id)).toBe(false);
    resetTerminalTabsForTests();
  });

  it("restores distinct terminal references and reopens a closed terminal as a fresh shell", () => {
    resetTerminalTabsForTests();
    localStorage.setItem(
      "argmax.reviewPanel.layout.shells",
      JSON.stringify({
        version: 2,
        tabs: [
          {
            id: "terminal:workspace-1:old-a",
            kind: "terminal",
            terminalTabId: "old-a",
            workspaceId: "workspace-1",
          },
          {
            id: "terminal:workspace-1:old-b",
            kind: "terminal",
            terminalTabId: "old-b",
            workspaceId: "workspace-1",
          },
        ],
        paneTabIds: ["terminal:workspace-1:old-a", "terminal:workspace-1:old-b"],
        activeIndex: 1,
        ratio: 0.5,
      }),
    );
    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { sessionId: "shells" }),
    );
    expect(new Set(result.current.tabs!.paneTabIds).size).toBe(2);
    expect(result.current.tabs!.items).toHaveLength(2);
    const closing = result.current.tabs!.items[0];
    act(() => result.current.tabs!.close(closing.id));
    expect(result.current.tabs!.items.some((tab) => tab.id === closing.id)).toBe(false);
    act(() => result.current.tabs!.reopenClosed());
    expect(result.current.tabs!.items.filter((tab) => tab.kind === "terminal")).toHaveLength(2);
    expect(result.current.tabs!.items.some((tab) => tab.id === closing.id)).toBe(false);
    resetTerminalTabsForTests();
  });

  it("restores mixed tab order per chat and keeps files isolated from another source", async () => {
    const source = workspaceSource(makeWorkspace());
    const first = renderHook(() => useReviewState(source, { sessionId: "mixed-tabs" }));
    act(() => first.result.current.openInFilesView("one.ts"));
    await waitFor(() => expect(first.result.current.workspaceFiles.previewState).toBe("ready"));
    act(() =>
      first.result.current.tabs!.move(
        first.result.current.tabs!.items.find((tab) => tab.kind === "file")!.id,
        0,
      ),
    );
    const savedIds = first.result.current.tabs!.items.map((tab) => tab.id);
    first.unmount();
    const restored = renderHook(() => useReviewState(source, { sessionId: "mixed-tabs" }));
    expect(restored.result.current.tabs!.items.map((tab) => tab.id)).toEqual(savedIds);
    expect(
      JSON.parse(localStorage.getItem("argmax.reviewPanel.layout.mixed-tabs")!) as unknown,
    ).toMatchObject({
      version: 2,
    });
    restored.unmount();
    const other = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace({ id: "another-workspace" })), {
        sessionId: "mixed-tabs",
      }),
    );
    expect(
      other.result.current.tabs!.items.some(
        (tab) => tab.kind === "file" && tab.sourceKey === "workspace:workspace-1",
      ),
    ).toBe(false);
  });

  it("does not refetch listChangedFiles when only `lastActivityAt` ticks (50 chat tokens)", async () => {
    // The changed-files effect depends on stable signals (workspace id,
    // changedFiles count, and lifecycle state), not token-level activity ticks.
    const initial = makeWorkspace({ lastActivityAt: "2026-05-12T15:54:00.000Z" });
    const { rerender } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: initial },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    // Simulate 50 dashboard-delta ticks. Only `lastActivityAt` changes — the
    // workspace id and changedFiles count stay put.
    for (let i = 0; i < 50; i++) {
      const tickedAt = new Date(Date.UTC(2026, 4, 12, 15, 54, i + 1)).toISOString();
      rerender({ ws: makeWorkspace({ lastActivityAt: tickedAt }) });
    }

    // Still exactly one call: `lastActivityAt` is not an effect dependency.
    expect(listChangedFiles).toHaveBeenCalledTimes(1);
  });

  it("does refetch listChangedFiles when changedFiles count changes", async () => {
    const initial = makeWorkspace({ changedFiles: 3 });
    const { rerender } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: initial },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    rerender({ ws: makeWorkspace({ changedFiles: 4 }) });

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(2));
  });

  it("a remount (chat switch) reuses the closed panel's list only while the workspace has not moved", async () => {
    listChangedFiles.mockResolvedValue([
      { path: "a.ts", status: "M", additions: 1, deletions: 0, staged: false },
    ]);
    const idle: Partial<WorkspaceSummary> = {
      changedFiles: 1,
      state: "complete",
      lastActivityAt: "2026-11-13T10:00:00.000Z",
    };
    const first = renderHook(() => useReviewState(workspaceSource(makeWorkspace(idle))));
    await waitFor(() => expect(first.result.current.files).toHaveLength(1));
    first.unmount();

    const revisit = renderHook(() => useReviewState(workspaceSource(makeWorkspace(idle))));
    expect(revisit.result.current.files.map((file) => file.path)).toEqual(["a.ts"]);
    expect(listChangedFiles).toHaveBeenCalledTimes(1);
    revisit.unmount();

    // A turn edited the same file while the chat was away: the count and the
    // state are what they were, but the turn's end moved the activity.
    renderHook(() =>
      useReviewState(
        workspaceSource(makeWorkspace({ ...idle, lastActivityAt: "2026-11-13T10:05:00.000Z" })),
      ),
    );
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(2));
  });

  it("does refetch listChangedFiles when the workspace completes with a stale changedFiles count", async () => {
    const initial = makeWorkspace({ changedFiles: 0, state: "running" });
    const { rerender } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: initial },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    rerender({ ws: makeWorkspace({ changedFiles: 0, state: "complete" }) });

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(2));
  });

  it("does refetch when the workspace id changes", async () => {
    const { rerender } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: makeWorkspace({ id: "workspace-1" }) },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    rerender({ ws: makeWorkspace({ id: "workspace-2" }) });

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(2));
    expect(listChangedFiles).toHaveBeenNthCalledWith(
      2,
      { kind: "workspace", id: "workspace-2" },
      "branch",
    );
  });

  it("restores a session's selected diff only while the file remains in that branch", async () => {
    const files = ["one.ts", "two.ts"].map((path) => ({
      path,
      status: "M",
      additions: 1,
      deletions: 0,
      staged: false,
    }));
    listChangedFiles.mockResolvedValue(files);
    const open = (sessionId: string) => {
      const source = workspaceSource(makeWorkspace({ id: "restore-selection" }));
      const view = renderHook(() => useReviewState(source, { sessionId }));
      act(() => view.result.current.openChangesPanel());
      return view;
    };
    const a = open("chat-a");
    await waitFor(() => expect(a.result.current.selectedFilePath).toBe("one.ts"));
    act(() => a.result.current.openFile("two.ts"));
    a.unmount();
    const b = open("chat-b");
    await waitFor(() => expect(b.result.current.selectedFilePath).toBe("one.ts"));
    b.unmount();
    const back = open("chat-a");
    await waitFor(() => expect(back.result.current.selectedFilePath).toBe("two.ts"));
    back.unmount();
    listChangedFiles.mockResolvedValue(files.slice(0, 1));
    const updated = open("chat-a");
    await waitFor(() => expect(updated.result.current.files).toHaveLength(1));
    expect(updated.result.current.selectedFilePath).toBe("one.ts");
  });

  it("expands the first changed file when the Changes panel opens", async () => {
    listChangedFiles.mockResolvedValue([
      { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
      { path: "src/b.ts", status: "M", additions: 2, deletions: 0, staged: false },
    ]);
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));

    await waitFor(() => expect(result.current.files).toHaveLength(2));
    expect(result.current.selectedFilePath).toBeNull();

    act(() => {
      result.current.openChangesPanel();
    });

    await waitFor(() => expect(result.current.selectedFilePath).toBe("src/a.ts"));
  });

  it("loads both Changes and Files data when both views are visible and Files is active", async () => {
    listChangedFiles.mockResolvedValue([
      { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
    ]);
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(result.current.files).toHaveLength(1));

    act(() => {
      result.current.openChangesPanel();
      result.current.splitMode("files", "bottom");
    });

    expect(result.current.mode).toBe("files");
    await waitFor(() => expect(result.current.selectedFilePath).toBe("src/a.ts"));
    await waitFor(() => expect(listWorkspaceFiles).toHaveBeenCalledTimes(1));
  });

  it.each(["committed", "uncommitted", "lastTurn"])(
    "shows all branch changes despite an old %s preference",
    async (storedScope) => {
      window.localStorage.setItem("argmax.reviewPanel.changesScope", storedScope);
      listChangedFiles.mockResolvedValue([
        { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
        { path: "src/b.ts", status: "M", additions: 2, deletions: 0, staged: false },
      ]);
      const loadDiff = vi.mocked(window.argmax!.review.loadDiff);
      loadDiff.mockResolvedValue({
        workspaceId: "workspace-1",
        filePath: "src/a.ts",
        content: "diff",
        revision: "r1",
      });
      const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));

      await waitFor(() => expect(result.current.files).toHaveLength(2));
      expect(listChangedFiles).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "branch",
      );
      expect(result.current.comparisonBaseLabel).toBe("main");
      act(() => result.current.openFile("src/a.ts"));
      await waitFor(() =>
        expect(loadDiff).toHaveBeenCalledWith(
          { kind: "workspace", id: "workspace-1" },
          "src/a.ts",
          "branch",
          undefined,
        ),
      );
    },
  );

  it("refreshes the branch diff after saving an already modified file in Files", async () => {
    const path = "price.ts";
    const file = { path, status: "M", additions: 1, deletions: 1, staged: false };
    const diff = {
      workspaceId: "workspace-1",
      filePath: path,
      revision: "before",
      content: "+120",
    };
    listChangedFiles.mockResolvedValueOnce([file]).mockResolvedValue([{ ...file, additions: 2 }]);
    const loadDiff = vi.mocked(window.argmax!.review.loadDiff);
    let finishDiff!: (value: typeof diff) => void;
    const refreshed = new Promise<typeof diff>((resolve) => {
      finishDiff = resolve;
    });
    loadDiff.mockResolvedValueOnce(diff).mockReturnValue(refreshed);
    readWorkspaceFile.mockResolvedValue({ kind: "text", content: "120", size: 3, mtimeMs: 1 });
    const source = workspaceSource(makeWorkspace({ state: "complete", changedFiles: 1 }));
    const { result } = renderHook(() => useReviewState(source));
    await waitFor(() => expect(result.current.filesState).toBe("ready"));
    act(() => result.current.openChangesPanel());
    await waitFor(() => expect(result.current.diff?.content).toBe("+120"));

    act(() => result.current.openInFilesView(path));
    await waitFor(() => expect(result.current.workspaceFiles.buffer).toBe("120"));
    act(() => result.current.workspaceFiles.editFile("150\ntax"));
    expect(listChangedFiles).toHaveBeenCalledTimes(1);
    expect(loadDiff).toHaveBeenCalledTimes(1);
    await act(async () => result.current.workspaceFiles.saveFile());
    expect(loadDiff).toHaveBeenCalledTimes(2);
    act(() => result.current.tabs!.openTool("changes"));
    await act(async () => {
      finishDiff({ ...diff, revision: "after", content: "+150\n+tax" });
      await refreshed;
    });

    await waitFor(() => expect(result.current.diff?.content).toBe("+150\n+tax"));
    expect(result.current.diff?.revision).toBe("after");
    expect(result.current.selectedFilePath).toBe(path);
    expect(result.current.files[0].additions).toBe(2);
    expect(listChangedFiles).toHaveBeenCalledTimes(2);
    expect(loadDiff).toHaveBeenCalledTimes(2);
  });

  it("climbs the context ladder and never serves the narrower cached diff", async () => {
    listChangedFiles.mockResolvedValue([
      { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
    ]);
    const loadDiff = window.argmax!.review.loadDiff as ReturnType<typeof vi.fn>;
    loadDiff.mockResolvedValue({
      workspaceId: "workspace-1",
      filePath: "src/a.ts",
      content: "diff",
      revision: "r1",
    });

    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.openFile("src/a.ts");
    });
    await waitFor(() =>
      expect(loadDiff).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "src/a.ts",
        "branch",
        undefined,
      ),
    );

    act(() => {
      result.current.expandDiffContext();
    });
    await waitFor(() =>
      expect(loadDiff).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "src/a.ts",
        "branch",
        25,
      ),
    );

    act(() => {
      result.current.expandDiffContext();
    });
    await waitFor(() =>
      expect(loadDiff).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "src/a.ts",
        "branch",
        100_000,
      ),
    );

    // Top of the ladder: another click must not fire a fourth fetch.
    const callsAtFullContext = loadDiff.mock.calls.length;
    act(() => {
      result.current.expandDiffContext();
    });
    await waitFor(() => expect(loadDiff.mock.calls.length).toBe(callsAtFullContext));
  });

  it("drops back to the default context when a different file is opened", async () => {
    listChangedFiles.mockResolvedValue([
      { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
      { path: "src/b.ts", status: "M", additions: 1, deletions: 0, staged: false },
    ]);
    const loadDiff = window.argmax!.review.loadDiff as ReturnType<typeof vi.fn>;
    loadDiff.mockResolvedValue({
      workspaceId: "workspace-1",
      filePath: "src/a.ts",
      content: "diff",
      revision: "r1",
    });

    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.openFile("src/a.ts");
    });
    act(() => {
      result.current.expandDiffContext();
    });
    await waitFor(() =>
      expect(loadDiff).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "src/a.ts",
        "branch",
        25,
      ),
    );

    act(() => {
      result.current.openFile("src/b.ts");
    });
    await waitFor(() =>
      expect(loadDiff).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "src/b.ts",
        "branch",
        undefined,
      ),
    );
  });

  it("warms only the focused closed pane and keeps its first diff ready", async () => {
    listChangedFiles.mockResolvedValue([
      { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
    ]);
    const loadDiff = vi.mocked(window.argmax!.review.loadDiff);
    loadDiff.mockResolvedValue({
      workspaceId: "workspace-1",
      filePath: "src/a.ts",
      content: "diff",
      revision: "r1",
    });
    const { result, rerender } = renderHook(
      ({ focused, changedFiles }) =>
        useReviewState(workspaceSource(makeWorkspace({ changedFiles })), {
          preloadChanges: focused,
        }),
      { initialProps: { focused: false, changedFiles: 3 } },
    );
    expect(listChangedFiles).not.toHaveBeenCalled();
    rerender({ focused: true, changedFiles: 3 });
    await waitFor(() => expect(result.current.diffState).toBe("ready"));
    expect(result.current.isPanelOpen).toBe(false);
    expect(result.current.selectedFilePath).toBeNull();
    expect(loadDiff).toHaveBeenCalledTimes(1);
    act(() => result.current.openChangesPanel());
    await waitFor(() => expect(result.current.selectedFilePath).toBe("src/a.ts"));
    expect(listChangedFiles).toHaveBeenCalledTimes(1);
    expect(loadDiff).toHaveBeenCalledTimes(1);
    act(() => result.current.closePanel());
    rerender({ focused: false, changedFiles: 4 });
    expect(listChangedFiles).toHaveBeenCalledTimes(1);
    expect(loadDiff).toHaveBeenCalledTimes(1);
    act(() => result.current.openChangesPanel());
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(loadDiff).toHaveBeenCalledTimes(2));
  });

  it("retries a failed speculative file-list load when Changes opens", async () => {
    listChangedFiles
      .mockRejectedValueOnce(new Error("preload files failed"))
      .mockResolvedValueOnce([
        { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
      ]);
    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { preloadChanges: true }),
    );

    await waitFor(() => expect(result.current.filesState).toBe("error"));
    expect(result.current.isPanelOpen).toBe(false);

    act(() => result.current.openChangesPanel());

    await waitFor(() => expect(result.current.filesState).toBe("ready"));
    await waitFor(() => expect(result.current.selectedFilePath).toBe("src/a.ts"));
    expect(listChangedFiles).toHaveBeenCalledTimes(2);
    expect(result.current.files).toHaveLength(1);
  });

  it("retries a failed speculative first diff when Changes opens", async () => {
    listChangedFiles.mockResolvedValue([
      { path: "src/a.ts", status: "M", additions: 1, deletions: 0, staged: false },
    ]);
    const loadDiff = vi.mocked(window.argmax!.review.loadDiff);
    loadDiff.mockRejectedValueOnce(new Error("preload diff failed")).mockResolvedValueOnce({
      workspaceId: "workspace-1",
      filePath: "src/a.ts",
      content: "diff",
      revision: "r1",
    });
    const { result } = renderHook(() =>
      useReviewState(workspaceSource(makeWorkspace()), { preloadChanges: true }),
    );

    await waitFor(() => expect(result.current.diffState).toBe("error"));
    expect(result.current.isPanelOpen).toBe(false);
    expect(result.current.selectedFilePath).toBeNull();

    act(() => result.current.openChangesPanel());

    await waitFor(() => expect(result.current.diffState).toBe("ready"));
    expect(result.current.selectedFilePath).toBe("src/a.ts");
    expect(result.current.diff?.content).toBe("diff");
    expect(loadDiff).toHaveBeenCalledTimes(2);
  });

  it("evicts old diff previews while keeping recently viewed files warm", async () => {
    const files = Array.from({ length: 14 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      status: "M",
      additions: 1,
      deletions: 0,
      staged: false,
    }));
    listChangedFiles.mockResolvedValue(files);
    const loadDiff = vi.mocked(window.argmax!.review.loadDiff);
    loadDiff.mockImplementation((_target, filePath) =>
      Promise.resolve({
        workspaceId: "workspace-1",
        filePath: filePath ?? null,
        content: filePath ?? "",
        revision: "r1",
      }),
    );
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(result.current.filesState).toBe("ready"));
    for (const file of files) {
      act(() => result.current.openFile(file.path));
      await waitFor(() => expect(result.current.diff?.filePath).toBe(file.path));
    }
    expect(loadDiff).toHaveBeenCalledTimes(14);
    act(() => result.current.openFile(files[12].path));
    await waitFor(() => expect(result.current.diff?.filePath).toBe(files[12].path));
    expect(loadDiff).toHaveBeenCalledTimes(14);
    act(() => result.current.openFile(files[0].path));
    await waitFor(() => expect(result.current.diff?.filePath).toBe(files[0].path));
    expect(loadDiff).toHaveBeenCalledTimes(15);
  });

  it("bounds diff text retention and does not refetch the displayed oversized diff on focus", async () => {
    const files = ["a", "b", "c"].map((name) => ({
      path: name,
      status: "M",
      additions: 1,
      deletions: 0,
      staged: false,
    }));
    listChangedFiles.mockResolvedValue(files);
    const loadDiff = vi.mocked(window.argmax!.review.loadDiff);
    loadDiff.mockImplementation((_target, filePath) =>
      Promise.resolve({
        workspaceId: "workspace-1",
        filePath: filePath ?? null,
        content: "x".repeat(filePath === "c" ? 5 * 1_024 * 1_024 : 3 * 1_024 * 1_024),
        revision: "r1",
      }),
    );
    const { result, rerender } = renderHook(
      ({ focused }) =>
        useReviewState(workspaceSource(makeWorkspace()), { preloadChanges: focused }),
      { initialProps: { focused: true } },
    );
    await waitFor(() => expect(result.current.diff?.filePath).toBe("a"));
    act(() => result.current.openFile("b"));
    await waitFor(() => expect(result.current.diff?.filePath).toBe("b"));
    act(() => result.current.openFile("a"));
    await waitFor(() => expect(result.current.diff?.filePath).toBe("a"));
    expect(loadDiff).toHaveBeenCalledTimes(3);
    act(() => result.current.openFile("c"));
    await waitFor(() => expect(result.current.diff?.filePath).toBe("c"));
    act(() => result.current.closePanel());
    rerender({ focused: false });
    rerender({ focused: true });
    expect(result.current.diff?.filePath).toBe("c");
    expect(loadDiff).toHaveBeenCalledTimes(4);
  });

  it("does not refetch workspace.listFiles when lastActivityAt ticks while in Files mode", async () => {
    // Files-mode list loading also ignores token-level `lastActivityAt` ticks.
    const initial = makeWorkspace();
    const { result, rerender } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: initial },
      },
    );

    // Open the Files pane to activate the listFiles effect.
    act(() => {
      result.current.openPanelInFilesMode();
    });

    await waitFor(() => expect(listWorkspaceFiles).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 50; i++) {
      const tickedAt = new Date(Date.UTC(2026, 4, 12, 15, 54, i + 1)).toISOString();
      rerender({ ws: makeWorkspace({ lastActivityAt: tickedAt }) });
    }

    expect(listWorkspaceFiles).toHaveBeenCalledTimes(1);
  });

  it("keeps separate open tabs and preserves buffers while switching", async () => {
    readWorkspaceFile
      .mockResolvedValueOnce({ kind: "text", content: "one\n", size: 4, mtimeMs: 10 })
      .mockResolvedValueOnce({ kind: "text", content: "two\n", size: 4, mtimeMs: 20 });
    const { result } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: makeWorkspace() },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.openInFilesView("src/one.ts");
    });
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "src/one.ts",
      ),
    );
    await waitFor(() => expect(result.current.workspaceFiles.buffer).toBe("one\n"));

    act(() => {
      result.current.workspaceFiles.editFile("one edited\n");
      result.current.openInFilesView("src/two.ts");
    });
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(
        { kind: "workspace", id: "workspace-1" },
        "src/two.ts",
      ),
    );
    await waitFor(() => expect(result.current.workspaceFiles.buffer).toBe("two\n"));

    act(() => {
      result.current.workspaceFiles.selectTab("src/one.ts");
    });

    expect(result.current.workspaceFiles.activeTabPath).toBe("src/one.ts");
    expect(result.current.workspaceFiles.buffer).toBe("one edited\n");
    expect(result.current.workspaceFiles.isDirty).toBe(true);
    expect(readWorkspaceFile).toHaveBeenCalledTimes(2);
  });

  it("opens a file outside the workspace read-only through the external channel", async () => {
    const { result } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: makeWorkspace() },
      },
    );
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.openInFilesView("/Users/me/.local/share/notes.json");
    });
    await waitFor(() => expect(result.current.workspaceFiles.buffer).toBe("outside\n"));

    expect(readExternalFile).toHaveBeenCalledWith("/Users/me/.local/share/notes.json");
    expect(readWorkspaceFile).not.toHaveBeenCalled();
    expect(result.current.workspaceFiles.canEdit).toBe(false);
    act(() => {
      result.current.workspaceFiles.editFile("changed\n");
    });
    expect(result.current.workspaceFiles.isDirty).toBe(false);
  });

  it("focuses existing tabs without refetching the file", async () => {
    readWorkspaceFile.mockResolvedValueOnce({
      kind: "text",
      content: "export const value = 1;\n",
      size: 24,
      mtimeMs: 10,
    });
    const { result } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: makeWorkspace() },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.openInFilesView("src/value.ts");
    });
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));

    act(() => {
      result.current.openInFilesView("src/value.ts");
    });

    expect(result.current.workspaceFiles.tabs).toHaveLength(1);
    expect(readWorkspaceFile).toHaveBeenCalledTimes(1);
  });

  it("bounds closed file previews and re-reads an evicted file", async () => {
    readWorkspaceFile.mockImplementation((_target, path) =>
      Promise.resolve({
        kind: "text",
        content: `${path}\n`,
        size: path.length + 1,
        mtimeMs: 10,
      }),
    );
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 13; i++) {
      const path = `src/file-${i}.ts`;
      act(() => {
        result.current.openInFilesView(path);
      });
      await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
      act(() => {
        result.current.workspaceFiles.closeTab(path);
      });
    }
    expect(readWorkspaceFile).toHaveBeenCalledTimes(13);

    act(() => {
      result.current.openInFilesView("src/file-0.ts");
    });
    await waitFor(() => expect(readWorkspaceFile).toHaveBeenCalledTimes(14));
  });

  it("saves rapid edits in order so an older response cannot overwrite the newest buffer", async () => {
    readWorkspaceFile.mockResolvedValue({
      kind: "text",
      content: "original\n",
      size: 9,
      mtimeMs: 10,
    });
    let resolveFirst!: (value: { ok: "true"; mtimeMs: number; size: number }) => void;
    let resolveSecond!: (value: { ok: "true"; mtimeMs: number; size: number }) => void;
    writeWorkspaceFile
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.openInFilesView("src/rapid.ts");
    });
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));

    let firstSave!: Promise<void>;
    let secondSave!: Promise<void>;
    act(() => {
      result.current.workspaceFiles.editFile("first\n");
    });
    act(() => {
      firstSave = result.current.workspaceFiles.saveFile();
    });
    act(() => {
      result.current.workspaceFiles.editFile("second\n");
    });
    act(() => {
      secondSave = result.current.workspaceFiles.saveFile();
    });
    await waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(1));
    expect(writeWorkspaceFile).toHaveBeenLastCalledWith(
      { kind: "workspace", id: "workspace-1" },
      "src/rapid.ts",
      "first\n",
      10,
    );

    await act(async () => {
      resolveFirst({ ok: "true", mtimeMs: 11, size: 6 });
      await firstSave;
    });
    await waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(2));
    expect(writeWorkspaceFile).toHaveBeenLastCalledWith(
      { kind: "workspace", id: "workspace-1" },
      "src/rapid.ts",
      "second\n",
      11,
    );
    await act(async () => {
      resolveSecond({ ok: "true", mtimeMs: 12, size: 7 });
      await secondSave;
    });
    expect(result.current.workspaceFiles.buffer).toBe("second\n");
    expect(result.current.workspaceFiles.isDirty).toBe(false);
    expect(result.current.workspaceFiles.diskMtimeMs).toBe(12);
  });

  it("abandons queued saves when a discarded tab is closed and reopened", async () => {
    readWorkspaceFile.mockResolvedValue({
      kind: "text",
      content: "original\n",
      size: 9,
      mtimeMs: 10,
    });
    let resolveFirst!: (value: { ok: "true"; mtimeMs: number; size: number }) => void;
    writeWorkspaceFile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.openInFilesView("src/discarded.ts");
    });
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    act(() => {
      result.current.workspaceFiles.editFile("first\n");
    });
    act(() => {
      void result.current.workspaceFiles.saveFile();
    });
    await waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.workspaceFiles.editFile("discarded queued save\n");
    });
    act(() => {
      void result.current.workspaceFiles.saveFile();
      result.current.workspaceFiles.closeTab("src/discarded.ts");
    });
    expect(result.current.workspaceFiles.dirtyClosePrompt?.path).toBe("src/discarded.ts");
    act(() => {
      result.current.workspaceFiles.discardDirtyTabAndClose();
      result.current.openInFilesView("src/discarded.ts");
    });
    await waitFor(() =>
      expect(result.current.workspaceFiles.activeTabPath).toBe("src/discarded.ts"),
    );

    await act(async () => {
      resolveFirst({ ok: "true", mtimeMs: 11, size: 6 });
      await Promise.resolve();
    });
    // oxlint-disable-next-line no-restricted-globals -- macrotask flush, not a delay: drains every queued microtask so a second queued write would show
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(writeWorkspaceFile).toHaveBeenCalledTimes(1);
    // Closing the tab cancelled the queued save, but the first write reached disk.
    expect(listChangedFiles).toHaveBeenCalledTimes(2);
  });

  it("prompts before closing dirty tabs and supports cancel, discard, and save", async () => {
    readWorkspaceFile.mockResolvedValue({
      kind: "text",
      content: "draft\n",
      size: 6,
      mtimeMs: 10,
    });
    const { result } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: makeWorkspace() },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.openInFilesView("src/draft.ts");
    });
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));

    act(() => {
      result.current.workspaceFiles.editFile("draft changed\n");
    });
    act(() => {
      result.current.workspaceFiles.closeTab("src/draft.ts");
    });
    expect(result.current.workspaceFiles.dirtyClosePrompt?.path).toBe("src/draft.ts");

    act(() => {
      result.current.workspaceFiles.cancelDirtyTabClose();
    });
    expect(result.current.workspaceFiles.dirtyClosePrompt).toBeNull();
    expect(result.current.workspaceFiles.tabs).toHaveLength(1);

    act(() => {
      result.current.workspaceFiles.closeTab("src/draft.ts");
    });
    act(() => {
      result.current.workspaceFiles.discardDirtyTabAndClose();
    });
    expect(result.current.workspaceFiles.tabs).toHaveLength(0);

    act(() => {
      result.current.openInFilesView("src/draft.ts");
    });
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    act(() => {
      result.current.workspaceFiles.editFile("saved draft\n");
    });
    expect(listChangedFiles).toHaveBeenCalledTimes(1);
    act(() => {
      result.current.workspaceFiles.closeTab("src/draft.ts");
    });
    await act(async () => {
      await result.current.workspaceFiles.saveDirtyTabAndClose();
    });

    expect(writeWorkspaceFile).toHaveBeenCalledWith(
      { kind: "workspace", id: "workspace-1" },
      "src/draft.ts",
      "saved draft\n",
      10,
    );
    expect(listChangedFiles).toHaveBeenCalledTimes(2);
    expect(result.current.workspaceFiles.tabs).toHaveLength(0);
  });

  it("keeps a dirty tab open and marks it stale when save-on-close hits the mtime guard", async () => {
    readWorkspaceFile.mockResolvedValue({
      kind: "text",
      content: "draft\n",
      size: 6,
      mtimeMs: 10,
    });
    writeWorkspaceFile.mockResolvedValueOnce({
      ok: "false",
      reason: "stale",
      currentMtimeMs: 15,
      size: 8,
    });
    const { result } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: makeWorkspace() },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.openInFilesView("src/draft.ts");
    });
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));
    act(() => {
      result.current.workspaceFiles.editFile("draft changed\n");
    });
    act(() => {
      result.current.workspaceFiles.closeTab("src/draft.ts");
    });

    await act(async () => {
      await result.current.workspaceFiles.saveDirtyTabAndClose();
    });

    expect(result.current.workspaceFiles.tabs).toHaveLength(1);
    expect(result.current.workspaceFiles.activeTabPath).toBe("src/draft.ts");
    expect(result.current.workspaceFiles.externalChange).toBe(true);
    expect(result.current.workspaceFiles.dirtyClosePrompt).toBeNull();
    expect(listChangedFiles).toHaveBeenCalledTimes(1);
  });

  it("resets open file tabs when the workspace id changes", async () => {
    readWorkspaceFile.mockResolvedValue({
      kind: "text",
      content: "one\n",
      size: 4,
      mtimeMs: 10,
    });
    const { result, rerender } = renderHook(
      ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
      {
        initialProps: { ws: makeWorkspace({ id: "workspace-1" }) },
      },
    );

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.openInFilesView("src/one.ts");
    });
    await waitFor(() => expect(result.current.workspaceFiles.tabs).toHaveLength(1));

    rerender({ ws: makeWorkspace({ id: "workspace-2" }) });

    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(2));
    expect(result.current.workspaceFiles.tabs).toHaveLength(0);
    expect(result.current.workspaceFiles.activeTabPath).toBeNull();
  });

  it.each(["poll", "dismiss"] as const)(
    "ignores a stale stat response after the workspace changes (%s)",
    async (trigger) => {
      readWorkspaceFile.mockResolvedValue({
        kind: "text",
        content: "{}\n",
        size: 3,
        mtimeMs: 10,
      });
      let resolveStat!: (value: { mtimeMs: number; size: number }) => void;
      statWorkspaceFile.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveStat = resolve;
        }),
      );

      const { result, rerender } = renderHook(
        ({ ws }: { ws: WorkspaceSummary }) => useReviewState(workspaceSource(ws)),
        { initialProps: { ws: makeWorkspace({ id: "workspace-1" }) } },
      );
      await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
      act(() => {
        result.current.openInFilesView("package.json");
      });
      await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));

      if (trigger === "poll") {
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
      } else {
        act(() => {
          result.current.workspaceFiles.dismissExternalChange();
        });
      }
      await waitFor(() => expect(statWorkspaceFile).toHaveBeenCalled());

      rerender({ ws: makeWorkspace({ id: "workspace-2" }) });
      act(() => {
        result.current.openInFilesView("package.json");
      });
      await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));

      await act(async () => {
        resolveStat({ mtimeMs: 99, size: 3 });
        await Promise.resolve();
      });

      expect(result.current.workspaceFiles.externalChange).toBe(false);
      expect(result.current.workspaceFiles.diskMtimeMs).toBe(10);
    },
  );

  it("uses the dismissed on-disk mtime as the save baseline", async () => {
    readWorkspaceFile.mockResolvedValue({
      kind: "text",
      content: "pkg\n",
      size: 4,
      mtimeMs: 10,
    });
    statWorkspaceFile.mockResolvedValue({ mtimeMs: 20, size: 4 });

    const { result } = renderHook(() => useReviewState(workspaceSource(makeWorkspace())));
    await waitFor(() => expect(listChangedFiles).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.openInFilesView("package.json");
    });
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));

    act(() => {
      result.current.workspaceFiles.dismissExternalChange();
    });
    await waitFor(() => expect(result.current.workspaceFiles.diskMtimeMs).toBe(20));

    act(() => {
      result.current.workspaceFiles.editFile("edited\n");
    });
    await act(async () => {
      await result.current.workspaceFiles.saveFile();
    });

    expect(writeWorkspaceFile).toHaveBeenCalledWith(
      { kind: "workspace", id: "workspace-1" },
      "package.json",
      "edited\n",
      20,
    );
  });

  it("exposes terminal mode for a project-backed panel when a checkout workspace is provided", () => {
    const { result } = renderHook(() =>
      useReviewState(projectSource(makeProject()), { terminalWorkspaceId: "workspace-shared" }),
    );

    expect(result.current.terminalWorkspaceId).toBe("workspace-shared");
    act(() => {
      result.current.openTerminal();
    });
    expect(result.current.layout.modes).toContain("terminal");
  });

  it("edits and saves project files from the launcher review state", async () => {
    const { result } = renderHook(() => useReviewState(projectSource(makeProject())));

    await waitFor(() => expect(result.current.filesState).toBe("ready"));
    act(() => {
      result.current.openInFilesView("src/project.ts");
    });
    await waitFor(() =>
      expect(readProjectFile).toHaveBeenCalledWith(
        { kind: "project", id: "project-1" },
        "src/project.ts",
      ),
    );
    await waitFor(() => expect(result.current.workspaceFiles.previewState).toBe("ready"));

    expect(result.current.workspaceFiles.canEdit).toBe(true);
    act(() => {
      result.current.workspaceFiles.editFile("mutated\n");
    });
    expect(result.current.workspaceFiles.buffer).toBe("mutated\n");
    expect(result.current.workspaceFiles.isDirty).toBe(true);

    await act(async () => {
      await result.current.workspaceFiles.saveFile();
    });

    expect(writeProjectFile).toHaveBeenCalledWith(
      { kind: "project", id: "project-1" },
      "src/project.ts",
      "mutated\n",
      10,
    );
    expect(result.current.workspaceFiles.isDirty).toBe(false);
  });

  it("keeps an open Files panel open across a project switch", async () => {
    // Picking another project from the palette while browsing files must
    // re-target the view in place, not dump the user back to the launcher.
    const { result, rerender } = renderHook(
      ({ source }: { source: ReviewSource }) => useReviewState(source),
      {
        initialProps: { source: projectSource(makeProject()) },
      },
    );

    act(() => {
      result.current.openPanelInFilesMode();
    });
    expect(result.current.isPanelOpen).toBe(true);
    expect(result.current.mode).toBe("files");

    await waitFor(() => expect(result.current.workspaceFiles.listState).toBe("ready"));
    let finishList!: (entries: { path: string }[]) => void;
    listWorkspaceFiles.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishList = resolve;
        }),
    );
    rerender({ source: projectSource(makeProject({ id: "project-2", name: "Other" })) });

    expect(result.current.workspaceFiles.listState).toBe("loading");
    await act(async () => {
      finishList([{ path: "other.ts" }]);
      await Promise.resolve();
    });
    expect(result.current.workspaceFiles.entries).toEqual([{ path: "other.ts" }]);
    await waitFor(() => expect(result.current.isPanelOpen).toBe(true));
    expect(result.current.mode).toBe("files");
  });

  it("still resets a closed panel's mode when the source changes", async () => {
    const { result, rerender } = renderHook(
      ({ source }: { source: ReviewSource }) => useReviewState(source),
      {
        initialProps: { source: projectSource(makeProject()) },
      },
    );

    act(() => {
      result.current.openPanelInFilesMode();
    });
    act(() => {
      result.current.closePanel();
    });

    rerender({ source: projectSource(makeProject({ id: "project-2", name: "Other" })) });
    // Each source change kicks off a fresh diff read; settle them inside act
    // so the state they set lands during the test rather than after it.
    await act(async () => {});

    expect(result.current.isPanelOpen).toBe(false);
    expect(result.current.mode).toBe("changes");
  });
});
