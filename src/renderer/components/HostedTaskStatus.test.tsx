import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupAppTestMocks } from "../../test/appTestHarness.js";
import { hostedKey, reserveTask, type HostedRun } from "../lib/hostedTasks.js";
import { CloudTaskDialog } from "./CloudTaskDialog.js";
import { HostedTaskButton } from "./HostedTaskButton.js";

const storageKey = hostedKey({ sessionId: "chat" });

function receipt(operationId: string, status: HostedRun["status"] = "RUNNING", live = false) {
  return {
    kind: "run",
    run: {
      operationId,
      status,
      agentId: "bc-test",
      environmentId: "cursor-cloud",
      userId: "42",
      repository: "fixture/hosted",
      sourceBranch: "main",
      commit: "a".repeat(40),
      runId: "run-1",
      live: live ? { agentBranches: [], latestRunId: "run-1", result: null } : null,
    },
  } as const;
}

function pendingReceipt() {
  type Response = ReturnType<typeof receipt>;
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

describe("saved cloud status", () => {
  beforeEach(() => {
    localStorage.clear();
    setupAppTestMocks();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("follows this folder's latest local receipt across focus and window changes", async () => {
    const hosted = vi.spyOn(window.argmax!.cloud, "hosted");
    render(<HostedTaskButton storageKey={storageKey} cloudMode={false} onOpen={vi.fn()} />);
    expect(hosted).not.toHaveBeenCalled();
    const [id] = await reserveTask(storageKey, undefined);
    const pending = pendingReceipt();
    hosted.mockReturnValueOnce(pending.promise);
    const notify = () => fireEvent(window, new StorageEvent("storage", { key: storageKey }));
    notify();
    fireEvent.focus(window);
    expect(hosted).toHaveBeenCalledTimes(1);
    expect(hosted).toHaveBeenCalledWith({ kind: "lookup", operationId: id });
    const [newer] = await reserveTask(storageKey, id);
    hosted.mockResolvedValueOnce(receipt(newer));
    notify();
    expect(await screen.findByText("Saved · Running")).toBeVisible();
    await act(async () => {
      pending.resolve(receipt(id, "ERROR"));
      await pending.promise;
    });
    expect(screen.queryByText(/Failed/)).toBeNull();
    hosted.mockResolvedValueOnce(receipt(newer, "FINISHED"));
    fireEvent.focus(window);
    expect(await screen.findByText("Saved · Finished")).toBeVisible();
    expect(hosted.mock.calls.slice(1)).toEqual(
      Array(2).fill([{ kind: "lookup", operationId: newer }]),
    );
    localStorage.removeItem(storageKey);
    notify();
    expect(screen.queryByRole("button")).toBeNull();
  });

  async function reconnect() {
    const [id] = await reserveTask(storageKey, undefined);
    const hosted = vi
      .spyOn(window.argmax!.cloud, "hosted")
      .mockResolvedValueOnce(receipt(id))
      .mockResolvedValue(receipt(id, "RUNNING", true));
    render(<CloudTaskDialog open provider="cursor" sessionId="chat" onClose={vi.fn()} />);
    await screen.findByText("Running");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const follow = await screen.findByRole("checkbox");
    vi.useFakeTimers();
    return { id, hosted, follow };
  }
  const advance = async (ms = 30_000) => {
    await act(async () => vi.advanceTimersByTimeAsync(ms));
  };

  it("checks only on request, waits for pending reads and stops at completion", async () => {
    const { id, hosted, follow } = await reconnect();
    await advance();
    expect(hosted).toHaveBeenCalledTimes(2);
    const pending = pendingReceipt();
    hosted.mockReturnValueOnce(pending.promise);
    fireEvent.click(follow);
    await advance(29_999);
    expect(hosted).toHaveBeenCalledTimes(2);
    await advance(1);
    await advance(120_000);
    expect(hosted).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("button", { name: "Close dialog" })).toBeEnabled();
    await act(async () => {
      pending.resolve(receipt(id, "FINISHED", true));
      await pending.promise;
    });
    await advance();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(hosted.mock.calls.slice(1)).toEqual(
      Array(2).fill([{ kind: "refresh", operationId: id }]),
    );
  });

  it("waits for a closing dialog's refresh before reading the saved receipt offline", async () => {
    const { id, hosted, follow } = await reconnect();
    const pending = pendingReceipt();
    hosted.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(receipt(id, "FINISHED"));
    fireEvent.click(follow);
    await advance();
    cleanup();
    render(<HostedTaskButton storageKey={storageKey} cloudMode onOpen={vi.fn()} />);
    expect(hosted).toHaveBeenCalledTimes(3);
    await act(async () => {
      pending.resolve(receipt(id, "FINISHED", true));
      await pending.promise;
    });
    expect(screen.getByText("Saved · Finished")).toBeVisible();
    expect(hosted).toHaveBeenLastCalledWith({ kind: "lookup", operationId: id });
    await advance(120_000);
    expect(hosted).toHaveBeenCalledTimes(4);
  });

  it("resets the delay on manual refresh and stops when unchecked", async () => {
    const { hosted, follow } = await reconnect();
    fireEvent.click(follow);
    await advance(29_000);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await Promise.resolve();
    });
    await advance(2_000);
    expect(hosted).toHaveBeenCalledTimes(3);
    fireEvent.click(follow);
    await advance();
    expect(hosted).toHaveBeenCalledTimes(3);
  });

  it.each(["blur", "offline", "visibilitychange"])("stops following on %s", async (event) => {
    const { hosted, follow } = await reconnect();
    fireEvent.click(follow);
    fireEvent(event === "visibilitychange" ? document : window, new Event(event));
    expect(follow).not.toBeChecked();
    await advance();
    expect(hosted).toHaveBeenCalledTimes(2);
  });

  it("stops after ten reads and never retries a verification error", async () => {
    const { hosted, follow } = await reconnect();
    fireEvent.click(follow);
    for (let i = 0; i < 11; i++) await advance();
    expect(hosted).toHaveBeenCalledTimes(12);
    expect(follow).not.toBeChecked();
    hosted.mockRejectedValueOnce(new Error("Account changed"));
    fireEvent.click(follow);
    await advance();
    expect(screen.getByRole("alert")).toHaveTextContent("Account changed");
    await advance();
    expect(hosted).toHaveBeenCalledTimes(13);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
