import { uuidV4 } from "./uuid.js";
import type { CloudHostedInput, CloudHostedResult } from "../../shared/types.js";

export type HostedRun = Extract<CloudHostedResult, { kind: "run" }>["run"];
export type HostedSource = Extract<CloudHostedInput, { kind: "review" }>["checkout"];

export function hostedKey({ projectId, projectFolderId, sessionId }: HostedSource): string {
  return (
    "argmax.cursorCloud.v1." +
    JSON.stringify([
      projectId,
      projectFolderId ?? (projectId ? "primary:" + projectId : null),
      sessionId,
    ])
  );
}

// Only local pointers live here. Receipt contents, account checks, run status
// and the reviewed Git pin belong to the desktop host.
export function hostedHistory(key: string): string[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) &&
      value.every((id) => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id))
      ? value
      : null;
  } catch {
    return null;
  }
}

export async function reserveTask(key: string, previous: string | undefined): Promise<string[]> {
  const reserve = () => {
    const saved = hostedHistory(key);
    if (!saved) throw new Error("Cannot read saved tasks. Nothing was sent.");
    if (saved[0] !== previous)
      throw new Error("Another window started a task. Reopen this dialog to check it.");
    const next = [uuidV4(), ...saved];
    localStorage.setItem(key, JSON.stringify(next));
    if (hostedHistory(key)?.[0] !== next[0])
      throw new Error("Cannot save the task ID. Nothing was sent.");
    return next;
  };
  // Keep the cross-window lock only for the compare and write, never for HTTP.
  return navigator.locks ? navigator.locks.request(key, reserve) : reserve();
}

export const hostedStatuses = {
  CREATING: "Starting",
  RUNNING: "Running",
  WAITING_FOR_BACKGROUND_WORK: "Waiting for background work",
  FINISHED: "Finished",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
  ERROR: "Failed",
} satisfies Record<NonNullable<HostedRun["status"]>, string>;
