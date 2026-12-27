import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { demoSnapshot } from "../demoSnapshot.js";
import { DecisionInbox } from "./DecisionInbox.js";

it("keeps the pinned session's live decision ahead of a completed peer without moving focus", () => {
  const request = demoSnapshot.approvals[0];
  const waiting = demoSnapshot.sessions.find((item) => item.id === request.sessionId)!;
  const peer = {
    ...waiting,
    id: "done",
    attention: "review-ready" as const,
    state: "complete" as const,
  };
  const snapshot = {
    ...demoSnapshot,
    sessions: [peer, waiting],
    workspaces: demoSnapshot.workspaces.map((w) => ({ ...w, pinned: true })),
    approvals: [request, { ...request, id: "other" }],
  };
  const onOpen = vi.fn();
  const view = (approvals: typeof snapshot.approvals) => (
    <>
      <input aria-label="Draft" />
      <DecisionInbox snapshot={{ ...snapshot, approvals }} onOpen={onOpen} />
    </>
  );
  const { rerender } = render(view([]));
  const field = screen.getByRole("textbox");
  field.focus();
  rerender(view(snapshot.approvals));
  expect(field).toHaveFocus();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /Approval needed/ }));
  expect(onOpen).toHaveBeenCalledWith(waiting.id);
  rerender(view([{ ...request, status: "cancelled" }]));
  expect(screen.queryByText("Needs you")).toBeNull();
});
