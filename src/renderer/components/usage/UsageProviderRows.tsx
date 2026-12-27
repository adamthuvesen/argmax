import type { JSX } from "react";
import type { ProviderId, UsageSummary } from "../../../shared/types.js";
import {
  approximately,
  formatCount,
  formatMetric,
  formatPercent,
  formatTokens,
  formatUsd,
} from "./usageFormat.js";
import {
  isEstimatedProvider,
  orderedProviderRows,
  processedTokens,
  providerLabel,
  providerValue,
  shareOfTotal,
  type UsageMetric,
} from "./usagePresentation.js";

/**
 * A share as a bar width in the bar's own 0–100 viewBox. A provider that
 * spent something keeps a visible sliver rather than rounding away to
 * nothing — the same floor the breakdown table's share meter uses.
 */
function barWidth(share: number | null): number {
  if (share === null || share <= 0) return 0;
  return Math.min(100, Math.max(0.8, share * 100));
}

/** Filtering changes the headline and chart. Keep the whole window here so
 * the ranked amounts and shares remain comparable across selections. */
export function UsageProviderRows({
  summary,
  metric,
  selected,
  onSelect,
}: {
  summary: UsageSummary;
  metric: UsageMetric;
  selected: ProviderId | null;
  onSelect: (provider: ProviderId | null) => void;
}): JSX.Element {
  const rows = orderedProviderRows(summary.providers, metric);
  // Shares are taken against the sum of the rows on screen rather than the
  // window total, so a page where one provider is unpriced still adds to 100%
  // of what is actually shown.
  const total = rows.reduce((sum, row) => sum + providerValue(row, metric), 0);

  return (
    <div className="usage-providers">
      <p className="usage-eyebrow">By provider</p>
      <ul className="usage-provider-rows" aria-label="Usage by provider">
        {rows.map((row) => {
          const value = providerValue(row, metric);
          const share = row.available ? shareOfTotal(value, total) : null;
          const pressed = selected === row.provider;
          const estimated = isEstimatedProvider(row.provider);
          const body = (
            <>
              <span className="usage-provider-name">
                <span className="usage-series-dot" aria-hidden="true" />
                {providerLabel(row.provider)}
              </span>
              {row.available ? (
                <svg
                  className="usage-provider-bar"
                  viewBox="0 0 100 3"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  focusable="false"
                >
                  <rect className="usage-provider-bar-track" x="0" y="1" width="100" height="1" />
                  <rect
                    className="usage-provider-bar-fill"
                    x="0"
                    y="0"
                    width={barWidth(share)}
                    height="3"
                  />
                </svg>
              ) : null}
              {row.available ? (
                <span className="usage-provider-share">{formatPercent(share)}</span>
              ) : null}
              <span className="usage-provider-amount">
                {row.available ? approximately(formatMetric(value, metric), estimated) : "—"}
              </span>
              <span className="usage-provider-detail">
                {row.available ? (
                  <>
                    {`${formatCount(row.sessions)} ${row.sessions === 1 ? "session" : "sessions"}`}
                    <span className="usage-dot-sep" aria-hidden="true">
                      {" · "}
                    </span>
                    {approximately(
                      metric === "cost"
                        ? `${formatTokens(processedTokens(row.tokens))} tokens`
                        : formatUsd(row.costUsd),
                      estimated,
                    )}
                  </>
                ) : (
                  "No local usage data"
                )}
              </span>
            </>
          );
          return (
            <li
              key={row.provider}
              className="usage-provider-row usage-series"
              data-provider={row.provider}
              data-available={row.available ? "true" : "false"}
            >
              {row.available ? (
                <button
                  type="button"
                  className="usage-provider-toggle"
                  aria-pressed={pressed}
                  title={
                    pressed ? "Show every provider" : `Show only ${providerLabel(row.provider)}`
                  }
                  onClick={() => onSelect(pressed ? null : row.provider)}
                >
                  {body}
                </button>
              ) : (
                <span className="usage-provider-toggle">{body}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
