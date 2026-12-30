import { useLayoutEffect, useState } from "react";

/** A wording holds this long before the next one may take its place. */
export const CLAUSE_DWELL_MS = 800;

/** Keep one deadline per visible wording. Compact paces the receipt,
 * while the more detailed views can hold a whole kind of work. An empty
 * key means there is no receipt yet, so the first one never waits. */
export function usePacedHeadline(
  headline: string,
  kindKey: string,
  running: boolean,
  dwellMs = CLAUSE_DWELL_MS,
): { shown: string; previous: string } {
  const [frame, setFrame] = useState(() => ({
    shown: headline,
    previous: headline,
    kindKey,
    shownAt: performance.now(),
  }));
  useLayoutEffect(() => {
    if (kindKey === frame.kindKey && (running || headline === frame.shown)) return;
    const commit = (): void => {
      setFrame({ shown: headline, previous: frame.shown, kindKey, shownAt: performance.now() });
    };
    // Reschedule against the original deadline. A continuous stream can't
    // starve the receipt, and reverting to the visible text cancels the queue.
    const remaining = dwellMs - (performance.now() - frame.shownAt);
    if (!running || !frame.kindKey || remaining <= 0) {
      commit();
      return;
    }
    const timer = window.setTimeout(commit, remaining);
    return () => window.clearTimeout(timer);
  }, [frame, headline, kindKey, running, dwellMs]);
  return frame;
}

/** The clauses of a headline, as `summarizeToolGroup` joins them. */
export function headlineClauses(headline: string): string[] {
  return headline.split(", ").filter(Boolean);
}
