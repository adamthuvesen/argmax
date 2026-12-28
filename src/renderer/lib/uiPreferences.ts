import { createContext, useCallback, useState } from "react";

export const SIDEBAR_CLAUDE_ARTIFACTS_KEY = "argmax.sidebar.claudeArtifacts.visible";
export const SIDEBAR_ARCS_KEY = "argmax.sidebar.arcs.visible";
export const SIDEBAR_TIMESTAMPS_KEY = "argmax.sidebar.timestamps.visible";
export const SIDEBAR_PRIORITY_KEY = "argmax.sidebar.priority.visible";
export const SIDEBAR_ARCHIVED_KEY = "argmax.sidebar.archived.visible";
export const SIDEBAR_COLLAPSED_KEY = "argmax.sidebar.collapsed";
export const WORKSPACE_CARD_KEY = "argmax.workspaceCard.visible";
export const CHAT_VERBOSITY_KEY = "argmax.chat.verbosity";
export const TOOL_CALLS_EXPANDED_KEY = "argmax.toolCalls.expanded";
export const TOOL_CALLS_DISPLAY_KEY = "argmax.toolCalls.display";
export const TOOL_CALL_GROUPS_EXPANDED_KEY = "argmax.toolCalls.groups.expanded";
export const TURN_CHANGES_EXPANDED_KEY = "argmax.turnChanges.expanded";
export const FAST_MODE_KEY = "argmax.fastMode.enabled";
export const COMPOSER_CONTEXT_INDICATOR_KEY = "argmax.composer.contextIndicator.enabled";
export const PR_MILESTONE_CELEBRATION_KEY = "argmax.prMilestones.celebrate";
export const RANDOM_SESSION_ICON_KEY = "argmax.sessionIcon.random.enabled";
export const DESKTOP_NOTIFICATIONS_KEY = "argmax.desktopNotifications.enabled";
export const KEEP_AWAKE_KEY = "argmax.keepAwake.enabled";
export const BROWSER_PAGE_OPEN_KEY = "argmax.browser.pageOpen";
export const GOAL_ENABLED_KEY = "argmax.goal.enabled";
export const TURN_REVERT_ENABLED_KEY = "argmax.turnRevert.enabled";
export const GOAL_MAX_TURNS_KEY = "argmax.goal.maxTurns";
export const FOLLOW_UP_DELIVERY_KEY = "argmax.followUp.delivery";
export const ESCAPE_STOPS_CHAT_KEY = "argmax.escapeStopsChat";
export const DEVELOPER_TOOLS_KEY = "argmax.developerTools.enabled";

/** What Send does while an agent is still working. */
export type FollowUpDelivery = "queue" | "steer";

function readStoredFollowUpDelivery(): FollowUpDelivery {
  if (typeof window === "undefined") return "queue";
  return window.localStorage.getItem(FOLLOW_UP_DELIVERY_KEY) === "steer" ? "steer" : "queue";
}

export function useFollowUpDeliveryPreference(): [
  FollowUpDelivery,
  (value: FollowUpDelivery) => void,
] {
  const [value, setValue] = useState<FollowUpDelivery>(readStoredFollowUpDelivery);
  const setPreference = useCallback((next: FollowUpDelivery) => {
    setValue(next);
    try {
      window.localStorage.setItem(FOLLOW_UP_DELIVERY_KEY, next);
    } catch {
      // Storage failures leave the in-memory preference usable for this session.
    }
  }, []);
  return [value, setPreference];
}

/** Turn budget a goal may spend before it stops and hands back. */
export const GOAL_MAX_TURNS_MIN = 5;
export const GOAL_MAX_TURNS_MAX = 50;
export const GOAL_MAX_TURNS_DEFAULT = 20;

export const ClaudeArtifactsContext = createContext(false);

export const PrMilestoneCelebrationContext = createContext(false);

/**
 * Whether the diagnostic surfaces — the per-chat debug log and the performance
 * panel in Settings → Advanced — are offered. Off for everyone who has not
 * asked for them; a dev build starts with them on, because that is the build
 * they exist for. The native Help → Debug Log item ignores this: it is the
 * escape hatch for a user who needs the log before finding the toggle.
 */
export const DeveloperToolsContext = createContext(import.meta.env.DEV);

export function readBooleanPreference(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  const raw = window.localStorage.getItem(key);
  return raw === null ? fallback : raw === "true";
}

export function writeBooleanPreference(key: string, value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Quota or private-mode failures are non-fatal for appearance prefs.
  }
}

/**
 * Read an integer UI preference (a persisted pixel size), clamped into
 * `[min, max]`. A missing or non-numeric value returns `fallback`; a stored
 * value outside the range clamps to the nearest bound rather than resetting —
 * so a width saved under an older min/max survives instead of snapping back.
 */
export function readBoundedNumberPreference(
  key: string,
  { min, max, fallback }: { min: number; max: number; fallback: number },
): number {
  if (typeof window === "undefined") return fallback;
  const raw = window.localStorage.getItem(key);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

/** Boolean UI preference with mirrored localStorage persistence. */
export function useBooleanUiPreference(
  key: string,
  fallback: boolean,
): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => readBooleanPreference(key, fallback));
  const setPreference = useCallback(
    (next: boolean) => {
      setValue(next);
      writeBooleanPreference(key, next);
    },
    [key],
  );
  return [value, setPreference];
}

/** Bounded integer UI preference with mirrored localStorage persistence. */
export function useBoundedNumberPreference(
  key: string,
  bounds: { min: number; max: number; fallback: number },
): [number, (value: number) => void] {
  const [value, setValue] = useState(() => readBoundedNumberPreference(key, bounds));
  const { min, max } = bounds;
  const setPreference = useCallback(
    (next: number) => {
      const clamped = Math.max(min, Math.min(max, Math.round(next)));
      setValue(clamped);
      if (typeof window !== "undefined") window.localStorage.setItem(key, String(clamped));
    },
    [key, max, min],
  );
  return [value, setPreference];
}

/** How much tool-call detail the chat shows: expanded rows, collapsed group
 *  headers, or a single self-updating line per gap between replies. */
export type ToolCallsDisplay = "expanded" | "collapsed" | "single-line";

const TOOL_CALLS_DISPLAY_VALUES: readonly ToolCallsDisplay[] = [
  "expanded",
  "collapsed",
  "single-line",
];

/** Whether thoughts collapse, preview live reasoning, or stay visible in full. */
export type ThinkingDisplay = "collapsed" | "preview" | "inline";

/** 1–4 scale governing default tool calls, groups, and thinking detail. */
export type ChatVerbosity = 1 | 2 | 3 | 4;

interface ResolvedVerbosity {
  toolCallsDisplay: ToolCallsDisplay;
  toolCallGroupsExpanded: boolean;
  thinkingDisplay: ThinkingDisplay;
}

export const CHAT_VERBOSITY_LABELS: Record<ChatVerbosity, string> = {
  1: "Minimal",
  2: "Compact",
  3: "Steps",
  4: "Detailed",
};

export const CHAT_VERBOSITY_HINTS: Record<ChatVerbosity, string> = {
  1: "One activity line while working. Finished turns keep the answer. Expand Worked to inspect every step, including failed attempts.",
  2: "Follow activity between messages. Open Worked to review it after the answer arrives.",
  3: "Every step listed by name with its output closed, and a live preview of the current thought.",
  4: "Steps open with their output on the latest turn, and thoughts in full.",
};

/**
 * Each level adds one thing: Minimal drops finished work, Compact keeps one
 * summary per stretch of work, Steps lists every call by name (groups open,
 * rows closed), Detailed opens the rows. Steps is the pair the legacy
 * "collapsed calls + expanded groups" preference already migrated to.
 */
export function resolveChatVerbosity(verbosity: ChatVerbosity): ResolvedVerbosity {
  switch (verbosity) {
    case 1:
      return {
        toolCallsDisplay: "single-line",
        toolCallGroupsExpanded: false,
        thinkingDisplay: "collapsed",
      };
    case 2:
      return {
        toolCallsDisplay: "collapsed",
        toolCallGroupsExpanded: false,
        thinkingDisplay: "collapsed",
      };
    case 3:
      return {
        toolCallsDisplay: "collapsed",
        toolCallGroupsExpanded: true,
        thinkingDisplay: "preview",
      };
    case 4:
      return {
        toolCallsDisplay: "expanded",
        toolCallGroupsExpanded: true,
        thinkingDisplay: "inline",
      };
  }
}

function readChatVerbosity(): ChatVerbosity {
  if (typeof window === "undefined") return 2;
  const raw = window.localStorage.getItem(CHAT_VERBOSITY_KEY);
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    if (parsed >= 1 && parsed <= 4) return parsed as ChatVerbosity;
    if (parsed === 5) {
      try {
        window.localStorage.setItem(CHAT_VERBOSITY_KEY, "4");
      } catch {
        // A storage failure must not prevent the saved setting from resolving.
      }
      return 4;
    }
  }
  // Migrate legacy granular preferences if present
  const legacyDisplay = readToolCallsDisplay();
  if (legacyDisplay === "single-line") return 1;
  const legacyGroups = window.localStorage.getItem(TOOL_CALL_GROUPS_EXPANDED_KEY);
  if (legacyDisplay === "collapsed") return legacyGroups === "true" ? 3 : 2;
  if (legacyDisplay === "expanded") return 4;
  return 2;
}

export function useChatVerbosityPreference(): [ChatVerbosity, (value: ChatVerbosity) => void] {
  const [value, setValue] = useState<ChatVerbosity>(readChatVerbosity);
  const setPreference = useCallback((next: ChatVerbosity) => {
    setValue(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(CHAT_VERBOSITY_KEY, String(next));
      } catch {
        // Quota or private-mode failures are non-fatal for appearance prefs.
      }
    }
  }, []);
  return [value, setPreference];
}

function readToolCallsDisplay(): ToolCallsDisplay {
  if (typeof window === "undefined") return "collapsed";
  const raw = window.localStorage.getItem(TOOL_CALLS_DISPLAY_KEY);
  if (raw !== null && TOOL_CALLS_DISPLAY_VALUES.includes(raw as ToolCallsDisplay)) {
    return raw as ToolCallsDisplay;
  }
  // Migrate the pre-tri-state boolean; absent legacy value reads as the
  // "collapsed" default the boolean hook shipped with.
  return readBooleanPreference(TOOL_CALLS_EXPANDED_KEY, false) ? "expanded" : "collapsed";
}
