import { useSyncExternalStore, type RefObject } from "react";
import { showErrorToast } from "../state/toast.js";

const changed = "argmax:launcher-shortcuts";

function subscribe(notify: () => void): () => void {
  window.addEventListener("storage", notify);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(changed, notify);
  };
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function hiddenIds(raw: string | null): Set<string> {
  if (raw) {
    try {
      const value: unknown = JSON.parse(raw);
      if (Array.isArray(value))
        return new Set(value.filter((id): id is string => typeof id === "string"));
    } catch {
      // A malformed preference must never make a project unreachable.
    }
  }
  return new Set();
}

// Only the menu changes. A draft keeps its target, even when its shortcut is
// hidden. Project removal and folder management are separate, destructive APIs.
export function useLauncherShortcuts<T extends { id: string }>(
  items: readonly T[],
  listRef: RefObject<HTMLUListElement | null>,
  projectId?: string,
) {
  const key = projectId
    ? `argmax.launch.hiddenFolders.${projectId}`
    : "argmax.launch.hiddenProjects";
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const hidden = hiddenIds(raw);
  const visible = items.filter((item) => !hidden.has(item.id));
  const update = (id?: string): void => {
    try {
      if (id) {
        const next = hiddenIds(read(key));
        next.add(id);
        window.localStorage.setItem(key, JSON.stringify([...next]));
      } else {
        window.localStorage.removeItem(key);
      }
      window.dispatchEvent(new Event(changed));
      listRef.current?.focus({ preventScroll: true });
    } catch {
      showErrorToast("Could not save picker shortcuts.");
    }
  };
  return {
    visible,
    hide: (id: string) => update(id),
    restore: visible.length < items.length ? () => update() : null,
  };
}
