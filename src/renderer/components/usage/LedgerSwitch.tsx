import { useLayoutEffect, useRef, type JSX } from "react";
import { showActivityPage, showUsagePage } from "../../state/overlays.js";
import { SegmentedControl } from "../settings/settingsPrimitives.js";

/**
 * Hacking is one sidebar entry with two views — what the agents cost, and
 * what came out the other end — so each view carries the switch to the other
 * where its title would be. Which view is open lives in the overlays store,
 * because both panels stay mounted and only one is on screen.
 */
export type LedgerPage = "usage" | "activity";

const PAGES: ReadonlyArray<{ value: LedgerPage; label: string }> = [
  { value: "usage", label: "Usage" },
  { value: "activity", label: "Activity" },
];

export function LedgerSwitch({
  active,
  visible,
}: {
  active: LedgerPage;
  visible: boolean;
}): JSX.Element {
  const group = useRef<HTMLDivElement>(null);

  // The other panel can still be loading when this switch is hidden. Keep the
  // request on the outgoing switch so leaving Hacking also discards it.
  function select(next: string): void {
    const source = group.current;
    if (source?.contains(document.activeElement)) source.dataset.focusLedger = next;
    if (next === "activity") showActivityPage();
    else showUsagePage();
  }

  useLayoutEffect(() => {
    const target = group.current;
    if (!visible || !target) return;
    const source = target
      .closest(".settings-scroll")
      ?.querySelector<HTMLElement>("[data-focus-ledger]");
    if (!source) return;
    const requested = source.dataset.focusLedger;
    delete source.dataset.focusLedger;
    if (requested !== active) return;
    // A delayed import must not take focus back from a new destination.
    if (document.activeElement === document.body || source.contains(document.activeElement)) {
      target.querySelector<HTMLInputElement>("input:checked")?.focus({ preventScroll: true });
    }
  }, [active, visible]);

  return (
    <div ref={group} className="ledger-switch">
      <SegmentedControl
        ariaLabel="Hacking view"
        name={`hacking-view-${active}`}
        value={active}
        onChange={select}
        options={PAGES}
      />
    </div>
  );
}
