import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LINK_TARGET_KEY } from "../lib/linkTarget.js";
import { getBrowserRequest, subscribeBrowserRequest } from "../lib/browserPanel.js";
import { SessionConversationUserMessage } from "./SessionConversationTurn.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.removeItem(LINK_TARGET_KEY);
  delete (window as { argmax?: unknown }).argmax;
});

function renderMessage(message: string): void {
  render(
    <SessionConversationUserMessage
      event={{ id: "evt-1", message, createdAt: 0, payload: {} } as never}
    />,
  );
}

describe("<SessionConversationUserMessage />", () => {
  it("renders a pasted URL as a link and leaves the rest as typed", () => {
    renderMessage("Can we check https://github.com/mentimeter/revops-backoffice/pull/458 today");

    const link = screen.getByRole("link", {
      name: "https://github.com/mentimeter/revops-backoffice/pull/458",
    });
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/mentimeter/revops-backoffice/pull/458",
    );
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByRole("article")).toHaveTextContent(
      "Can we check https://github.com/mentimeter/revops-backoffice/pull/458 today",
    );
  });

  it("updates attachments when the same prompt receives a revised event", () => {
    const prompt = {
      id: "u1",
      sessionId: "s1",
      type: "user.message" as const,
      message: "Check @/tmp/report.txt",
      createdAt: "2026-01-01T00:00:00Z",
      payload: {},
    };
    const { rerender } = render(<SessionConversationUserMessage event={prompt} />);
    expect(screen.getByRole("article")).toHaveTextContent(prompt.message);

    const attachments = [{ filePath: "/tmp/report.txt", mimeType: "text/plain" }];
    rerender(<SessionConversationUserMessage event={{ ...prompt, payload: { attachments } }} />);

    expect(screen.getByLabelText("Attachments")).toHaveTextContent("report.txt");
    expect(screen.getByRole("article")).toHaveTextContent(/^Check$/);
  });

  it("folds a PR watch notice into one line that opens to the full text", () => {
    const notice =
      "PR #1666 (fix(backoffice): Separate signing): 1 new or edited feedback item.\n" +
      "New or edited feedback:\n- edited comment by vercel [bot]: [vc]: #abc\n" +
      "https://github.com/o/r/pull/1666";
    render(
      <SessionConversationUserMessage
        event={
          {
            id: "evt-1",
            message: notice,
            createdAt: 0,
            payload: {
              origin: {
                kind: "message",
                label: "PR #1666 watch",
                messageId: "pr-watch:w1:8:65b7d7c",
                sessionId: "s1",
              },
            },
          } as never
        }
      />,
    );

    expect(screen.getByText("PR #1666 · 1 new or edited feedback item")).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByText(/edited comment by vercel/)).not.toBeVisible();
  });

  it("opens a link in the system browser on a plain click", () => {
    const openPath = vi.fn(() => Promise.resolve({ ok: true as const }));
    (window as { argmax?: unknown }).argmax = { system: { openPath } };

    renderMessage("see https://menti.com/docs");
    fireEvent.click(screen.getByRole("link", { name: "https://menti.com/docs" }));

    expect(openPath).toHaveBeenCalledWith({ path: "https://menti.com/docs" });
  });

  it("opens a link in the browser pane on ⌘-click", () => {
    const requested: string[] = [];
    const stop = subscribeBrowserRequest(() => {
      const request = getBrowserRequest();
      if (request) requested.push(request.url);
    });

    renderMessage("see https://menti.com/docs");
    fireEvent.click(screen.getByRole("link", { name: "https://menti.com/docs" }), {
      metaKey: true,
    });

    expect(requested).toEqual(["https://menti.com/docs"]);
    stop();
  });

  it("does not read a URL path as a skill invocation", () => {
    renderMessage("https://menti.com/plan and /eli5");

    expect(screen.getAllByTitle(/^Skill: /)).toHaveLength(1);
    expect(screen.getByTitle("Skill: /eli5")).toHaveTextContent("/eli5");
  });

  it.each([
    ["/snow\n\nHow many users?", ["/snow"]],
    ["/hookify:help   then /code-review", ["/hookify:help", "/code-review"]],
    ["/Commit", ["/Commit"]],
  ] as const)("preserves the typed skill prompt: %j", (message, skills) => {
    renderMessage(message);

    expect(screen.getByRole("article").textContent).toBe(message);
    expect(screen.getAllByTitle(/^Skill: /)).toHaveLength(skills.length);
    for (const name of skills) {
      expect(screen.getByTitle(`Skill: ${name}`)).toHaveTextContent(name);
    }
  });
});

/** A `user.message` another session's agent wrote, as Rust stores it. */
function originEvent(origin: unknown): never {
  return {
    id: "evt-origin",
    message: "Picker is fixed, over to you.",
    createdAt: 0,
    payload: { source: "composer", agentMode: "auto", origin },
  } as never;
}

describe("<SessionConversationUserMessage /> — from another chat", () => {
  it("heads the bubble with the sending chat and opens it", () => {
    const onOpenSession = vi.fn();
    render(
      <SessionConversationUserMessage
        event={originEvent({
          sessionId: "session-9",
          label: "Fix the model picker",
          kind: "message",
        })}
        onOpenSession={onOpenSession}
      />,
    );

    expect(screen.getByRole("article", { name: "Message from another chat" })).toHaveTextContent(
      "From Fix the model picker",
    );

    fireEvent.click(screen.getByRole("button", { name: "Open chat: Fix the model picker" }));
    expect(onOpenSession).toHaveBeenCalledWith("session-9");
  });

  it("names the sending chat without an opener when the host cannot focus one", () => {
    render(
      <SessionConversationUserMessage
        event={originEvent({
          sessionId: "session-9",
          label: "Fix the model picker",
          kind: "completion",
        })}
      />,
    );

    expect(screen.getByRole("article", { name: "Message from another chat" })).toHaveTextContent(
      "From Fix the model picker",
    );
    expect(screen.queryByRole("button", { name: /^Open chat:/ })).toBeNull();
  });

  it("falls back to the plain bubble when the origin block is malformed", () => {
    render(
      <SessionConversationUserMessage
        event={originEvent({ sessionId: "session-9", label: "   " })}
      />,
    );

    expect(screen.queryByRole("article", { name: "Message from another chat" })).toBeNull();
    expect(screen.getByRole("article")).toHaveTextContent("Picker is fixed, over to you.");
  });
});

describe("<SessionConversationUserMessage /> — sent mid-turn (steer)", () => {
  it("stacks the steer note after the origin header when a message is both forwarded and steered", () => {
    render(
      <SessionConversationUserMessage
        event={
          {
            id: "evt-origin-steer",
            message: "Picker is fixed, over to you.",
            createdAt: 0,
            payload: {
              source: "composer",
              agentMode: "auto",
              delivery: "steer",
              origin: { sessionId: "session-9", label: "Fix the model picker", kind: "message" },
            },
          } as never
        }
      />,
    );

    expect(screen.getByText("Sent during the turn")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Message from another chat" })).toHaveTextContent(
      "From Fix the model picker · Sent during the turn",
    );
  });

  it("leaves a normally-queued message without the steer note", () => {
    renderMessage("queued for the next turn");

    expect(screen.queryByText("Sent during the turn")).toBeNull();
  });
});
