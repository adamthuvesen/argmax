import { useLayoutEffect, useState } from "react";
import { prefersReducedMotion } from "../lib/routeSwitch.js";

const SILENCE_MS = 650;
const EXIT_MS = 220; // thinking-fade-out in chat-turns.css
type Cue = "hidden" | "shown" | "leaving";

/** Only the quiet tail waits. Reopening serves the remainder of a gap,
 * and only a tool taking over may keep the outgoing text on screen. */
export function useThinkingCue(
  sessionKey: string | null | undefined,
  silent: boolean,
  since: number | undefined,
  toolRunning: boolean,
): Cue {
  const [cue, setCue] = useState<Cue>("hidden");
  useLayoutEffect(() => setCue("hidden"), [sessionKey]);
  useLayoutEffect(() => {
    if (!silent) {
      setCue((current) =>
        current !== "hidden" && toolRunning && !prefersReducedMotion() ? "leaving" : "hidden",
      );
      return;
    }
    const elapsed = since === undefined ? SILENCE_MS : Math.max(0, Date.now() - since);
    if (elapsed >= SILENCE_MS) {
      setCue("shown");
      return;
    }
    setCue((current) => (current === "leaving" ? current : "hidden"));
    const timer = window.setTimeout(() => setCue("shown"), SILENCE_MS - elapsed);
    return () => window.clearTimeout(timer);
  }, [sessionKey, silent, since, toolRunning]);

  // A short call can end inside the exit. Let the fade finish without
  // starting it over, even if the next gap is already being measured.
  useLayoutEffect(() => {
    if (cue !== "leaving") return;
    const timer = window.setTimeout(() => setCue("hidden"), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [cue]);
  return cue;
}
