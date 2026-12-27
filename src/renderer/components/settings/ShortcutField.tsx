import { useEffect, useId, useRef, useState, type JSX } from "react";
import { SettingRow } from "./settingsPrimitives.js";
import { chordFromEvent, formatChord } from "../../lib/shortcutChord.js";

/** Keep the saved chord visible until a valid replacement is recorded. */
export function ShortcutField({
  label,
  description,
  value,
  defaultValue,
  validate,
  onChange,
}: {
  label: string;
  description: string;
  value: string;
  defaultValue: string;
  /** A reason this chord cannot be used (it already does something), or null. */
  validate?: (accelerator: string) => string | null;
  onChange: (accelerator: string) => void;
}): JSX.Element {
  const [hint, setHint] = useState<string | null>(null);
  const recording = hint !== null;
  const keyId = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!recording) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      // Preserve focus traversal and native button activation. Blur cancels
      // recording, and Enter or Space on the Cancel button activates it.
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (event.key === "Tab" || (!event.shiftKey && (event.key === "Enter" || event.key === " ")))
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        setHint(null);
        return;
      }
      // A bare modifier is the user on the way to a chord.
      if (["Meta", "Control", "Alt", "Shift"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const accelerator = chordFromEvent(event);
      if (!accelerator) {
        setHint(`Use a modifier with a key, like ${formatChord(defaultValue)}.`);
        return;
      }
      const conflict = validate?.(accelerator) ?? null;
      if (conflict) {
        setHint(conflict);
        return;
      }
      setHint(null);
      onChange(accelerator);
      buttonRef.current?.focus();
    };
    // Capture phase: the app's own shortcuts must not fire while recording.
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [defaultValue, onChange, recording, validate]);

  return (
    <SettingRow
      label={label}
      description={
        recording ? (
          <span role="status" className="settings-shortcut-hint">
            {hint}
          </span>
        ) : (
          description
        )
      }
      control={
        <span className="settings-shortcut-field">
          <kbd id={keyId} aria-live="polite">
            {formatChord(value)}
          </kbd>
          <button
            ref={buttonRef}
            type="button"
            className="settings-button"
            aria-label={`${recording ? "Cancel changing" : "Change"} ${label.toLowerCase()}`}
            aria-describedby={keyId}
            aria-pressed={recording}
            onClick={(event) => {
              event.currentTarget.focus();
              setHint(recording ? null : "Press a shortcut. Esc cancels.");
            }}
            onBlur={() => setHint(null)}
          >
            {recording ? "Cancel" : "Change"}
          </button>
          {value !== defaultValue ? (
            <button
              type="button"
              className="settings-button settings-button-quiet"
              aria-label={`Reset ${label.toLowerCase()} to ${formatChord(defaultValue)}`}
              title={`Reset to ${formatChord(defaultValue)}`}
              // Blurring first can rewrap the description and move Reset before click.
              onMouseDown={(event) => {
                if (recording) event.preventDefault();
              }}
              onClick={() => {
                setHint(null);
                onChange(defaultValue);
                buttonRef.current?.focus();
              }}
            >
              Reset
            </button>
          ) : null}
        </span>
      }
    />
  );
}
