import uFuzzy from "@leeoniya/ufuzzy";
import type { LucideIcon } from "lucide-react";

export type PaletteGroup =
  | "Actions"
  | "Sessions"
  | "Projects"
  | "Files"
  | "Messages"
  | "Contents"
  | "Settings"
  /** Display-only: the empty palette's picks for right now. No item lives here. */
  | "Suggested";

export interface PaletteItem {
  id: string;
  label: string;
  /** Secondary text shown inline after the label — a file's directory, an action's blurb. */
  subtitle?: string;
  /**
   * Trailing text pinned to the row's right edge — the project a session belongs
   * to. Rows carry either this or a subtitle, never both.
   */
  meta?: string;
  group: PaletteGroup;
  /**
   * Per-item glyph. Actions each carry their own (New Session → Plus, etc.);
   * homogeneous groups (Projects, Sessions, Files) fall back to a group icon
   * so a row's type stays legible once results interleave and headers scroll off.
   */
  icon?: LucideIcon;
  /**
   * Leave the palette open after `run` — for stepwise commands (larger /
   * smaller text) the user repeats while watching the app behind the dialog.
   */
  keepOpen?: boolean;
  /**
   * Words a user might type for this row that its label does not say —
   * "shell" for Toggle terminal. Matched, never shown.
   */
  keywords?: string[];
  /** Display form of the row's keyboard shortcut (`⌘J`), drawn at the right edge. */
  shortcut?: string;
  /**
   * Timely rather than habitual: a chat waiting on the user, Stop while a turn
   * runs. Leads the empty palette's Suggested group and edges ahead on ties.
   */
  suggest?: boolean;
  run: () => void;
}

/**
 * What the focused chat or launcher tells the palette about itself: whose
 * files to list, where a picked file opens, and its live state.
 */
export interface PaletteSurfaceContext {
  source: { kind: "workspace" | "project" | "projectFolder"; id: string };
  onPick: (path: string) => void;
  /**
   * Read when the palette opens. A getter rather than values, so panel state
   * changing under a chat never re-registers the surface or re-renders App.
   */
  readLive: () => PaletteSurfaceLive;
}

export interface PaletteSurfaceLive {
  /** The files or changes view is showing in the right sidebar. */
  filesVisible: boolean;
  changedPaths: string[];
  /** Rows only this surface can run: its panel toggles, commit. */
  actions: PaletteItem[];
}

export interface PaletteHit {
  item: PaletteItem;
  labelRanges: number[] | null;
  subtitleRanges: number[] | null;
  matchRank?: number;
}

/** Lower is better. Fuzzy order breaks ties, preserving recency for equal hits. */
export function searchMatchRank(text: string, rawQuery: string): number {
  return rankForQuery(rawQuery)(text);
}

const wordSeparator = /[\s/\\._-]+/u;

// A broad prefix can match thousands of files. Normalize the query once and
// check word boundaries at the literal matches instead of splitting every path.
function rankForQuery(rawQuery: string): (text: string) => number {
  const query = rawQuery.toLocaleLowerCase().trim();
  const terms = query.split(/\s+/u);
  const singleWord = !wordSeparator.test(query);
  return (text) => {
    const value = text.toLocaleLowerCase().trim();
    if (value === query) return 0;
    if (value.startsWith(query)) return 1;
    if (terms.length > 1) {
      const words = value.split(wordSeparator);
      if (terms.every((term) => words.some((word) => word.startsWith(term)))) return 3;
      return value.includes(query) ? 4 : 5;
    }

    let index = value.indexOf(query);
    if (index < 0) return 5;
    // A separator inside a single term (e.g. "src/") rules out a word match.
    if (!singleWord) return 4;
    let rank = 4;
    while (index >= 0) {
      const end = index + query.length;
      if (wordSeparator.test(value.charAt(index - 1))) {
        if (end === value.length || wordSeparator.test(value.charAt(end))) return 2;
        rank = 3; // A later whole word still wins over this prefix.
      }
      index = value.indexOf(query, end);
    }
    return rank;
  };
}

// Single-error typo tolerance (one substitution/transposition/insertion/deletion
// per term), strict left boundary so "dash" matches "dashboard" but not the
// "dash" inside "redashed". No right boundary: with one, uFuzzy's ranking pass
// silently drops every hit whose term stops mid-word, so "us", "sett" and
// "term" found nothing until the whole word was typed.
const fuzzy = new uFuzzy({
  intraMode: 1,
  intraIns: 1,
  intraSub: 1,
  intraTrn: 1,
  intraDel: 1,
  interLft: 2,
  interRgt: 0,
});

// File-path matcher: same left-boundary strictness so "src" matches
// "src-tauri/src" but not the "src" inside "rsrc", *but* `interRgt: 0` so a
// prefix like "AG" still matches "AGENTS.md" — the right edge of a typed
// prefix is almost never at a non-alphanumeric character.
const filePathFuzzy = new uFuzzy({
  intraMode: 1,
  intraIns: 1,
  intraSub: 1,
  intraTrn: 1,
  intraDel: 1,
  interLft: 2,
  interRgt: 0,
});

const EMPTY_RANGES: number[] = [];

/**
 * `preferred` paths (the checkout's changed files) lead an empty query and win
 * ties against equally good matches, without outranking a better one.
 */
export function searchFilePaths(
  paths: string[],
  rawQuery: string,
  limit = 50,
  preferred?: ReadonlySet<string>,
): string[] {
  if (paths.length === 0) return [];
  const query = rawQuery.trim();
  const preference = (path: string): number => (preferred?.has(path) ? 0.5 : 0);
  if (!query) {
    if (!preferred?.size) return paths.slice(0, limit);
    return [...paths].sort((left, right) => preference(right) - preference(left)).slice(0, limit);
  }
  const [idxs, info, order] = filePathFuzzy.search(paths, query, 1, 1000);
  if (!idxs) return [];
  const ranked = info && order?.length ? order.map((index) => info.idx[index]) : idxs;
  const pathQuery = /[/\\]/u.test(query);
  const rank = rankForQuery(query);
  return ranked
    .map((index) => {
      const path = paths[index];
      if (pathQuery) return { path, rank: rank(path) - preference(path) };
      const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
      const nameRank = rank(name);
      return { path, rank: (nameRank < 5 ? nameRank : 6 + rank(path)) - preference(path) };
    })
    .sort((left, right) => left.rank - right.rank)
    .slice(0, limit)
    .map(({ path }) => path);
}

export function searchPaletteItems(items: PaletteItem[], rawQuery: string): PaletteHit[] {
  const query = rawQuery.trim();
  if (!query) {
    return items.map((item) => ({ item, labelRanges: null, subtitleRanges: null }));
  }
  if (items.length === 0) return [];

  const labels = items.map((item) => item.label);
  const labelHits = rankBy(items, labels, query, "label");

  const matched = new Set(labelHits.map((hit) => hit.item.id));
  // Keywords are synonyms for the label, so they rank one tier under it and
  // above anything that only matched the subtitle.
  const keyworded = items.filter((item) => item.keywords?.length && !matched.has(item.id));
  const keywordHits =
    keyworded.length > 0 ? rankBy(keyworded, keyworded.map(keywordText), query, "keywords") : [];
  for (const hit of keywordHits) matched.add(hit.item.id);
  const remaining = items.filter((item) => secondaryText(item) && !matched.has(item.id));
  const subtitleHits =
    remaining.length > 0 ? rankBy(remaining, remaining.map(secondaryText), query, "subtitle") : [];

  for (const hit of subtitleHits) matched.add(hit.item.id);
  const combinedItems = items.filter(
    (item) => (secondaryText(item) || item.keywords?.length) && !matched.has(item.id),
  );
  const combinedHits = rankBy(
    combinedItems,
    combinedItems.map((item) => `${item.label} ${secondaryText(item)} ${keywordText(item)}`),
    query,
    "label",
  );
  for (const hit of combinedHits) {
    const offset = hit.item.label.length + 1;
    const secondaryEnd = secondaryText(hit.item).length;
    const ranges = hit.labelRanges ?? [];
    hit.labelRanges = [];
    hit.subtitleRanges = [];
    for (let index = 0; index < ranges.length; index += 2) {
      const start = ranges[index];
      const end = ranges[index + 1];
      if (start < offset - 1) hit.labelRanges.push(start, Math.min(end, offset - 1));
      // Anything past the secondary text landed in the (unshown) keywords.
      if (end > offset && start - offset < secondaryEnd) {
        hit.subtitleRanges.push(Math.max(0, start - offset), Math.min(end - offset, secondaryEnd));
      }
    }
    hit.matchRank = 6 + (hit.matchRank ?? 5);
  }
  return [...labelHits, ...keywordHits, ...subtitleHits, ...combinedHits].sort(
    (left, right) => (left.matchRank ?? 5) - (right.matchRank ?? 5),
  );
}

function keywordText(item: PaletteItem): string {
  return item.keywords?.join(" ") ?? "";
}

/** The row's one piece of secondary text, wherever it renders. */
function secondaryText(item: PaletteItem): string {
  return item.meta ?? item.subtitle ?? "";
}

function rankBy(
  items: PaletteItem[],
  haystack: string[],
  needle: string,
  field: "label" | "keywords" | "subtitle",
): PaletteHit[] {
  // Tier offset per field. Keyword hits get no ranges: nothing on screen matched.
  const offset = field === "subtitle" ? 6 : field === "keywords" ? 1 : 0;
  // outOfOrder=1 lets "settings open" match "Open Settings". infoThresh=1000
  // keeps the info pass cheap on large haystacks.
  const [idxs, info, order] = fuzzy.search(haystack, needle, 1, 1000);
  if (!idxs) return [];
  const rank = rankForQuery(needle);
  if (!info || !order) {
    // Large sets and out-of-order terms can skip uFuzzy's detail pass.
    // Highlight literal terms without guessing the position of a typo match.
    const terms = needle.split(/\s+/u).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const literalTerms = new RegExp(terms.join("|"), "giu");
    return idxs
      .map((idx) => {
        const ranges = Array.from(haystack[idx].matchAll(literalTerms)).flatMap((match) => [
          match.index,
          match.index + match[0].length,
        ]);
        return {
          item: items[idx],
          labelRanges: field === "label" ? ranges : null,
          subtitleRanges: field === "subtitle" ? ranges : null,
          matchRank: rank(haystack[idx]) + offset,
        };
      })
      .sort((left, right) => left.matchRank - right.matchRank);
  }
  const hits: PaletteHit[] = [];
  for (let i = 0; i < order.length; i++) {
    const infoIdx = order[i];
    const itemIdx = info.idx[infoIdx];
    const ranges = info.ranges[infoIdx] ?? EMPTY_RANGES;
    hits.push({
      item: items[itemIdx],
      matchRank: rank(haystack[itemIdx]) + offset,
      labelRanges: field === "label" ? ranges : null,
      subtitleRanges: field === "subtitle" ? ranges : null,
    });
  }
  return hits.sort((left, right) => (left.matchRank ?? 5) - (right.matchRank ?? 5));
}

type HighlightSegment = { text: string; matched: boolean };

/**
 * Parses an FTS5 snippet string that wraps matched tokens in `<b>...</b>` (the
 * marker pair we configure in the snippet() call). Returns React-renderable
 * segments without going through `dangerouslySetInnerHTML` — the bold markers
 * are emitted by SQLite, so we trust them, but any user-content bytes between
 * markers are rendered as plain text.
 */
export function parseFtsSnippet(raw: string): HighlightSegment[] {
  if (!raw) return [];
  const segments: HighlightSegment[] = [];
  const pattern = /<b>(.*?)<\/b>/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    if (match.index > cursor) {
      segments.push({ text: raw.slice(cursor, match.index), matched: false });
    }
    if (match[1].length > 0) {
      segments.push({ text: match[1], matched: true });
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < raw.length) {
    segments.push({ text: raw.slice(cursor), matched: false });
  }
  return segments;
}

/**
 * Splits a string into matched / unmatched segments using uFuzzy's range
 * output. Returns a list of segments the caller can render — keeps the
 * highlight pipeline free of `dangerouslySetInnerHTML`.
 */
export function highlightSegments(text: string, ranges: number[] | null): HighlightSegment[] {
  if (!ranges || ranges.length === 0) return [{ text, matched: false }];
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i += 2) {
    const start = ranges[i];
    const end = ranges[i + 1];
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), matched: false });
    }
    if (end > start) {
      segments.push({ text: text.slice(start, end), matched: true });
    }
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matched: false });
  }
  return segments;
}
