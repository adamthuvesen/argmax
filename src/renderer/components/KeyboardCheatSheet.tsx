import { X } from "lucide-react";
import { useEffect, useRef, type JSX } from "react";
import { useBackgroundSendShortcut } from "../hooks/useBackgroundSendShortcut.js";
import { KEYBOARD_BINDINGS } from "../lib/keyboardBindings.js";
import { formatChord } from "../lib/shortcutChord.js";
import { useDismissOnOutsideOrEscape } from "../hooks/useDismissOnOutsideOrEscape.js";
import { useRestoreFocus } from "../hooks/useRestoreFocus.js";
import { useMotionPresence } from "../hooks/useMotionPresence.js";

export function KeyboardCheatSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): JSX.Element | null {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const motion = useMotionPresence(open);
  // The one remappable chord, spelled as it is set now.
  const backgroundSend = useBackgroundSendShortcut();
  useDismissOnOutsideOrEscape(dialogRef, open, onClose, undefined, { trapFocus: true });
  useRestoreFocus(open);

  useEffect(() => {
    if (!open) return;
    closeButtonRef.current?.focus();
  }, [open]);

  if (!motion.present) return null;

  return (
    <div
      className="cheat-sheet-overlay motion-modal-overlay"
      data-motion-state={motion.motionState}
      role="dialog"
      aria-label="Keyboard shortcuts"
      aria-modal="true"
      aria-hidden={open ? undefined : true}
      onAnimationEnd={motion.onMotionEnd}
    >
      <div className="cheat-sheet motion-modal-surface" ref={dialogRef}>
        <header className="cheat-sheet-header">
          <h2>Keyboard shortcuts</h2>
          <button ref={closeButtonRef} type="button" aria-label="Close" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <div className="cheat-sheet-scroll" tabIndex={0} role="region" aria-label="Shortcut list">
          <dl className="cheat-sheet-list">
            {KEYBOARD_BINDINGS.map((binding) => (
              <div className="cheat-sheet-row" key={binding.accelerator}>
                <dt>{binding.label}</dt>
                <dd>
                  <kbd>{binding.accelerator}</kbd>
                </dd>
              </div>
            ))}
            <div className="cheat-sheet-row">
              <dt>
                Start the new chat in the background
                <small>Settings → General</small>
              </dt>
              <dd>
                <kbd>{formatChord(backgroundSend)}</kbd>
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}
