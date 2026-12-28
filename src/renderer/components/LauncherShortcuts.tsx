import { RotateCcw, X } from "lucide-react";
import type { JSX, ReactNode, KeyboardEvent } from "react";
import { PickerLead } from "./PickerLead.js";

export function RestoreShortcuts({
  restore,
  children,
}: {
  restore: (() => void) | null;
  children: ReactNode;
}): JSX.Element | null {
  if (!restore) return null;
  return (
    <li role="presentation">
      <button
        type="button"
        className="project-picker-item"
        onClick={restore}
        onKeyDown={keepButtonActivation}
      >
        <PickerLead>
          <RotateCcw size={13} />
        </PickerLead>
        {children}
      </button>
    </li>
  );
}

// Enter on a focused button must not also pick the list's arrow-key cursor.
function keepButtonActivation(event: KeyboardEvent<HTMLButtonElement>): void {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
}

export function LauncherShortcutRow({
  label,
  path,
  active,
  selected,
  onPick,
  onHide,
  children,
}: {
  label: string;
  path: string;
  active: boolean;
  selected: boolean;
  onPick: () => void;
  onHide: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <li className="launcher-shortcut" role="presentation" data-active={active || undefined}>
      <div role="option" aria-selected={selected}>
        <button
          type="button"
          className="project-picker-item"
          title={path}
          aria-pressed={selected}
          onClick={onPick}
          onKeyDown={keepButtonActivation}
        >
          {children}
        </button>
      </div>
      <button
        type="button"
        className="launcher-shortcut-hide"
        aria-label={`Hide ${label} from picker`}
        title={`Hide ${path} from picker`}
        onKeyDown={keepButtonActivation}
        onClick={(event) => {
          event.stopPropagation();
          onHide();
        }}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </li>
  );
}
