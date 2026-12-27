import type { JSX } from "react";
import { useAnimatedNumber } from "../hooks/useAnimatedNumber.js";

export function ChangeCount({
  additions,
  deletions,
  hideZero = false,
}: {
  additions: number;
  deletions: number;
  hideZero?: boolean;
}): JSX.Element {
  // The ticking digits are presentational: the label always names the live
  // totals so assistive tech (and tests) never read a mid-flight value.
  const shownAdditions = useAnimatedNumber(additions);
  const shownDeletions = useAnimatedNumber(deletions);
  const additionsLabel = additions === 1 ? "addition" : "additions";
  const deletionsLabel = deletions === 1 ? "deletion" : "deletions";
  return (
    <span
      className="change-count"
      aria-label={`${additions} ${additionsLabel}, ${deletions} ${deletionsLabel}`}
    >
      {hideZero && additions === 0 ? null : <span className="additions">+{shownAdditions}</span>}
      {hideZero && deletions === 0 ? null : <span className="deletions">-{shownDeletions}</span>}
    </span>
  );
}
