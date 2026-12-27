import { Cloud, History } from "lucide-react";
import { useEffect, useState } from "react";
import { useBridgeQuery } from "../data/useBridgeQuery.js";
import { hostedHistory, hostedStatuses, readHostedTask } from "../lib/hostedTasks.js";

type Props = { storageKey: string; cloudMode: boolean; onOpen: () => void };

export function HostedTaskButton(props: Props) {
  return <LatestTask key={props.storageKey} {...props} />;
}

function LatestTask({ storageKey, cloudMode, onOpen }: Props) {
  const [id, setId] = useState(() => hostedHistory(storageKey)?.[0]);
  const { data: saved, refetch } = useBridgeQuery({
    key: ["cloud.receipt", storageKey, id],
    enabled: !!id,
    read: (api) => readHostedTask(api.cloud, "lookup", id!),
  });

  // A second window can reserve a new ID. Returning from the CLI can also
  // change the same native receipt without changing web storage.
  useEffect(() => {
    const update = () => {
      const latest = hostedHistory(storageKey)?.[0];
      if (latest !== id) setId(latest);
      else if (id) void refetch();
    };
    const storage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) update();
    };
    window.addEventListener("storage", storage);
    window.addEventListener("focus", update);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", update);
    };
  }, [storageKey, id, refetch]);
  if (!id) return null;

  const Icon = cloudMode ? History : Cloud;
  const status = saved?.reviewedHead
    ? "Diff ready"
    : saved?.status
      ? hostedStatuses[saved.status]
      : "Delivery unconfirmed";
  const label = !saved
    ? cloudMode
      ? "Tasks"
      : "Cloud tasks"
    : saved.reviewedHead
      ? "Saved diff"
      : !saved.status
        ? "Check delivery"
        : "Saved · " + (saved.status === "WAITING_FOR_BACKGROUND_WORK" ? "Waiting" : status);
  const description = saved
    ? [
        "Cursor Cloud",
        saved.repository,
        saved.sourceBranch,
        saved.commit.slice(0, 8),
        "Last saved on this Mac",
        status,
      ]
        .filter(Boolean)
        .join(" · ")
    : "Reopen Cursor Cloud tasks for this folder";
  return (
    <button
      type="button"
      className="composer-context-chip hosted-task-button"
      aria-label="Cloud tasks"
      aria-description={description}
      title={description}
      onClick={onOpen}
    >
      <Icon size={14} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
