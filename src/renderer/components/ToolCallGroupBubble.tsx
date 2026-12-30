import { ChevronRight } from "lucide-react";
import {
  Fragment,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import {
  buildGroupRows,
  describeToolAction,
  parseMcpToolName,
  toolGroupKindKey,
  summarizeToolChangeCounts,
  summarizeToolGroup,
  type ToolCall,
  type ToolCallGroup,
} from "../lib/toolCalls.js";
import { codenameForTool } from "../lib/agentNames.js";
import type { ActivityMember } from "../lib/turnChildren.js";
import type { TranscriptFollow } from "../hooks/useConversationScroll.js";
import { useStableTailWindow } from "../hooks/useStableTailWindow.js";
import { headlineClauses, usePacedHeadline } from "../lib/pacedHeadline.js";
import { ActivityBeatContext } from "../lib/activityBeat.js";
import { ActivityStat } from "./ActivityStat.js";
import type { FileChipOpenOptions } from "./FileChip.js";
import { ToolCallRow } from "./ToolCallRow.js";
import { ToolActivityIcon } from "./ToolActivityIcon.js";
import { ShowEarlier } from "./ShowEarlier.js";
import { ServerIcon } from "./ServerIcon.js";

type ToolCallGroupBubbleProps = {
  group: ToolCallGroup;
  /** Ordered thoughts and tool runs for Compact's mixed activity disclosure. */
  activityMembers?: readonly ActivityMember[];
  /** Optional namespace so simultaneously mounted surfaces get unique ids. */
  disclosureId?: string;
  compact?: boolean;
  turnActive?: boolean;
  /** Minimal: the headline stands alone — no live caption, and the chevron
      waits for a hover. The level exists to not read the work, and naming the
      command running right now is reading it. */
  minimal?: boolean;
  defaultExpanded?: boolean;
  defaultToolsExpanded?: boolean;
  follow?: TranscriptFollow;
  workspaceCwd?: string | null;
  agentCodenames?: Map<string, string>;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
  onOpenAgent?: (tool: ToolCall) => void;
};

type UserToggle = {
  value: boolean;
  defaultExpanded?: boolean;
};

const PREVIEW_DWELL_MS = 600;
const GROUP_DETAIL_WINDOW = 16;
const GROUP_DETAIL_WINDOW_STEP = 32;
type GroupRow = ReturnType<typeof buildGroupRows>[number];

type ToolRowsWindowProps = {
  rows: readonly GroupRow[];
  follow?: TranscriptFollow;
  defaultToolsExpanded?: boolean;
  singletonDisclosure: { toolId: string; expanded: boolean } | null;
  workspaceCwd?: string | null;
  agentCodenames?: Map<string, string>;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
  onOpenAgent?: (tool: ToolCall) => void;
};

function ToolChildrenWindow({
  tools,
  follow,
  defaultToolsExpanded,
  workspaceCwd,
  onOpenFile,
  onOpenAgent,
}: Omit<ToolRowsWindowProps, "rows" | "singletonDisclosure" | "agentCodenames"> & {
  tools: readonly ToolCall[];
}): JSX.Element {
  const { visibleItems, hiddenEarlierCount, showEarlier } = useStableTailWindow(tools, {
    initialCount: GROUP_DETAIL_WINDOW,
    pageSize: GROUP_DETAIL_WINDOW_STEP,
    follow,
    getId: (tool) => tool.id,
  });
  return (
    <div className="tool-call-agent-children">
      {hiddenEarlierCount > 0 ? (
        <ShowEarlier noun="child activity" count={hiddenEarlierCount} onClick={showEarlier} />
      ) : null}
      {visibleItems.map((tool) => (
        <ToolCallRow
          key={tool.id}
          tool={tool}
          defaultExpanded={defaultToolsExpanded}
          workspaceCwd={workspaceCwd ?? null}
          onOpenFile={onOpenFile}
          onOpenAgent={onOpenAgent}
        />
      ))}
    </div>
  );
}

function ToolRowsWindow({
  rows,
  follow,
  defaultToolsExpanded,
  singletonDisclosure,
  workspaceCwd,
  agentCodenames,
  onOpenFile,
  onOpenAgent,
}: ToolRowsWindowProps): JSX.Element {
  const { visibleItems, hiddenEarlierCount, showEarlier } = useStableTailWindow(rows, {
    initialCount: GROUP_DETAIL_WINDOW,
    pageSize: GROUP_DETAIL_WINDOW_STEP,
    follow,
    getId: ({ tool }) => tool.id,
  });
  return (
    <>
      {hiddenEarlierCount > 0 ? (
        <ShowEarlier noun="tool calls" count={hiddenEarlierCount} onClick={showEarlier} />
      ) : null}
      {visibleItems.map(({ tool, children }) => (
        <div key={tool.id}>
          <ToolCallRow
            tool={tool}
            defaultExpanded={
              singletonDisclosure?.toolId === tool.id
                ? singletonDisclosure.expanded
                : defaultToolsExpanded
            }
            workspaceCwd={workspaceCwd ?? null}
            agentCodename={codenameForTool(tool, agentCodenames)}
            onOpenFile={onOpenFile}
            onOpenAgent={onOpenAgent}
          />
          {children.length > 0 ? (
            <ToolChildrenWindow
              tools={children}
              follow={follow}
              defaultToolsExpanded={defaultToolsExpanded}
              workspaceCwd={workspaceCwd}
              onOpenFile={onOpenFile}
              onOpenAgent={onOpenAgent}
            />
          ) : null}
        </div>
      ))}
    </>
  );
}

function stableDisclosureId(prefix: string, groupId: string): string {
  return `${prefix}-${groupId}`.replace(/[^a-zA-Z0-9_-]/g, "-");
}

function ToolCallGroupBubbleInner({
  group,
  activityMembers,
  disclosureId,
  compact = false,
  turnActive,
  minimal = false,
  defaultExpanded,
  defaultToolsExpanded,
  follow,
  workspaceCwd,
  agentCodenames,
  onOpenFile,
  onOpenAgent,
}: ToolCallGroupBubbleProps): JSX.Element {
  const [userToggle, setUserToggle] = useState<UserToggle | null>(null);
  const [singletonDisclosure, setSingletonDisclosure] = useState<{
    toolId: string;
    expanded: boolean;
  } | null>(null);
  const [, setPreviewRevision] = useState(0);
  const lastPreviewRef = useRef<{ toolId: string; text: string; shownAt: number } | null>(null);
  // The line holding the beat is the live one, so its tally waits: OpenCode,
  // Grok and Codex settle each call instantly, and a counted headline there
  // would tick "Ran 2…", "Ran 3…" in place while the run is still going.
  const beatToolId = useContext(ActivityBeatContext);
  const holdsBeat = useMemo(
    () => group.tools.some((tool) => tool.id === beatToolId),
    [group.tools, beatToolId],
  );
  const summary = useMemo(
    () => summarizeToolGroup(group.tools, !holdsBeat),
    [group.tools, holdsBeat],
  );
  const firstTool = group.tools[0];
  const iconServer =
    firstTool && firstTool.activity?.kind !== "computer"
      ? parseMcpToolName(firstTool.name)?.server
      : null;
  const hasActivityMembers = Boolean(activityMembers && activityMembers.length > 0);
  const activityIsLive =
    activityMembers?.some((member) => member.kind === "thought" && member.live) ?? false;
  const activityHeadline =
    group.tools.length > 0 ? summary.headline : activityIsLive ? "Thinking" : "Thought";
  const activityStatusIsRunning = activityIsLive || summary.status === "running";
  const kindKey = useMemo(() => toolGroupKindKey(group.tools), [group.tools]);
  // Quick providers can report an entire call in one frame. Pace the
  // receipt across those boundaries, never the underlying rows or failures.
  const receipt = compact || minimal;
  const canPace =
    (turnActive ?? activityStatusIsRunning) &&
    !group.tools.some((tool) => tool.status === "error" || tool.cancelled);
  const paced = usePacedHeadline(
    activityHeadline,
    firstTool && receipt ? activityHeadline : kindKey,
    canPace && (receipt || activityStatusIsRunning),
    receipt ? 450 : undefined,
  );
  // The verb leads and holds; everything after it is one clause per kind of
  // work, so only the clause that changed has to move.
  const clauses = useMemo(() => headlineClauses(paced.shown), [paced.shown]);
  const previousClauses = useMemo(() => headlineClauses(paced.previous), [paced.previous]);
  const changeCounts = useMemo(() => summarizeToolChangeCounts(group.tools), [group.tools]);
  const rows = useMemo(() => buildGroupRows(group.tools), [group.tools]);
  const firstActivityMember = activityMembers?.[0];
  const detailsId = stableDisclosureId(
    disclosureId ?? "activity-details",
    firstActivityMember?.id ?? group.id,
  );
  // Collapsed by default to match Codex. The user clicks the chevron to reveal
  // per-tool rows. defaultExpanded (from Settings) overrides. Error state colors
  // the chevron + status dot on the header without changing expansion.
  const localExpanded =
    userToggle && userToggle.defaultExpanded === defaultExpanded ? userToggle.value : null;
  const expanded = localExpanded ?? defaultExpanded ?? false;
  const toggleExpanded = (value: boolean): void => setUserToggle({ value, defaultExpanded });

  // One call in a gap renders as its own row rather than a headline over a
  // single child — except at Minimal, where the whole point is that the line
  // reports that work happened, not what ran. Without `!minimal`, a lone
  // `git status --short` was named in full at Minimal and bucketed to "Ran a
  // command" at Compact: level 1 showing more than level 2.
  const directTool =
    !hasActivityMembers && !compact && !minimal && group.tools.length === 1
      ? group.tools[0]
      : undefined;
  let runningTool: ToolCall | null = null;
  for (const tool of group.tools) {
    if (tool.status === "running") runningTool = tool;
  }
  // The caption names the call that holds the beat. A running call holds it
  // for Claude and Cursor; OpenCode, Grok and Codex report start and finish
  // together, so their call is never seen running and the caption follows the
  // beat owner instead (lib/activityBeat.ts), while that line owns the status.
  const beatTool = runningTool ?? group.tools.find((tool) => tool.id === beatToolId) ?? null;
  const beatAction = runningTool
    ? summary.currentAction
    : beatTool
      ? describeToolAction(beatTool)
      : null;
  const livePreviewToolId =
    !minimal && !directTool && !expanded && beatTool && beatAction ? beatTool.id : null;
  const livePreviewText = livePreviewToolId ? beatAction : null;
  const retainedPreview = lastPreviewRef.current;
  const previewText =
    livePreviewText ??
    (!minimal &&
    !directTool &&
    !expanded &&
    retainedPreview &&
    Date.now() - retainedPreview.shownAt < PREVIEW_DWELL_MS
      ? retainedPreview.text
      : null);

  useLayoutEffect(() => {
    if (compact || minimal || directTool || expanded || turnActive === false) {
      lastPreviewRef.current = null;
      return;
    }
    if (livePreviewToolId && livePreviewText) {
      if (
        lastPreviewRef.current?.toolId !== livePreviewToolId ||
        lastPreviewRef.current.text !== livePreviewText
      ) {
        lastPreviewRef.current = {
          toolId: livePreviewToolId,
          text: livePreviewText,
          shownAt: Date.now(),
        };
      }
      return;
    }
    const lastPreview = lastPreviewRef.current;
    if (!lastPreview) return;
    const remaining = PREVIEW_DWELL_MS - (Date.now() - lastPreview.shownAt);
    if (remaining <= 0) {
      lastPreviewRef.current = null;
      return;
    }
    const timer = window.setTimeout(() => {
      if (lastPreviewRef.current === lastPreview) {
        lastPreviewRef.current = null;
        setPreviewRevision((revision) => revision + 1);
      }
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [compact, minimal, directTool, expanded, livePreviewText, livePreviewToolId, turnActive]);

  const handleSingletonExpanded = (value: boolean): void => {
    if (!directTool) return;
    setSingletonDisclosure({ toolId: directTool.id, expanded: value });
    toggleExpanded(value);
  };

  const {
    visibleItems: visibleActivityMembers,
    hiddenEarlierCount: hiddenActivityMembers,
    showEarlier: showEarlierActivity,
  } = useStableTailWindow(activityMembers ?? [], {
    initialCount: GROUP_DETAIL_WINDOW,
    pageSize: GROUP_DETAIL_WINDOW_STEP,
    follow,
    getId: (member) => member.id,
  });
  const activityBody = hasActivityMembers ? (
    <>
      {hiddenActivityMembers > 0 ? (
        <ShowEarlier noun="activity" count={hiddenActivityMembers} onClick={showEarlierActivity} />
      ) : null}
      {visibleActivityMembers.map((member) =>
        member.kind === "thought" ? (
          <div key={member.id}>{member.node}</div>
        ) : (
          <div key={member.id}>
            <ToolRowsWindow
              rows={buildGroupRows(member.tools)}
              follow={follow}
              defaultToolsExpanded={defaultToolsExpanded}
              singletonDisclosure={singletonDisclosure}
              workspaceCwd={workspaceCwd}
              agentCodenames={agentCodenames}
              onOpenFile={onOpenFile}
              onOpenAgent={onOpenAgent}
            />
          </div>
        ),
      )}
    </>
  ) : (
    <ToolRowsWindow
      rows={rows}
      follow={follow}
      defaultToolsExpanded={defaultToolsExpanded}
      singletonDisclosure={singletonDisclosure}
      workspaceCwd={workspaceCwd}
      agentCodenames={agentCodenames}
      onOpenFile={onOpenFile}
      onOpenAgent={onOpenAgent}
    />
  );
  const activityStatus = activityStatusIsRunning ? "running" : summary.status;
  // The accessible name can describe the exact action without replacing the receipt.
  const liveAction =
    compact && runningTool && !expanded && !minimal && summary.currentAction
      ? summary.currentAction.replace(
          /^(Ran|Read|Edited|Listed|Searched|Fetched)\b/,
          (verb) =>
            ({
              Ran: "Running",
              Read: "Reading",
              Edited: "Editing",
              Listed: "Listing",
              Searched: "Searching",
              Fetched: "Fetching",
            })[verb] ?? verb,
        )
      : null;
  const failed =
    compact &&
    !/\bfailed\b/i.test(activityHeadline) &&
    group.tools.some((tool) => tool.status === "error" && !tool.cancelled);
  // A delete is a file change, not a failure; see ToolCallRow.
  const iconIsDanger =
    activityStatus === "error" ||
    firstTool?.cancelled === true ||
    summary.iconKind === "agent-stop";

  // A thought already owns its disclosure. Only tool work needs an outer one.
  if (hasActivityMembers && group.tools.length === 0) return <>{activityBody}</>;

  return (
    <div
      className="tool-call-group activity-summary-line"
      data-testid="tool-call-group"
      data-status={activityStatus}
      data-chevron={minimal ? "hover" : undefined}
      data-expanded={directTool ? undefined : expanded}
    >
      {directTool ? (
        <ToolCallRow
          tool={directTool}
          defaultExpanded={defaultToolsExpanded ?? defaultExpanded}
          expandedOverride={localExpanded ?? undefined}
          onExpandedChange={handleSingletonExpanded}
          workspaceCwd={workspaceCwd ?? null}
          agentCodename={codenameForTool(directTool, agentCodenames)}
          onOpenFile={onOpenFile}
          onOpenAgent={onOpenAgent}
        />
      ) : (
        <>
          <button
            className="tool-call-group-header"
            data-testid="tool-call-group-header"
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={`${activityHeadline}${previewText ? ": " + (liveAction ?? previewText) : ""}${failed ? " · Tool failed" : ""}`}
            aria-busy={activityStatus === "running" ? true : undefined}
            onClick={() => toggleExpanded(!expanded)}
          >
            {group.tools.length > 0 ? (
              <span className="activity-icon-slot">
                {iconServer ? (
                  <ServerIcon server={iconServer} />
                ) : (
                  <ToolActivityIcon kind={summary.iconKind ?? "tool"} danger={iconIsDanger} />
                )}
              </span>
            ) : null}
            <span
              className="tool-call-group-eyebrow activity-summary-headline"
              data-testid="tool-call-group-eyebrow"
              aria-hidden="true"
            >
              {clauses.map((clause, index) => {
                const [verb, ...tail] = index === 0 ? clause.split(" ") : [];
                const isNew =
                  canPace &&
                  previousClauses.length < clauses.length &&
                  !previousClauses.includes(clause);
                const detail = index === 0 ? tail.join(" ") : clause;
                return (
                  <Fragment key={clause}>
                    {index === 0 ? (
                      <span className="tool-call-group-eyebrow-label">{verb}</span>
                    ) : (
                      <span className="tool-call-group-eyebrow-detail">, </span>
                    )}
                    {detail ? (
                      <span
                        className="tool-call-group-eyebrow-detail"
                        data-arriving={isNew ? "true" : undefined}
                      >
                        {index === 0 ? " " : ""}
                        {detail}
                      </span>
                    ) : null}
                  </Fragment>
                );
              })}
            </span>
            {failed ? <span className="turn-tool-error">Tool failed</span> : null}
            <ChevronRight size={11} className="tool-call-row-chevron" aria-hidden="true" />
            {previewText && !compact ? (
              <span className="tool-call-group-preview" aria-hidden="true">
                {previewText}
              </span>
            ) : null}
            {/* Compact keeps confirmed edits visible through the next call. */}
            {(compact || activityStatus !== "running") && changeCounts ? (
              <span
                className="tool-call-group-stat"
                role="img"
                aria-label={`Group edits: ${changeCounts.adds} lines added, ${changeCounts.dels} lines removed`}
              >
                <ActivityStat counts={changeCounts} showFiles={false} />
              </span>
            ) : null}
          </button>
          {expanded ? (
            <div id={detailsId} className="tool-call-group-body" data-testid="tool-call-group-body">
              {activityBody}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

export const ToolCallGroupBubble = memo(ToolCallGroupBubbleInner, (prev, next) => {
  if (prev.activityMembers !== next.activityMembers) return false;
  if (prev.disclosureId !== next.disclosureId) return false;
  if (prev.turnActive !== next.turnActive) return false;
  if (prev.compact !== next.compact) return false;
  if (prev.minimal !== next.minimal) return false;
  if (prev.defaultExpanded !== next.defaultExpanded) return false;
  if (prev.defaultToolsExpanded !== next.defaultToolsExpanded) return false;
  if (prev.follow !== next.follow) return false;
  if (prev.workspaceCwd !== next.workspaceCwd) return false;
  if (prev.agentCodenames !== next.agentCodenames) return false;
  if (prev.onOpenFile !== next.onOpenFile) return false;
  if (prev.onOpenAgent !== next.onOpenAgent) return false;
  if (prev.group === next.group) return true;
  if (prev.group.id !== next.group.id) return false;
  const pt = prev.group.tools;
  const nt = next.group.tools;
  if (pt === nt) return true;
  if (pt.length !== nt.length) return false;
  for (let i = 0; i < pt.length; i++) {
    const a = pt[i];
    const b = nt[i];
    // inputPreview drives the live "current action" header while running;
    // parentToolUseId drives sub-agent row grouping. Both must be compared.
    if (
      a.id !== b.id ||
      a.status !== b.status ||
      a.completionObserved !== b.completionObserved ||
      a.completedAt !== b.completedAt ||
      a.inputPreview !== b.inputPreview ||
      a.inputFull !== b.inputFull ||
      a.output !== b.output ||
      a.error !== b.error ||
      a.parentToolUseId !== b.parentToolUseId
    ) {
      return false;
    }
  }
  return true;
});
