import { createContext } from "react";

/** The last settled tool owns the gap before Thinking. Its group
 * defers counts so atomic calls can share one stable receipt. */
export const ActivityBeatContext = createContext<string | null>(null);
