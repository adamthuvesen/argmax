import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangedFileSummary, ReviewComparison, WorkspaceDiff } from "../../shared/types.js";
import type { ReviewIpcDispatch } from "../lib/reviewIpc.js";
import type { ReviewSourceKind } from "../lib/reviewIpc.js";
import { errorMessage } from "../../shared/error.js";
import { nextDiffContext } from "../lib/diff.js";
import type { AsyncState } from "./useReviewState.js";
import { forgetRetained, retainedReply, startRetainedRead } from "../data/retainedReads.js";

const rememberedSelections = new Map<string, string>();

interface UseReviewDiffResult {
  files: ChangedFileSummary[];
  filesState: AsyncState;
  filesError: string | null;
  selectedFilePath: string | null;
  diff: WorkspaceDiff | null;
  diffState: AsyncState;
  diffError: string | null;
  openFile: (filePath: string) => void;
  refreshChanges: () => void;
  resetForSourceChange: () => void;
  /** Ask git for more unchanged context around the open file's hunks. */
  expandDiffContext: () => void;
}

export function useReviewDiff(args: {
  sessionId?: string | null;
  sourceId: string | null;
  sourceKind: ReviewSourceKind | null;
  changedFilesKey: string | null;
  /**
   * What a list kept from an earlier mount must match to be shown on a chat
   * switch without a read. Null keeps nothing: a source with no change signal.
   */
  retainFreshness: string | null;
  comparison: ReviewComparison;
  dispatch: ReviewIpcDispatch | null;
  enabled?: boolean;
  preloadFirstFile?: boolean;
  autoSelectFirstFile: boolean;
  onOpenChanges: () => void;
}): UseReviewDiffResult {
  const {
    sourceId,
    sourceKind,
    changedFilesKey,
    retainFreshness,
    comparison,
    dispatch,
    enabled = true,
    preloadFirstFile = false,
    autoSelectFirstFile,
    onOpenChanges,
  } = args;

  // A remount restores only a preference. Always validate against this
  // source’s own changed-file list before requesting any contents.
  const selectionKey =
    args.sessionId && sourceId
      ? JSON.stringify([args.sessionId, sourceKind, sourceId, comparison])
      : null;
  const [files, setFiles] = useState<ChangedFileSummary[]>([]);
  const [filesState, setFilesState] = useState<AsyncState>("idle");
  const [filesError, setFilesError] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null);
  const [diffState, setDiffState] = useState<AsyncState>("idle");
  const [diffError, setDiffError] = useState<string | null>(null);
  const [actionRevision, setActionRevision] = useState(0);
  // Which file the expanded context belongs to, so selecting a different file
  // drops back to git's default without a reset effect racing the load.
  const [expandedContext, setExpandedContext] = useState<{
    filePath: string;
    lines: number;
  } | null>(null);
  const contextLines =
    expandedContext && expandedContext.filePath === selectedFilePath ? expandedContext.lines : null;

  // Save and close can reveal Changes while the save's refresh is pending.
  // Reuse the same request across visibility changes. Object identity still
  // rejects a late reply after switching away and back to the same key.
  const fileLoadToken = useRef<{ key: string } | null>(null);
  const diffLoadToken = useRef<{ key: string } | null>(null);

  // Identifies which (source, comparison) the current list belongs to. A
  // re-fetch within the same context — the workspace's changed-files signature
  // moving as the agent edits mid-turn — keeps the list on screen rather than
  // flashing "loading", so the changed-files card doesn't flicker on every
  // refresh. Only a new source/comparison (or the first load) shows loading.
  const filesContextRef = useRef<string | null>(null);
  const loadedFilesKey = useRef<string | null>(null);
  // The shown list came from the last visit and has not been read again yet.
  const unrevalidatedKey = useRef(false);
  // Read through a ref: activity ticks on every streamed token, and the list
  // must not be read again for each one.
  const retainFreshnessRef = useRef(retainFreshness);
  retainFreshnessRef.current = retainFreshness;

  // Cache loaded diffs by file path *and* context level so re-selecting a file
  // you've already viewed is instant, and so expanding context can't be served
  // the narrower diff already stored for that path. Busted whenever the source
  // changes, the workspace's changed-files signature moves (a new key means the
  // diffs may have changed), or the comparison baseline flips (local ↔ branch
  // produce different diffs for the same path), so a hit always reflects the
  // current state.
  const diffCache = useRef(new Map<string, WorkspaceDiff>());
  useEffect(() => {
    diffCache.current.clear();
  }, [sourceId, changedFilesKey, comparison, actionRevision]);

  // Identifies which (source, comparison, file) the loaded diff belongs to. A
  // re-fetch within the same context — the changed-files signature moved as the
  // agent edited the open file mid-turn — keeps the current diff on screen
  // instead of flashing the skeleton. Only a new file/source/comparison loads.
  const diffContextRef = useRef<string | null>(null);
  const loadedDiffKey = useRef<string | null>(null);

  const resetForSourceChange = useCallback((): void => {
    setSelectedFilePath(null);
    setDiff(null);
    setDiffState("idle");
    setDiffError(null);
  }, []);

  useEffect(() => {
    if (!sourceId || !sourceKind || !dispatch || !window.argmax) {
      fileLoadToken.current = null;
      filesContextRef.current = null;
      loadedFilesKey.current = null;
      setFiles([]);
      setFilesState("idle");
      setFilesError(null);
      return;
    }

    if (!enabled) {
      fileLoadToken.current = null;
      return;
    }
    const requestKey = JSON.stringify([
      sourceKind,
      sourceId,
      comparison,
      changedFilesKey,
      actionRevision,
    ]);
    // A chat switch remounts this hook. A list kept from the last visit is
    // shown only when the workspace has not moved since that read: same
    // changed-files signature and same last activity, which a turn advances.
    // Edits made outside any turn (a terminal, an editor) are not seen until
    // the count moves. A visible list still revalidates; a closed one waits
    // until it is opened.
    const freshness = retainFreshnessRef.current;
    const retainedKey =
      freshness === null
        ? null
        : changedFilesRetainKey(sourceKind, sourceId, comparison, freshness);
    const visible = autoSelectFirstFile;
    if (fileLoadToken.current?.key === requestKey) return;
    fileLoadToken.current = null;
    if (loadedFilesKey.current === requestKey && !(visible && unrevalidatedKey.current)) return;
    if (loadedFilesKey.current !== requestKey && retainedKey !== null) {
      const kept = retainedReply<ChangedFileSummary[]>(retainedKey);
      if (kept) {
        filesContextRef.current = `${sourceKind}:${sourceId}:${comparison}`;
        loadedFilesKey.current = requestKey;
        setFiles(kept.data);
        setFilesState("ready");
        setFilesError(null);
        setSelectedFilePath((currentPath) =>
          currentPath && kept.data.some((file) => file.path === currentPath) ? currentPath : null,
        );
        unrevalidatedKey.current = !visible;
        if (!visible) return;
      }
    }
    unrevalidatedKey.current = false;
    loadedFilesKey.current = null;

    // Show "loading" only for a genuinely new source/comparison (or the first
    // load). A re-fetch within the same context keeps the current list on
    // screen (stale-while-revalidate) so the changed-files card doesn't flicker
    // through a loading state every time the agent edits a file mid-turn.
    const context = `${sourceKind}:${sourceId}:${comparison}`;
    const isNewContext = filesContextRef.current !== context;
    filesContextRef.current = context;

    setFilesError(null);
    if (isNewContext) {
      setFilesState("loading");
    } else {
      setFilesState((prev) => (prev === "ready" ? prev : "loading"));
    }
    const retainedRead =
      retainedKey === null ? null : startRetainedRead<ChangedFileSummary[]>(retainedKey);
    const token = { key: requestKey };
    fileLoadToken.current = token;
    void dispatch
      .listChangedFiles(comparison)
      .then((result) => {
        if (token !== fileLoadToken.current) {
          return;
        }
        loadedFilesKey.current = requestKey;
        const sorted = [...result].sort((left, right) => left.path.localeCompare(right.path));
        retainedRead?.keep(sorted);
        setFiles(sorted);
        setFilesState("ready");
        // Keep the open file selected if it survived the refresh. Opening the
        // Changes view selects a replacement in the effect below.
        setSelectedFilePath((currentPath) =>
          currentPath && sorted.some((file) => file.path === currentPath) ? currentPath : null,
        );
      })
      .catch((error) => {
        if (token !== fileLoadToken.current) {
          return;
        }
        setFiles([]);
        setFilesState("error");
        setFilesError(errorMessage(error) || "Could not load changed files.");
      })
      .finally(() => {
        if (fileLoadToken.current === token) fileLoadToken.current = null;
        retainedRead?.discard();
      });
    // Opening Changes retries a failed speculative load. A completed request
    // is reused above, so a successful preload never causes a second Git read.
  }, [
    enabled,
    autoSelectFirstFile,
    sourceId,
    sourceKind,
    changedFilesKey,
    comparison,
    dispatch,
    actionRevision,
  ]);

  useEffect(() => {
    setSelectedFilePath((currentPath) => {
      if (currentPath && files.some((file) => file.path === currentPath)) {
        return currentPath;
      }
      if (!autoSelectFirstFile) return null;
      const previous = selectionKey ? rememberedSelections.get(selectionKey) : undefined;
      return files.find((file) => file.path === previous)?.path ?? files[0]?.path ?? null;
    });
  }, [autoSelectFirstFile, files, selectionKey]);

  const requestedFilePath =
    selectedFilePath ?? (preloadFirstFile ? (files[0]?.path ?? null) : null);
  useEffect(() => {
    if (!sourceId || !sourceKind || !requestedFilePath || !dispatch || !window.argmax) {
      diffLoadToken.current = null;
      diffContextRef.current = null;
      loadedDiffKey.current = null;
      setDiff(null);
      setDiffState("idle");
      setDiffError(null);
      return;
    }

    if (!enabled) {
      diffLoadToken.current = null;
      return;
    }

    const requestKey = JSON.stringify([
      sourceKind,
      sourceId,
      comparison,
      changedFilesKey,
      actionRevision,
      requestedFilePath,
      contextLines,
    ]);
    if (diffLoadToken.current?.key === requestKey) return;
    diffLoadToken.current = null;
    if (loadedDiffKey.current === requestKey) return;
    loadedDiffKey.current = null;

    const cacheKey = `${requestedFilePath}@${contextLines ?? "default"}`;
    // The context level is deliberately absent here: widening context is a
    // revalidation of the same file, so the diff being read stays on screen
    // until the wider one lands instead of blinking through the skeleton.
    const context = `${sourceKind}:${sourceId}:${comparison}:${requestedFilePath}`;
    const isNewContext = diffContextRef.current !== context;
    diffContextRef.current = context;

    const cached = diffCache.current.get(cacheKey);
    if (cached) {
      loadedDiffKey.current = requestKey;
      diffCache.current.delete(cacheKey);
      diffCache.current.set(cacheKey, cached);
      setDiff(cached);
      setDiffState("ready");
      setDiffError(null);
      return;
    }

    setDiffError(null);
    // New file/source/comparison shows the skeleton. A same-file revalidation
    // (the changed-files signature moved as the agent edited the open file)
    // keeps the current diff on screen until the fresh one lands.
    if (isNewContext) {
      setDiffState("loading");
    } else {
      setDiffState((prev) => (prev === "ready" ? prev : "loading"));
    }
    const token = { key: requestKey };
    diffLoadToken.current = token;
    void dispatch
      .loadDiff(requestedFilePath, comparison, contextLines ?? undefined)
      .then((result) => {
        if (token !== diffLoadToken.current) {
          return;
        }
        // Bound closed previews without changing the current displayed diff.
        loadedDiffKey.current = requestKey;
        // UTF-16 character counts avoid serializing large source strings.
        diffCache.current.delete(cacheKey);
        if (result && result.content.length <= 4 * 1_024 * 1_024) {
          diffCache.current.set(cacheKey, result);
        }
        while (
          diffCache.current.size > 12 ||
          [...diffCache.current.values()].reduce(
            (size, entry) => size + entry.content.length * 2,
            0,
          ) >
            8 * 1_024 * 1_024
        ) {
          const oldest = diffCache.current.keys().next().value;
          if (oldest === undefined) break;
          diffCache.current.delete(oldest);
        }
        setDiff(result);
        setDiffState("ready");
      })
      .catch((error) => {
        if (token !== diffLoadToken.current) {
          return;
        }
        setDiff(null);
        setDiffState("error");
        setDiffError(errorMessage(error) || "Could not load diff.");
      })
      .finally(() => {
        if (diffLoadToken.current === token) diffLoadToken.current = null;
      });
  }, [
    enabled,
    autoSelectFirstFile,
    sourceId,
    sourceKind,
    requestedFilePath,
    changedFilesKey,
    comparison,
    contextLines,
    dispatch,
    actionRevision,
  ]);

  const openFile = useCallback(
    (filePath: string): void => {
      if (selectionKey) {
        rememberedSelections.delete(selectionKey);
        rememberedSelections.set(selectionKey, filePath);
        if (rememberedSelections.size > 100) {
          const oldest = rememberedSelections.keys().next().value;
          if (oldest) rememberedSelections.delete(oldest);
        }
      }
      setSelectedFilePath(filePath);
      onOpenChanges();
    },
    [onOpenChanges, selectionKey],
  );

  const refreshChanges = useCallback((): void => {
    if (sourceKind && sourceId) {
      const prefix = changedFilesRetainPrefix(sourceKind, sourceId);
      forgetRetained((key) => key.startsWith(prefix));
    }
    setActionRevision((value) => value + 1);
  }, [sourceKind, sourceId]);

  const expandDiffContext = useCallback((): void => {
    setExpandedContext((current) => {
      if (!selectedFilePath) return current;
      const currentLines = current?.filePath === selectedFilePath ? current.lines : null;
      const next = nextDiffContext(currentLines);
      return next === null ? current : { filePath: selectedFilePath, lines: next };
    });
  }, [selectedFilePath]);

  return {
    files,
    filesState,
    filesError,
    selectedFilePath,
    diff,
    diffState,
    diffError,
    openFile,
    refreshChanges,
    resetForSourceChange,
    expandDiffContext,
  };
}

function changedFilesRetainPrefix(sourceKind: ReviewSourceKind, sourceId: string): string {
  return `review.listChangedFiles\u0000${sourceKind}\u0000${sourceId}\u0000`;
}

function changedFilesRetainKey(
  sourceKind: ReviewSourceKind,
  sourceId: string,
  comparison: ReviewComparison,
  freshness: string,
): string {
  return `${changedFilesRetainPrefix(sourceKind, sourceId)}${comparison}\u0000${freshness}`;
}
