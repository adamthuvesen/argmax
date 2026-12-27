import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceFilePreview } from "../../shared/types.js";
import { BoundedMap } from "../../shared/boundedSet.js";
import {
  isExternalFilePath,
  type ReviewIpcDispatch,
  type ReviewSourceKind,
} from "../lib/reviewIpc.js";
import { errorMessage } from "../../shared/error.js";
import { showErrorToast } from "../state/toast.js";
import type {
  AsyncState,
  ReviewPanelMode,
  WorkspaceFileDirtyClosePrompt,
  WorkspaceFileSaveState,
  WorkspaceFileTab,
  WorkspaceFilesState,
} from "./useReviewState.js";

interface WorkspaceFileTabState {
  path: string;
  preview: WorkspaceFilePreview | null;
  previewState: AsyncState;
  previewError: string | null;
  buffer: string | null;
  original: string | null;
  diskMtimeMs: number | null;
  externalChange: boolean;
  saveState: WorkspaceFileSaveState;
  saveError: string | null;
}

type SaveOutcome = "saved" | "stale" | "aborted" | "error";

// A text preview may hold up to 1 MiB. Closed tabs are only a convenience
// cache, so keep a small recent window rather than retaining every file viewed
// for the lifetime of a pane.
const CLOSED_FILE_CACHE_LIMIT = 12;

type TextWorkspaceFilePreview = Extract<WorkspaceFilePreview, { kind: "text" }>;

interface DirtyFileBuffer {
  buffer: string;
  original: string | null;
  diskMtimeMs: number | null;
  preview: TextWorkspaceFilePreview;
}

interface BufferedFilesSnapshot extends StoredOpenFiles {
  dirtyBuffers: Map<string, DirtyFileBuffer>;
}

// Buffers can be as large as 1 MiB each. Keep unsaved contents in memory
// rather than writing them to localStorage on every keystroke; the existing
// localStorage entry still restores the lightweight tab list after restart.
// The owner and source are both part of the key so two chats on one checkout,
// or two projects with the same relative path, never share a draft.
const bufferedFilesByOwnerAndSource = new Map<string, BufferedFilesSnapshot>();

function bufferedFilesKey(
  storageKey: string | null,
  sourceKind: ReviewSourceKind | null,
  sourceId: string | null,
): string | null {
  if (!sourceKind || !sourceId) return null;
  return `${storageKey ?? "launcher"}\u0000${sourceKind}\u0000${sourceId}`;
}

function hasDirtyBuffer(tab: WorkspaceFileTabState): boolean {
  return tab.buffer !== null && tab.buffer !== tab.original;
}

function snapshotBufferedFiles(
  tabs: WorkspaceFileTabState[],
  activePath: string | null,
  pendingSavePaths: ReadonlySet<string>,
): BufferedFilesSnapshot {
  const dirtyBuffers = new Map<string, DirtyFileBuffer>();
  for (const tab of tabs) {
    const savePending = pendingSavePaths.has(tab.path);
    if (
      (!hasDirtyBuffer(tab) && !savePending) ||
      tab.buffer === null ||
      tab.preview?.kind !== "text"
    )
      continue;
    dirtyBuffers.set(tab.path, {
      buffer: tab.buffer,
      // A save may already be carrying different contents to disk. If the
      // user then edits back to the old original, restoring it as clean could
      // let the in-flight write silently replace their chosen text.
      original: savePending && !hasDirtyBuffer(tab) ? null : tab.original,
      diskMtimeMs: tab.diskMtimeMs,
      preview: tab.preview,
    });
  }
  return {
    paths: tabs.map((tab) => tab.path),
    activePath,
    dirtyBuffers,
  };
}

function rememberBufferedFiles(
  store: Map<string, BufferedFilesSnapshot>,
  key: string | null,
  tabs: WorkspaceFileTabState[],
  activePath: string | null,
  pendingSavePaths: ReadonlySet<string>,
): void {
  if (!key) return;
  const snapshot = snapshotBufferedFiles(tabs, activePath, pendingSavePaths);
  if (snapshot.dirtyBuffers.size === 0) {
    store.delete(key);
    return;
  }
  store.set(key, snapshot);
}

function createWorkspaceFileTab(
  path: string,
  dirtyBuffer?: DirtyFileBuffer,
): WorkspaceFileTabState {
  return {
    path,
    preview: dirtyBuffer?.preview ?? null,
    // A retained draft already has the text preview needed to render the
    // editor. The focus/mount stat check revalidates its old mtime without a
    // disk read that could hide the draft when the file was removed or became
    // binary while this chat was away.
    previewState: dirtyBuffer ? "ready" : "idle",
    previewError: null,
    buffer: dirtyBuffer?.buffer ?? null,
    original: dirtyBuffer?.original ?? null,
    diskMtimeMs: dirtyBuffer?.diskMtimeMs ?? null,
    externalChange: false,
    saveState: "idle",
    saveError: null,
  };
}

interface StoredOpenFiles {
  paths: string[];
  activePath: string | null;
}

function readStoredOpenFiles(storageKey: string | null): StoredOpenFiles {
  const empty: StoredOpenFiles = { paths: [], activePath: null };
  if (!storageKey) return empty;
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return empty;
    const { paths, activePath } = parsed as Record<string, unknown>;
    if (!Array.isArray(paths)) return empty;
    const validPaths = [
      ...new Set(paths.filter((path): path is string => typeof path === "string")),
    ];
    return {
      paths: validPaths,
      activePath:
        typeof activePath === "string" && validPaths.includes(activePath)
          ? activePath
          : (validPaths[0] ?? null),
    };
  } catch {
    return empty;
  }
}

function isWorkspaceFileTabDirty(tab: WorkspaceFileTabState | null, canEdit: boolean): boolean {
  return Boolean(canEdit && tab && !isExternalFilePath(tab.path) && hasDirtyBuffer(tab));
}

export function useFilePreview(args: {
  sourceId: string | null;
  sourceKind: ReviewSourceKind | null;
  dispatch: ReviewIpcDispatch | null;
  onSaved?: () => void;
  canEdit: boolean;
  mode: ReviewPanelMode;
  isPanelOpen: boolean;
  rootPath: string | null;
  // Where the open tabs are remembered, so a session pane that remounts on
  // navigation reopens the files it showed. Null keeps tabs in memory only.
  storageKey?: string | null;
}): WorkspaceFilesState & { resetForSourceChange: () => void } {
  const { sourceId, sourceKind, dispatch, onSaved, canEdit, mode, isPanelOpen, rootPath } = args;
  const storageKey = args.storageKey ?? null;

  const dispatchRef = useRef<ReviewIpcDispatch | null>(dispatch);
  dispatchRef.current = dispatch;

  // Launchers do not have a persistence owner. Their drafts only need to
  // survive source switches within this mounted picker, so keep that cache
  // hook-local. Session-owned buffers use the module store to survive a pane
  // unmount while navigating between chats.
  const transientBufferedFiles = useRef(new Map<string, BufferedFilesSnapshot>());
  const nextBufferedFilesStoreRef = useRef(bufferedFilesByOwnerAndSource);
  nextBufferedFilesStoreRef.current = storageKey
    ? bufferedFilesByOwnerAndSource
    : transientBufferedFiles.current;
  const activeBufferedFilesStoreRef = useRef(nextBufferedFilesStoreRef.current);
  const nextBufferedFilesKeyRef = useRef<string | null>(null);
  nextBufferedFilesKeyRef.current = bufferedFilesKey(storageKey, sourceKind, sourceId);
  const activeBufferedFilesKeyRef = useRef(nextBufferedFilesKeyRef.current);
  const pendingSavePaths = useRef(new Set<string>());

  const workspaceTabLifetimeSeq = useRef(0);
  const workspaceTabLifetimes = useRef(new Map<string, number>());

  // Restored tabs start idle and load when shown, like a freshly opened file.
  // Each needs a lifetime, or its first save would be dropped as aborted.
  const restoreTabs = (
    stored: StoredOpenFiles,
    dirtyBuffers = new Map<string, DirtyFileBuffer>(),
  ): WorkspaceFileTabState[] =>
    stored.paths.map((path) => {
      workspaceTabLifetimes.current.set(path, ++workspaceTabLifetimeSeq.current);
      return createWorkspaceFileTab(path, dirtyBuffers.get(path));
    });
  const [initialFiles] = useState<BufferedFilesSnapshot>(() => {
    const buffered = activeBufferedFilesKeyRef.current
      ? activeBufferedFilesStoreRef.current.get(activeBufferedFilesKeyRef.current)
      : undefined;
    if (buffered) return buffered;
    return { ...readStoredOpenFiles(storageKey), dirtyBuffers: new Map<string, DirtyFileBuffer>() };
  });
  const [tabs, setTabs] = useState<WorkspaceFileTabState[]>(() =>
    restoreTabs(initialFiles, initialFiles.dirtyBuffers),
  );
  const [activeTabPath, setActiveTabPath] = useState<string | null>(initialFiles.activePath);
  const [dirtyClosePath, setDirtyClosePath] = useState<string | null>(null);

  const tabPathsKey = JSON.stringify(tabs.map((tab) => tab.path));
  useEffect(() => {
    if (!storageKey) return;
    try {
      if (tabPathsKey === "[]") {
        window.localStorage.removeItem(storageKey);
      } else {
        const stored: StoredOpenFiles = {
          paths: JSON.parse(tabPathsKey) as string[],
          activePath: activeTabPath,
        };
        window.localStorage.setItem(storageKey, JSON.stringify(stored));
      }
    } catch {
      // Quota or private-mode failures are non-fatal for view state.
    }
  }, [storageKey, tabPathsKey, activeTabPath]);

  useEffect(() => {
    // `activeBufferedFilesKeyRef` intentionally trails rendered props until
    // resetForSourceChange runs. React executes this hook's effects before the
    // parent hook's source-reset effect, so old tabs cannot be filed under the
    // newly rendered source by mistake.
    rememberBufferedFiles(
      activeBufferedFilesStoreRef.current,
      activeBufferedFilesKeyRef.current,
      tabs,
      activeTabPath,
      pendingSavePaths.current,
    );
  }, [tabs, activeTabPath]);

  const workspaceReadSeq = useRef(0);
  const workspaceReadTokens = useRef(new Map<string, number>());
  const workspaceStatSeq = useRef(0);
  const workspaceStatTokens = useRef(new Map<string, number>());
  const workspaceSaveSeq = useRef(0);
  const workspaceSaveTokens = useRef(new Map<string, number>());
  const workspaceSaveQueues = useRef(new Map<string, Promise<SaveOutcome>>());
  const workspaceSaveMtimes = useRef(new Map<string, number | null>());
  const sourceGeneration = useRef(0);

  // Remembers the disk content of files whose tabs were closed, so reopening
  // one is instant instead of re-reading from disk. Seeds new tabs as `ready`;
  // the external-change poll still revalidates mtime on focus, so a file edited
  // on disk after close is flagged rather than shown stale. Cleared on source
  // change.
  const previewCache = useRef(
    new BoundedMap<
      string,
      {
        preview: WorkspaceFilePreview;
        buffer: string | null;
        original: string | null;
        diskMtimeMs: number | null;
      }
    >(CLOSED_FILE_CACHE_LIMIT),
  );

  const activeTab = tabs.find((tab) => tab.path === activeTabPath) ?? null;
  const activeFilePath = activeTab?.path;
  const activePreviewState = activeTab?.previewState;

  const listenerStateRef = useRef({
    sourceId: null as string | null,
    sourceKind: null as ReviewSourceKind | null,
    canEdit: false,
    workspaceFileTabs: [] as WorkspaceFileTabState[],
    workspaceActiveFilePath: null as string | null,
    workspaceActiveDiskMtimeMs: null as number | null,
    workspaceActiveExternalChange: false,
  });
  listenerStateRef.current = {
    sourceId,
    sourceKind,
    canEdit,
    workspaceFileTabs: tabs,
    workspaceActiveFilePath: activeTabPath,
    workspaceActiveDiskMtimeMs: activeTab?.diskMtimeMs ?? null,
    workspaceActiveExternalChange: activeTab?.externalChange ?? false,
  };

  // `workspace:stat-file` is a Rust command that takes the same DB mutex as
  // event ingestion, and `dashboard:delta` fires once per streamed chunk, so
  // the delta-driven check is throttled the way useDashboardSession throttles
  // its mid-turn status pull. The trailing timer is what keeps a write from the
  // last delta of a turn detectable without waiting for a window focus.
  const EXTERNAL_CHECK_MIN_INTERVAL_MS = 2000;
  const lastExternalCheckAtRef = useRef(0);
  const externalCheckTimerRef = useRef<number | null>(null);

  const storageKeyRef = useRef(storageKey);
  storageKeyRef.current = storageKey;

  const resetForSourceChange = useCallback((): void => {
    rememberBufferedFiles(
      activeBufferedFilesStoreRef.current,
      activeBufferedFilesKeyRef.current,
      listenerStateRef.current.workspaceFileTabs,
      listenerStateRef.current.workspaceActiveFilePath,
      pendingSavePaths.current,
    );
    sourceGeneration.current += 1;
    workspaceReadTokens.current.clear();
    workspaceStatTokens.current.clear();
    workspaceSaveTokens.current.clear();
    workspaceSaveQueues.current.clear();
    pendingSavePaths.current.clear();
    workspaceSaveMtimes.current.clear();
    workspaceTabLifetimes.current.clear();
    previewCache.current.clear();
    activeBufferedFilesStoreRef.current = nextBufferedFilesStoreRef.current;
    activeBufferedFilesKeyRef.current = nextBufferedFilesKeyRef.current;
    const buffered = activeBufferedFilesKeyRef.current
      ? activeBufferedFilesStoreRef.current.get(activeBufferedFilesKeyRef.current)
      : undefined;
    // A known source gets its own open tabs and drafts back. A source first
    // resolving for a session falls back to that pane's stored tab list, but
    // never borrows dirty contents from the previous source.
    const restored = buffered ?? {
      ...readStoredOpenFiles(storageKeyRef.current),
      dirtyBuffers: new Map<string, DirtyFileBuffer>(),
    };
    setTabs(restoreTabs(restored, restored.dirtyBuffers));
    setActiveTabPath(restored.activePath);
    setDirtyClosePath(null);
  }, []);

  const updateTab = useCallback(
    (filePath: string, update: (tab: WorkspaceFileTabState) => WorkspaceFileTabState): void => {
      setTabs((current) => current.map((tab) => (tab.path === filePath ? update(tab) : tab)));
    },
    [],
  );

  const loadFile = useCallback(
    (filePath: string): void => {
      const id = listenerStateRef.current.sourceId;
      const kind = listenerStateRef.current.sourceKind;
      if (!id || !kind || !window.argmax) return;
      const ipc = dispatchRef.current;
      if (!ipc) return;
      const token = ++workspaceReadSeq.current;
      workspaceReadTokens.current.set(filePath, token);
      workspaceStatTokens.current.delete(filePath);
      updateTab(filePath, (tab) => ({
        ...tab,
        previewState: "loading",
        previewError: null,
        externalChange: false,
      }));
      void ipc
        .readFile(filePath)
        .then((preview) => {
          if (workspaceReadTokens.current.get(filePath) !== token) return;
          workspaceStatTokens.current.delete(filePath);
          workspaceSaveMtimes.current.set(
            filePath,
            preview.kind === "text" ? preview.mtimeMs : null,
          );
          updateTab(filePath, (tab) => ({
            ...tab,
            preview,
            previewState: "ready",
            previewError: null,
            buffer: preview.kind === "text" ? preview.content : null,
            original: preview.kind === "text" ? preview.content : null,
            diskMtimeMs: preview.kind === "text" ? preview.mtimeMs : null,
            externalChange: false,
            saveState: "idle",
            saveError: null,
          }));
        })
        .catch((error) => {
          if (workspaceReadTokens.current.get(filePath) !== token) return;
          updateTab(filePath, (tab) => ({
            ...tab,
            preview: null,
            previewState: "error",
            previewError: errorMessage(error) || "Could not read file.",
            buffer: null,
            original: null,
            diskMtimeMs: null,
          }));
        });
    },
    [updateTab],
  );

  useEffect(() => {
    if (mode !== "files" || !isPanelOpen) return;
    if (!sourceId || !sourceKind || !window.argmax) return;
    if (!activeFilePath || activePreviewState !== "idle") return;
    loadFile(activeFilePath);
  }, [mode, isPanelOpen, sourceId, sourceKind, activeFilePath, activePreviewState, loadFile]);

  const openFile = useCallback((filePath: string): void => {
    setTabs((current) => {
      if (current.some((tab) => tab.path === filePath)) return current;
      workspaceTabLifetimes.current.set(filePath, ++workspaceTabLifetimeSeq.current);
      const cached = previewCache.current.get(filePath);
      const tab = cached
        ? {
            ...createWorkspaceFileTab(filePath),
            preview: cached.preview,
            previewState: "ready" as AsyncState,
            buffer: cached.buffer,
            original: cached.original,
            diskMtimeMs: cached.diskMtimeMs,
          }
        : createWorkspaceFileTab(filePath);
      return [...current, tab];
    });
    setActiveTabPath(filePath);
    setDirtyClosePath(null);
  }, []);

  const selectTab = useCallback((filePath: string): void => {
    if (!listenerStateRef.current.workspaceFileTabs.some((tab) => tab.path === filePath)) return;
    setActiveTabPath(filePath);
    setDirtyClosePath(null);
  }, []);

  const forceCloseTab = useCallback((filePath: string): void => {
    const current = listenerStateRef.current.workspaceFileTabs;
    const index = current.findIndex((tab) => tab.path === filePath);
    if (index < 0) return;
    // Remember the on-disk content so reopening this file is instant. Cache the
    // saved `original`, never a dirty buffer — by the time a tab force-closes it
    // was either saved (original updated) or discarded.
    const closing = current[index];
    if (closing && closing.previewState === "ready" && closing.preview) {
      previewCache.current.set(filePath, {
        preview: closing.preview,
        buffer: closing.original,
        original: closing.original,
        diskMtimeMs: closing.diskMtimeMs,
      });
    }
    const remaining = current.filter((tab) => tab.path !== filePath);
    const fallbackPath = remaining[index]?.path ?? remaining[index - 1]?.path ?? null;
    setTabs(remaining);
    setActiveTabPath((activePath) => {
      if (
        activePath &&
        activePath !== filePath &&
        remaining.some((tab) => tab.path === activePath)
      ) {
        return activePath;
      }
      return fallbackPath;
    });
    setDirtyClosePath((promptPath) => (promptPath === filePath ? null : promptPath));
    workspaceReadTokens.current.delete(filePath);
    workspaceStatTokens.current.delete(filePath);
    workspaceSaveTokens.current.delete(filePath);
    workspaceSaveQueues.current.delete(filePath);
    pendingSavePaths.current.delete(filePath);
    workspaceSaveMtimes.current.delete(filePath);
    workspaceTabLifetimes.current.delete(filePath);
  }, []);

  const closeTab = useCallback(
    (filePath: string): void => {
      const tab =
        listenerStateRef.current.workspaceFileTabs.find(
          (candidate) => candidate.path === filePath,
        ) ?? null;
      if (!tab) return;
      if (isWorkspaceFileTabDirty(tab, listenerStateRef.current.canEdit)) {
        setActiveTabPath(filePath);
        setDirtyClosePath(filePath);
        return;
      }
      forceCloseTab(filePath);
    },
    [forceCloseTab],
  );

  const editFile = useCallback(
    (content: string): void => {
      if (!listenerStateRef.current.canEdit) return;
      const filePath = listenerStateRef.current.workspaceActiveFilePath;
      if (!filePath || isExternalFilePath(filePath)) return;
      updateTab(filePath, (tab) => ({
        ...tab,
        buffer: content,
        saveError: null,
        saveState: "idle",
      }));
    },
    [updateTab],
  );

  const reloadFile = useCallback((): void => {
    const filePath = listenerStateRef.current.workspaceActiveFilePath;
    if (!filePath) return;
    loadFile(filePath);
  }, [loadFile]);

  const dismissExternalChange = useCallback((): void => {
    const id = listenerStateRef.current.sourceId;
    const kind = listenerStateRef.current.sourceKind;
    const filePath = listenerStateRef.current.workspaceActiveFilePath;
    if (!id || !kind || !filePath) return;
    const ipc = dispatchRef.current;
    const token = ++workspaceStatSeq.current;
    workspaceStatTokens.current.set(filePath, token);
    const statPromise = ipc?.statFile(filePath);
    if (!statPromise) {
      updateTab(filePath, (tab) => ({ ...tab, externalChange: false }));
      return;
    }
    void statPromise
      .then((latest) => {
        if (workspaceStatTokens.current.get(filePath) !== token) return;
        workspaceSaveMtimes.current.set(filePath, latest.mtimeMs);
        updateTab(filePath, (tab) => ({
          ...tab,
          diskMtimeMs: latest.mtimeMs,
          externalChange: false,
        }));
      })
      .catch(() => {
        if (workspaceStatTokens.current.get(filePath) !== token) return;
        updateTab(filePath, (tab) => ({ ...tab, externalChange: false }));
      });
  }, [updateTab]);

  const saveFilePathNow = useCallback(
    async (
      filePath: string,
      generation: number,
      tabLifetime: number,
      contentToSave: string,
    ): Promise<SaveOutcome> => {
      if (
        sourceGeneration.current !== generation ||
        workspaceTabLifetimes.current.get(filePath) !== tabLifetime
      )
        return "aborted";
      const id = listenerStateRef.current.sourceId;
      const kind = listenerStateRef.current.sourceKind;
      const tab =
        listenerStateRef.current.workspaceFileTabs.find(
          (candidate) => candidate.path === filePath,
        ) ?? null;
      if (
        !id ||
        !kind ||
        !tab ||
        !listenerStateRef.current.canEdit ||
        isExternalFilePath(filePath)
      ) {
        return "aborted";
      }
      const token = ++workspaceSaveSeq.current;
      workspaceSaveTokens.current.set(filePath, token);
      workspaceStatTokens.current.delete(filePath);
      updateTab(filePath, (current) => ({
        ...current,
        saveState: "saving",
        saveError: null,
      }));
      try {
        const ipc = dispatchRef.current;
        const expectedMtimeMs = workspaceSaveMtimes.current.get(filePath) ?? tab.diskMtimeMs;
        const writePromise = ipc?.writeFile(filePath, contentToSave, expectedMtimeMs);
        if (!writePromise) {
          updateTab(filePath, (current) => ({ ...current, saveState: "idle" }));
          return "saved";
        }
        const result = await writePromise;
        // An acknowledged write can change the diff without changing the file
        // count, even if the tab closed while the write was in flight.
        if (result.ok === "true" && sourceGeneration.current === generation) onSaved?.();
        if (
          sourceGeneration.current !== generation ||
          workspaceTabLifetimes.current.get(filePath) !== tabLifetime ||
          workspaceSaveTokens.current.get(filePath) !== token
        )
          return "aborted";
        if (result.ok === "false") {
          updateTab(filePath, (current) => ({
            ...current,
            saveState: "idle",
            externalChange: true,
          }));
          return "stale";
        }
        workspaceSaveMtimes.current.set(filePath, result.mtimeMs);
        workspaceStatTokens.current.delete(filePath);
        updateTab(filePath, (current) => ({
          ...current,
          original: contentToSave,
          diskMtimeMs: result.mtimeMs,
          saveState: "idle",
          saveError: null,
          externalChange: false,
        }));
        return "saved";
      } catch (error) {
        if (
          sourceGeneration.current !== generation ||
          workspaceTabLifetimes.current.get(filePath) !== tabLifetime ||
          workspaceSaveTokens.current.get(filePath) !== token
        )
          return "aborted";
        const message = errorMessage(error) || "Could not save file.";
        updateTab(filePath, (current) => ({
          ...current,
          saveState: "error",
          saveError: message,
        }));
        showErrorToast(message);
        return "error";
      }
    },
    [onSaved, updateTab],
  );

  const saveFilePath = useCallback(
    async (filePath: string): Promise<SaveOutcome> => {
      const generation = sourceGeneration.current;
      const tab =
        listenerStateRef.current.workspaceFileTabs.find(
          (candidate) => candidate.path === filePath,
        ) ?? null;
      if (!tab || tab.buffer === null || tab.buffer === tab.original) return "saved";
      const tabLifetime = workspaceTabLifetimes.current.get(filePath);
      if (tabLifetime === undefined) return "aborted";
      // Capture the requested buffer now, then serialize its IPC call behind
      // earlier saves. Looking it up only when the queue runs would let a
      // later keystroke silently replace the payload of this save request.
      const contentToSave = tab.buffer;
      const previous =
        workspaceSaveQueues.current.get(filePath) ?? Promise.resolve<SaveOutcome>("saved");
      const queued = previous
        .catch(() => "error" as const)
        .then(() => saveFilePathNow(filePath, generation, tabLifetime, contentToSave));
      workspaceSaveQueues.current.set(filePath, queued);
      pendingSavePaths.current.add(filePath);
      void queued.finally(() => {
        if (workspaceSaveQueues.current.get(filePath) === queued) {
          workspaceSaveQueues.current.delete(filePath);
          pendingSavePaths.current.delete(filePath);
        }
      });
      return queued;
    },
    [saveFilePathNow],
  );

  const saveFile = useCallback(async (): Promise<void> => {
    const filePath = listenerStateRef.current.workspaceActiveFilePath;
    if (!filePath) return;
    await saveFilePath(filePath);
  }, [saveFilePath]);

  const saveDirtyTabAndClose = useCallback(async (): Promise<void> => {
    const filePath = dirtyClosePath;
    if (!filePath) return;
    setActiveTabPath(filePath);
    const outcome = await saveFilePath(filePath);
    if (outcome === "saved") {
      forceCloseTab(filePath);
      return;
    }
    // A write error keeps the prompt open so a failed save cannot read as a
    // successful close. A stale file hands the conflict to the on-disk banner
    // instead, since the prompt would only compete with it.
    if (outcome !== "error") setDirtyClosePath(null);
  }, [forceCloseTab, saveFilePath, dirtyClosePath]);

  const discardDirtyTabAndClose = useCallback((): void => {
    const filePath = dirtyClosePath;
    if (!filePath) return;
    forceCloseTab(filePath);
  }, [forceCloseTab, dirtyClosePath]);

  const cancelDirtyTabClose = useCallback((): void => {
    setDirtyClosePath(null);
  }, []);

  const checkActiveFileExternalChange = useCallback((): void => {
    const id = listenerStateRef.current.sourceId;
    const kind = listenerStateRef.current.sourceKind;
    const filePath = listenerStateRef.current.workspaceActiveFilePath;
    const baseline = listenerStateRef.current.workspaceActiveDiskMtimeMs;
    if (!id || !kind || !filePath || baseline === null) return;
    // The banner is already up and the baseline only advances on reload, save,
    // or dismiss — another stat can learn nothing, and every resolved stat
    // re-allocates the tab array and re-renders the pane.
    if (listenerStateRef.current.workspaceActiveExternalChange) return;
    const ipc = dispatchRef.current;
    const token = ++workspaceStatSeq.current;
    workspaceStatTokens.current.set(filePath, token);
    const statPromise = ipc?.statFile(filePath);
    if (!statPromise) return;
    void statPromise
      .then((latest) => {
        if (workspaceStatTokens.current.get(filePath) !== token) return;
        if (latest.mtimeMs > baseline) {
          updateTab(filePath, (tab) => ({ ...tab, externalChange: true }));
        }
      })
      .catch(() => {
        // Stat failures during polling are non-fatal — the next save will
        // surface a real error if the file is genuinely gone.
      });
  }, [updateTab]);

  useEffect(() => {
    if (mode !== "files" || !canEdit || !isPanelOpen) return;
    const runCheck = (): void => {
      lastExternalCheckAtRef.current = Date.now();
      checkActiveFileExternalChange();
    };
    window.addEventListener("focus", runCheck);
    const offDelta = window.argmax?.dashboard?.onDelta?.(() => {
      if (externalCheckTimerRef.current !== null) return;
      const elapsed = Date.now() - lastExternalCheckAtRef.current;
      if (elapsed >= EXTERNAL_CHECK_MIN_INTERVAL_MS) {
        runCheck();
        return;
      }
      externalCheckTimerRef.current = window.setTimeout(() => {
        externalCheckTimerRef.current = null;
        runCheck();
      }, EXTERNAL_CHECK_MIN_INTERVAL_MS - elapsed);
    });
    return () => {
      window.removeEventListener("focus", runCheck);
      offDelta?.();
      if (externalCheckTimerRef.current !== null) {
        window.clearTimeout(externalCheckTimerRef.current);
        externalCheckTimerRef.current = null;
      }
    };
  }, [mode, canEdit, isPanelOpen, checkActiveFileExternalChange]);

  // Also revalidates on reopen, so a file edited on disk while the panel was
  // closed is flagged instead of shown stale.
  useEffect(() => {
    if (mode !== "files" || !canEdit || !isPanelOpen) return;
    lastExternalCheckAtRef.current = Date.now();
    checkActiveFileExternalChange();
  }, [mode, canEdit, isPanelOpen, activeTabPath, checkActiveFileExternalChange]);

  const tabSummaries: WorkspaceFileTab[] = tabs.map((tab) => ({
    path: tab.path,
    isDirty: isWorkspaceFileTabDirty(tab, canEdit),
    saveState: tab.saveState,
    externalChange: tab.externalChange,
  }));

  const dirtyCloseTab =
    dirtyClosePath !== null ? (tabs.find((tab) => tab.path === dirtyClosePath) ?? null) : null;
  const dirtyClosePrompt: WorkspaceFileDirtyClosePrompt | null =
    dirtyCloseTab && isWorkspaceFileTabDirty(dirtyCloseTab, canEdit)
      ? { path: dirtyCloseTab.path, saveError: dirtyCloseTab.saveError }
      : null;

  return {
    entries: [],
    listState: "idle",
    listError: null,
    // This standalone shape has no file listing of its own to re-fetch.
    refreshList: () => undefined,
    tabs: tabSummaries,
    activeTabPath: activeTab?.path ?? null,
    selectedPath: activeTab?.path ?? null,
    rootPath,
    preview: activeTab?.preview ?? null,
    previewState: activeTab?.previewState ?? "idle",
    previewError: activeTab?.previewError ?? null,
    openFile,
    selectTab,
    closeTab,
    dirtyClosePrompt,
    saveDirtyTabAndClose,
    discardDirtyTabAndClose,
    cancelDirtyTabClose,
    buffer: activeTab?.buffer ?? null,
    isDirty: isWorkspaceFileTabDirty(activeTab, canEdit),
    diskMtimeMs: activeTab?.diskMtimeMs ?? null,
    externalChange: activeTab?.externalChange ?? false,
    saveState: activeTab?.saveState ?? "idle",
    saveError: activeTab?.saveError ?? null,
    canEdit: canEdit && !isExternalFilePath(activeTab?.path ?? ""),
    editFile,
    saveFile,
    reloadFile,
    dismissExternalChange,
    resetForSourceChange,
  };
}
