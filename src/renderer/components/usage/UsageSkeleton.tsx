import type { JSX } from "react";

const PROVIDER_KEYS = ["claude", "codex", "cursor", "opencode", "grok"] as const;
const FLOW_KEYS = ["cache-read", "cache-written", "input", "output"] as const;
const TABLE_KEYS = ["head", "row-1", "row-2", "row-3", "row-4", "row-5"] as const;

/** Reserve the summary, ranked rows, chart, flow and table during both reads. */
export function UsageSkeleton(): JSX.Element {
  return (
    <div className="usage-skeleton" role="status" aria-busy="true" aria-label="Loading usage">
      <div className="usage-summary">
        <div className="usage-hero">
          <span data-testid="loading-block" className="loading-block usage-skeleton-total" />
        </div>
        <div className="usage-providers">
          {PROVIDER_KEYS.map((key) => (
            <span
              key={key}
              data-testid="loading-block"
              className="loading-block usage-skeleton-provider"
            />
          ))}
        </div>
      </div>
      <span data-testid="loading-block" className="loading-block usage-skeleton-chart" />
      <div className="usage-skeleton-flow">
        {FLOW_KEYS.map((key) => (
          <span
            key={key}
            data-testid="loading-block"
            className="loading-block usage-skeleton-flow-part"
          />
        ))}
      </div>
      <div className="usage-skeleton-table">
        {TABLE_KEYS.map((key) => (
          <span
            key={key}
            data-testid="loading-block"
            className="loading-block usage-skeleton-table-row"
          />
        ))}
      </div>
    </div>
  );
}
