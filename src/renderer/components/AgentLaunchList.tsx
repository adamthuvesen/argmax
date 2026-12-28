import { ChevronRight } from "lucide-react";
import { useState, type JSX } from "react";
import { codenameForTool, fallbackCodename } from "../lib/agentNames.js";
import { emblemForCodename, type Emblem } from "../lib/agentEmblems.js";
import { agentLaunchAriaLabel, agentLaunchLabel, agentStatusLabel } from "../lib/agentLaunch.js";
import { usePacedHeadline } from "../lib/pacedHeadline.js";
import type { ToolCall } from "../lib/toolCalls.js";
import { AgentEmblem } from "./AgentEmblem.js";
import type { FileChipOpenOptions } from "./FileChip.js";
import { ToolCallDetail } from "./ToolCallDetail.js";
import { toolCallHasExpandableDetail } from "./toolCallDetailLogic.js";

/** Joins the row's parts into the one string `usePacedHeadline` paces, and
 *  splits them back out. Not `headlineClauses`' comma: a task description is
 *  free text, and "Fix the parser, again" would come back as two parts. */
const PART = "\u0000";

// Background runs have no reliable completion signal. Keep their identity
// visible without suggesting that progress is still being reported.
function AgentLaunchMark({
  status,
  emblem,
}: {
  status: ToolCall["status"];
  emblem: Emblem;
}): JSX.Element {
  return (
    <span
      className="agent-launch-mark agent-launch-emblem"
      data-testid="agent-launch-emblem"
      aria-hidden="true"
      data-launch-mark={status}
    >
      <AgentEmblem
        shape={emblem.shape}
        hue={emblem.hue}
        size={14}
        status={status === "error" ? "error" : "done"}
      />
    </span>
  );
}

type UserToggle = {
  value: boolean;
  defaultExpanded?: boolean;
};

function AgentLaunchRow({
  tool,
  agentCodename,
  defaultExpanded,
  workspaceCwd,
  onOpenFile,
  onOpenAgent,
}: {
  tool: ToolCall;
  agentCodename?: string;
  defaultExpanded?: boolean;
  workspaceCwd?: string | null;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
  onOpenAgent?: (tool: ToolCall) => void;
}): JSX.Element {
  const [userToggle, setUserToggle] = useState<UserToggle | null>(null);
  const localExpanded =
    userToggle && userToggle.defaultExpanded === defaultExpanded ? userToggle.value : null;
  const hasDetail = toolCallHasExpandableDetail(tool);
  const expanded =
    hasDetail && (localExpanded ?? (tool.status === "error" || (defaultExpanded ?? false)));
  const { title, identity } = agentLaunchLabel(tool, agentCodename);
  const action = agentLaunchAriaLabel(tool, agentCodename);
  const emblem = emblemForCodename(agentCodename ?? fallbackCodename(tool.toolUseId));
  // A launch the turn is blocked on is work the reader is waiting for, and it
  // already owns the transcript's beat — it is what keeps the Thinking cue
  // down. A backgrounded one does not vote for the beat, so it does not take
  // a pulse either.
  const liveWork = tool.status === "running" && tool.backgroundLaunch !== true;
  // One wording for the whole row, so a codename that resolves a moment after
  // the launch row appeared and a status that flips in the same beat land as a
  // single change rather than two. `kindKey` is the wording itself: unlike a
  // tool group's headline there is no count in here to hold back, every change
  // is a real one.
  const wording = [title, identity ?? "", agentStatusLabel(tool.status)].join(PART);
  const paced = usePacedHeadline(wording, wording, tool.status === "running");
  const [shownTitle, shownIdentity, shownStatus] = paced.shown.split(PART);
  const previousParts = paced.previous.split(PART);
  // Only the part that changed moves; a first render has nothing to arrive.
  const arriving = (index: number, part: string): "true" | undefined =>
    previousParts[index] !== part ? "true" : undefined;
  const toggleExpanded = (): void => {
    if (!hasDetail) return;
    setUserToggle({ value: !expanded, defaultExpanded });
  };
  // The row's click opens the run in the pane's Agents view. A surface with no
  // dock to host that view — the phone — keeps the row as a record of the
  // delegated work: same mark, name and status, nothing to press.
  const opensAgentPane = onOpenAgent !== undefined;
  const headline = (
    <>
      <span className="agent-launch-headline" data-testid="agent-launch-headline">
        <span
          key={shownTitle}
          className="agent-launch-title"
          data-testid="agent-launch-title"
          data-arriving={arriving(0, shownTitle)}
        >
          {shownTitle}
        </span>
        {shownIdentity ? (
          <span
            key={shownIdentity}
            className="agent-launch-identity"
            data-testid="agent-launch-identity"
            data-arriving={arriving(1, shownIdentity)}
          >
            {shownIdentity}
          </span>
        ) : null}
      </span>
      <span
        key={shownStatus}
        className="agent-launch-status"
        data-testid="agent-launch-status"
        data-pulse={liveWork ? "true" : undefined}
        data-arriving={arriving(2, shownStatus)}
      >
        {shownStatus}
      </span>
    </>
  );

  return (
    <div
      className="agent-launch-row agent-emblem-tint"
      data-testid="agent-launch-row"
      data-status={tool.status}
      data-hue={emblem.hue}
    >
      <div className="agent-launch-row-main">
        <AgentLaunchMark status={tool.status} emblem={emblem} />
        {opensAgentPane ? (
          <button
            type="button"
            className="agent-launch-row-button"
            aria-label={action}
            onClick={() => onOpenAgent(tool)}
          >
            {headline}
          </button>
        ) : (
          <div className="agent-launch-row-button">{headline}</div>
        )}
        {opensAgentPane && hasDetail ? (
          <button
            className="tool-call-row-disclosure"
            type="button"
            aria-expanded={expanded}
            aria-label={`Toggle details for ${action}`}
            title="Toggle details"
            onClick={toggleExpanded}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {expanded ? (
        <ToolCallDetail tool={tool} workspaceCwd={workspaceCwd ?? null} onOpenFile={onOpenFile} />
      ) : null}
    </div>
  );
}

export function AgentLaunchList({
  tools,
  defaultExpanded,
  workspaceCwd,
  agentCodenames,
  onOpenFile,
  onOpenAgent,
}: {
  tools: ToolCall[];
  defaultExpanded?: boolean;
  workspaceCwd?: string | null;
  agentCodenames?: Map<string, string>;
  onOpenFile?: (path: string, opts?: FileChipOpenOptions) => void;
  onOpenAgent?: (tool: ToolCall) => void;
}): JSX.Element {
  return (
    <div className="agent-launch-list">
      {tools.map((tool) => (
        <AgentLaunchRow
          key={tool.id}
          tool={tool}
          agentCodename={codenameForTool(tool, agentCodenames)}
          defaultExpanded={defaultExpanded}
          workspaceCwd={workspaceCwd}
          onOpenFile={onOpenFile}
          onOpenAgent={onOpenAgent}
        />
      ))}
    </div>
  );
}
