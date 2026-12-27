import { ExternalLink, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";
import { errorMessage, errorSubCode } from "../../shared/error.js";
import type { CloudHostedInput, CloudLaunchInput } from "../../shared/types.js";
import { cloudActions, systemActions } from "../data/bridgeActions.js";
import { useBridgeQuery } from "../data/useBridgeQuery.js";
import { useDismissOnOutsideOrEscape } from "../hooks/useDismissOnOutsideOrEscape.js";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard.js";
import { useRestoreFocus } from "../hooks/useRestoreFocus.js";
import {
  hostedHistory,
  hostedKey,
  hostedStatuses,
  readHostedTask,
  received,
  reserveTask,
  type HostedRun,
  type HostedSource,
} from "../lib/hostedTasks.js";
import { WebLink } from "./WebLink.js";

type Action = Exclude<CloudHostedInput, { kind: "account" | "start" | "lookup" }>;
type Preview = { userId: string; launch: CloudLaunchInput };

export function TrackedCloudTask({
  source,
  instruction,
  onLaunched,
  onClose,
}: {
  source: HostedSource;
  instruction: string;
  onLaunched?: () => void;
  onClose: () => void;
}): JSX.Element {
  const key = hostedKey(source);
  const [tasks, setTasks] = useState(() => hostedHistory(key));
  const [id, setId] = useState<string | undefined>(tasks?.[0]);
  const [run, setRun] = useState<HostedRun | null>(null);
  const [error, setError] = useState<{ message: string; localReadFailed?: boolean } | null>(null);
  const [operation, setOperation] = useState<Action["kind"] | "start" | null>(null);
  const working = operation !== null;
  const lock = useRef(false);
  const [copyState, copy] = useCopyToClipboard();
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    if (!lock.current || operation === "refresh") onClose();
  };
  useDismissOnOutsideOrEscape(panel, true, close, undefined, { trapFocus: true });
  useRestoreFocus(true);
  useEffect(() => {
    panel.current?.focus();
  }, [id]);

  const preview = useBridgeQuery<Preview>({
    key: ["cloud.preview", key, instruction, id],
    enabled: !id && !!tasks,
    read: async (api) => {
      const [p, account] = await Promise.all([
        api.cloud.prepare({
          ...source,
          provider: "cursor",
          ...(source.sessionId && instruction ? { instruction } : {}),
        }),
        api.cloud.hosted({ kind: "account" }),
      ]);
      if (
        "recovery" in p ||
        p.provider !== "cursor" ||
        account.kind !== "account" ||
        account.environmentId !== "cursor-cloud" ||
        p.environmentId !== account.environmentId ||
        !account.userId ||
        !/^[a-f0-9]{40}$/.test(p.commit)
      )
        throw new Error("Cannot verify the account, environment or pushed commit.");
      return {
        userId: account.userId,
        launch: {
          ...source,
          provider: "cursor",
          repository: p.repository,
          branch: p.branch,
          commit: p.commit,
          brief: p.brief.trim() || instruction,
          environmentId: p.environmentId,
        },
      };
    },
  });
  const lookup = useBridgeQuery({
    key: ["cloud.receipt", key, id],
    enabled: !!id && !run && !working,
    read: (api) => readHostedTask(api.cloud, "lookup", id!),
    onData: setRun,
  });

  const busy = working || (id ? lookup.isLoading : preview.isLoading);
  const choose = (next?: string) => {
    setError(null);
    setRun(null);
    setId(next);
  };
  const start = async () => {
    const api = cloudActions();
    if (!api || !tasks || busy || lock.current || id || !preview.data) return;
    lock.current = true;
    setOperation("start");
    setError(null);
    let reserved: string | undefined;
    try {
      if (
        tasks.length &&
        !(await systemActions()?.confirm(
          "Send a separate task to Cursor Cloud? This may incur another charge.",
        ))
      )
        return;
      if (!preview.isCurrent()) return;
      const next = await reserveTask(key, tasks[0]);
      if (!preview.isCurrent()) return;
      reserved = next[0];
      setTasks(next);
      const response = received(
        await api.hosted({ kind: "start", operationId: reserved, ...preview.data }),
        reserved,
      );
      if (!preview.isCurrent()) return;
      setRun(response);
      if (response.runId && response.live) onLaunched?.();
    } catch (cause) {
      setError({
        message: errorMessage(cause) || "Could not confirm delivery. Refresh the same task.",
      });
    } finally {
      // A transport error can arrive after delivery. Keep the original identity
      // even when there is no reply to render.
      if (reserved) setId(reserved);
      lock.current = false;
      setOperation(null);
    }
  };
  const act = async (input: Action, confirmation?: string) => {
    const api = cloudActions();
    if (!api || lock.current || busy || input.operationId !== id) return;
    lock.current = true;
    setOperation(input.kind);
    setError(null);
    try {
      if (confirmation && !(await systemActions()?.confirm(confirmation))) return;
      if (!lookup.isCurrent()) return;
      const next =
        input.kind === "refresh"
          ? await readHostedTask(api, "refresh", input.operationId)
          : received(await api.hosted(input), input.operationId);
      if (lookup.isCurrent()) setRun(next);
    } catch (cause) {
      setRun((current) => current && { ...current, live: null, review: null });
      setError({
        message: errorMessage(cause) || "Could not verify the task. Refresh to check its status.",
        localReadFailed:
          input.kind === "return" &&
          !input.createBranchAt &&
          errorSubCode(cause) === "CLOUD_RETURN_UNVERIFIED",
      });
    } finally {
      lock.current = false;
      setOperation(null);
    }
  };
  const launch = preview.data?.launch;
  const status = run?.status ? hostedStatuses[run.status] : "Delivery unconfirmed";
  const canStart = !!(source.sessionId || instruction);
  const restore =
    error?.localReadFailed && run?.status === "FINISHED" && run.reviewedHead && run.reviewedBranch
      ? { branch: run.reviewedBranch, restoreAt: run.reviewedHead }
      : null;
  const issue = !tasks
    ? "Cannot access saved task IDs. Check local storage before sending."
    : !preview.isAvailable
      ? "Cloud tasks require the desktop app."
      : restore
        ? "Can’t open the diff locally. Fetching checks the run with Cursor and the saved commit with GitHub."
        : error?.message || (id ? !run && lookup.error : preview.error);
  const reviewing = run?.review;
  const active =
    run?.live &&
    (run.status === "RUNNING" ||
      run.status === "CREATING" ||
      run.status === "WAITING_FOR_BACKGROUND_WORK");
  const localBranch = reviewing?.localBranch;
  const finished = run?.live && run.status === "FINISHED";
  const subtitle = () => {
    if (working) return id ? "Checking the task…" : "Sending to Cursor Cloud…";
    if (!id) {
      if (preview.isLoading) return "Checking your account and pushed branch…";
      return "Cursor can push a new branch and may charge for this run. Unpushed changes stay on this Mac.";
    }
    if (lookup.isLoading) return "Reading your saved task…";
    if (restore) return null;
    if (localBranch) return "The branch is ready. Your checkout and index are unchanged.";
    if (reviewing) return "Review the changes before creating a local branch.";
    if (!run?.status)
      return issue ? null : "Refresh this task to check delivery before starting another.";
    return run.live
      ? "Checked with Cursor Cloud."
      : "Last saved on this Mac. Refresh to reconnect.";
  };
  const summary = subtitle();
  return createPortal(
    <div
      className="cloud-task-dialog-overlay"
      role="dialog"
      aria-modal="true"
      aria-busy={busy}
      aria-labelledby="tracked-title"
      aria-describedby={summary ? "tracked-summary" : undefined}
    >
      <div className="cloud-task-dialog hosted-dialog" ref={panel} tabIndex={-1}>
        <header className="cloud-task-dialog-header">
          <div>
            <div className="hosted-title">
              <h2 id="tracked-title">{id ? "Cursor Cloud" : "Send task to Cursor Cloud"}</h2>
              {id && !lookup.isLoading ? (
                <span role="status" className="hosted-state" data-status={run?.status ?? "unknown"}>
                  {status}
                </span>
              ) : null}
            </div>
            {summary ? <p id="tracked-summary">{summary}</p> : null}
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={working && operation !== "refresh"}
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <div className="cloud-task-dialog-body">
          {tasks && (tasks.length > 1 || (!id && tasks.length > 0)) ? (
            <label className="hosted-task-picker">
              Saved tasks
              <select
                disabled={working}
                value={id ?? ""}
                onChange={(event) => choose(event.target.value)}
              >
                {!id ? (
                  <option value="" disabled>
                    New task
                  </option>
                ) : null}
                {tasks.map((task, index) => (
                  <option value={task} key={task}>
                    {index === 0 ? "Latest" : "Task " + (tasks.length - index)} · {task.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {!id && launch ? (
            <>
              <p className="cloud-task-dialog-task-summary">
                {instruction || "Continue this chat in Cursor Cloud."}
              </p>
              {source.sessionId ? (
                <details className="cloud-task-dialog-context">
                  <summary>Includes context from this chat</summary>
                  <p>{launch.brief}</p>
                </details>
              ) : null}
            </>
          ) : null}
          {run || launch || id ? (
            <dl className="cloud-task-dialog-details">
              <Row name="Repository" value={run?.repository ?? launch?.repository} />
              <Row name="Branch" value={run?.sourceBranch ?? launch?.branch} />
              <Row name="Account" value={run?.userId ?? preview.data?.userId} />
              {!id || !run?.reviewedHead ? (
                <Row name="Source SHA" value={run?.commit ?? launch?.commit} code />
              ) : null}
              {restore ? <Row name="Pushed to" value={restore.branch} /> : null}
              <Row name="Pushed SHA" value={run?.reviewedHead} code />
            </dl>
          ) : null}
          {id ? (
            <details className="cloud-task-dialog-context hosted-ids">
              <summary>Task details</summary>
              <dl className="cloud-task-dialog-details">
                {run?.reviewedHead ? <Row name="Source SHA" value={run.commit} code /> : null}
                {!restore ? <Row name="Pushed branch" value={run?.reviewedBranch} /> : null}
                <Row name="Operation" value={id} code />
                <Row name="Agent" value={run?.agentId} code />
                <Row name="Run" value={run?.runId} code />
              </dl>
            </details>
          ) : null}
          {active && id ? (
            <FollowRun
              key={id}
              busy={busy}
              check={() => void act({ kind: "refresh", operationId: id })}
            />
          ) : null}
          {localBranch ? (
            <div className="hosted-local">
              <span>Local branch</span>
              <code>{localBranch}</code>
            </div>
          ) : null}
          {run?.live?.result ? (
            <p className="cloud-task-dialog-task-summary">{run.live.result}</p>
          ) : null}
          {finished && run.live?.latestRunId !== run.runId ? (
            <p>A newer run owns the current branch list.</p>
          ) : null}
          {finished && run.live?.latestRunId === run.runId && !run.reviewedHead ? (
            run.live.agentBranches.length ? (
              run.live.agentBranches.map((branch) => (
                <button
                  type="button"
                  className="hosted-review"
                  disabled={busy}
                  key={branch}
                  onClick={() =>
                    void act({
                      kind: "review",
                      operationId: run.operationId,
                      checkout: source,
                      branch,
                    })
                  }
                >
                  Review {branch}
                </button>
              ))
            ) : (
              <p>No pushed branch reported for this repository.</p>
            )
          ) : null}
          {reviewing ? (
            <section className="hosted-diff">
              <h3>{reviewing.branch}</h3>
              <pre tabIndex={0}>{reviewing.diff || "No changes against the source commit."}</pre>
              {!localBranch ? <p>Your checkout and index will stay unchanged.</p> : null}
            </section>
          ) : null}
          {issue ? (
            <p role="alert" className="cloud-task-dialog-notice cloud-task-dialog-notice--caution">
              {issue}
            </p>
          ) : null}
        </div>
        <footer className="cloud-task-dialog-actions">
          {id ? (
            <>
              {canStart && !reviewing && !restore ? (
                <button type="button" disabled={busy} onClick={() => choose()}>
                  New task
                </button>
              ) : null}
              {run?.runId && !reviewing && !restore ? (
                <WebLink href={"https://cursor.com/agents/" + run.agentId}>
                  Open in Cursor Cloud <ExternalLink size={13} aria-hidden="true" />
                </WebLink>
              ) : null}
              {active ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      { kind: "cancel", operationId: id },
                      "Cancel this run in Cursor Cloud?",
                    )
                  }
                >
                  Cancel run
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                className={
                  run?.reviewedHead ||
                  (finished && run.live?.latestRunId === run.runId && run.live.agentBranches.length)
                    ? undefined
                    : "cloud-task-dialog-launch"
                }
                onClick={() =>
                  void act(
                    restore
                      ? { kind: "return", operationId: id, checkout: source }
                      : { kind: "refresh", operationId: id },
                  )
                }
              >
                {restore ? "Try locally" : "Refresh"}
              </button>
              {localBranch ? (
                <button
                  type="button"
                  onClick={() => void copy(localBranch)}
                  className="cloud-task-dialog-launch"
                >
                  {copyState === "copied" ? "Copied" : "Copy branch"}
                </button>
              ) : null}
              {restore ? (
                <button
                  type="button"
                  className="cloud-task-dialog-launch"
                  disabled={busy}
                  onClick={() =>
                    void act({ kind: "review", operationId: id, checkout: source, ...restore })
                  }
                >
                  Fetch saved diff
                </button>
              ) : run?.reviewedHead && !reviewing ? (
                <button
                  type="button"
                  className="cloud-task-dialog-launch"
                  disabled={busy}
                  onClick={() => void act({ kind: "return", operationId: id, checkout: source })}
                >
                  Open saved diff
                </button>
              ) : null}
              {reviewing && !reviewing.localBranch ? (
                <button
                  type="button"
                  disabled={busy}
                  className="cloud-task-dialog-launch"
                  onClick={() =>
                    void act(
                      {
                        kind: "return",
                        operationId: id,
                        checkout: source,
                        createBranchAt: reviewing.pushedHead,
                      },
                      "Create argmax/hosted/" + reviewing.pushedHead + " in the selected checkout?",
                    )
                  }
                >
                  Create local branch
                </button>
              ) : null}
            </>
          ) : (
            <>
              <button type="button" onClick={close} disabled={working}>
                Cancel
              </button>
              {preview.error ? (
                <button type="button" disabled={busy} onClick={() => void preview.refetch()}>
                  Try again
                </button>
              ) : (
                <button
                  type="button"
                  className="cloud-task-dialog-launch"
                  disabled={!launch?.brief || busy || !tasks}
                  onClick={() => void start()}
                >
                  {working ? "Sending…" : "Send task"}
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function Row({ name, value, code }: { name: string; value?: string | null; code?: boolean }) {
  return value ? (
    <div>
      <dt>{name}</dt>
      <dd>
        <span title={value} className={code ? "hosted-value" : undefined}>
          {value}
        </span>
      </dd>
    </div>
  ) : null;
}

// Only mounted for a live, active run. An offline receipt never opts in.
function FollowRun({ busy, check }: { busy: boolean; check: () => void }) {
  const [remaining, setRemaining] = useState(0);
  const tick = useEffectEvent(() => {
    if (busy || !remaining) return;
    if (document.hidden || !navigator.onLine || !document.hasFocus()) {
      setRemaining(0);
      return;
    }
    setRemaining(remaining - 1);
    check();
  });
  useEffect(() => {
    if (!remaining) return;
    const stop = () => setRemaining(0);
    // Re-arm only after a read has settled. A manual check restarts the delay.
    const timer = busy ? undefined : window.setTimeout(tick, 30_000);
    window.addEventListener("blur", stop);
    window.addEventListener("offline", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", stop);
      window.removeEventListener("offline", stop);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [remaining, busy]);
  return (
    <label className="hosted-follow">
      <input
        type="checkbox"
        checked={remaining > 0}
        onChange={(event) => setRemaining(event.target.checked ? 10 : 0)}
      />
      Check every 30s while focused · {remaining ? remaining + " left" : "up to 10 times"}
    </label>
  );
}
