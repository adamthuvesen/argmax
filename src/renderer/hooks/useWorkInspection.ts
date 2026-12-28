import { useState } from "react";
import type { TranscriptFollow } from "./useConversationScroll.js";

// Keep inspected work mounted across completion. Capture detachment only at
// the transition so scrolling through history never expands older summaries.
export function useWorkInspection(
  active: boolean,
  follow: TranscriptFollow,
): [boolean, () => void] {
  const [wasActive, setWasActive] = useState(active);
  const [inspected, setInspected] = useState(false);
  if (active !== wasActive) {
    setWasActive(active);
    setInspected(!active && (inspected || follow.isDetached()));
  }
  return [inspected, () => setInspected(true)];
}
