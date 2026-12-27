import { ShieldQuestion } from "lucide-react";
import { useMemo, type JSX } from "react";
import type { DashboardSnapshot } from "../../shared/types.js";
import { PROVIDER_DISPLAY_NAMES } from "../../shared/providerModels.js";

// A pin or a cleared Priority group changes placement, never a live request.
// Route by session ID even if two conversations share a workspace.
export function DecisionInbox({
  snapshot,
  onOpen,
}: {
  snapshot: DashboardSnapshot;
  onOpen: (sessionId: string) => void;
}): JSX.Element | null {
  const { approvals, sessions, workspaces } = snapshot;
  const rows = useMemo(() => {
    const waiting = new Map(
      approvals.filter((item) => item.status === "pending").map((item) => [item.sessionId, item]),
    );
    const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
    return sessions
      .flatMap((session) => {
        const request = waiting.get(session.id);
        const workspace = byId.get(session.workspaceId);
        if (!request || !workspace) return [];
        return [{ request, workspace }];
      })
      .sort((a, b) => a.request.createdAt.localeCompare(b.request.createdAt));
  }, [approvals, sessions, workspaces]);
  if (!rows.length) return null;
  return (
    <section className="decision-inbox" aria-label="Chats needing approval">
      <div className="decision-heading">
        Needs you <span>{rows.length}</span>
      </div>
      {rows.map(({ request, workspace }) => (
        <button
          type="button"
          className="decision-entry"
          key={request.sessionId}
          onClick={() => onOpen(request.sessionId)}
        >
          <ShieldQuestion size={16} aria-hidden="true" />
          <span>
            <strong>{workspace.taskLabel}</strong>
            <span>{PROVIDER_DISPLAY_NAMES[request.provider]} · Approval needed</span>
          </span>
        </button>
      ))}
    </section>
  );
}
