import type { JSX } from "react";

export function ThinkingLabel({ leaving = false }: { leaving?: boolean }): JSX.Element {
  return (
    <article
      className="chat-bubble assistant thinking-indicator"
      data-testid="thinking-indicator"
      {...(leaving
        ? { "data-leaving": "true", "aria-hidden": true }
        : { "aria-live": "polite" as const, "aria-label": "Thinking" })}
    >
      <div className="thinking-label-stream" data-testid="thinking-label" aria-hidden="true">
        <span className="thinking-label">Thinking</span>
      </div>
    </article>
  );
}
