import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetBackgroundSendShortcut, writeBackgroundSendShortcut } from "../lib/backgroundSend.js";
import { KEYBOARD_BINDINGS } from "../lib/keyboardBindings.js";
import { formatChord } from "../lib/shortcutChord.js";
import { KeyboardCheatSheet } from "./KeyboardCheatSheet.js";

describe("KeyboardCheatSheet", () => {
  afterEach(() => cleanup());

  it("focuses the close button on open so keyboard users land inside the dialog", () => {
    const onClose = vi.fn();
    render(<KeyboardCheatSheet open={true} onClose={onClose} />);
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("does not show menu commands without a keyboard shortcut", () => {
    const onClose = vi.fn();
    render(<KeyboardCheatSheet open={true} onClose={onClose} />);
    expect(screen.queryByText("Check for Updates")).not.toBeInTheDocument();
  });

  it("closes on Escape even when focus is in a typing target outside the dialog", () => {
    const onClose = vi.fn();
    // External textarea simulating the chat composer holding focus when the
    // cheat sheet is opened via the native menu. Previously useOverlays's
    // typing-target guard kept Esc inside the textarea instead of dismissing
    // the cheat sheet.
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    textarea.focus();
    try {
      render(<KeyboardCheatSheet open={true} onClose={onClose} />);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      document.body.removeChild(textarea);
    }
  });

  it("closes on outside (overlay) mousedown", () => {
    const onClose = vi.fn();
    render(<KeyboardCheatSheet open={true} onClose={onClose} />);
    // mousedown on the overlay backdrop (outside the inner .cheat-sheet ref)
    const overlay = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.mouseDown(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the shortcut list keyboard reachable and wraps focus at both ends", () => {
    render(<KeyboardCheatSheet open={true} onClose={vi.fn()} />);
    const close = screen.getByRole("button", { name: "Close" });
    const list = screen.getByRole("region", { name: "Shortcut list" });
    expect(list).toHaveAttribute("tabindex", "0");
    expect(close).toHaveFocus();
    expect(fireEvent.keyDown(close, { key: "Tab" })).toBe(true);
    list.focus();
    expect(fireEvent.keyDown(list, { key: "Tab" })).toBe(false);
    expect(close).toHaveFocus();
    expect(fireEvent.keyDown(close, { key: "Tab", shiftKey: true })).toBe(false);
    expect(list).toHaveFocus();
  });

  it("pairs each command with its key in menu order and updates the custom shortcut", () => {
    render(<KeyboardCheatSheet open={true} onClose={vi.fn()} />);
    const list = within(screen.getByRole("region", { name: "Shortcut list" }));
    const labels = list.getAllByRole("term");
    const keys = list.getAllByRole("definition");
    expect(labels).toHaveLength(KEYBOARD_BINDINGS.length + 1);
    expect(keys).toHaveLength(labels.length);
    KEYBOARD_BINDINGS.forEach(({ label, accelerator }, index) => {
      expect(labels[index]).toHaveTextContent(label);
      expect(keys[index]).toHaveTextContent(accelerator);
    });
    expect(labels.at(-1)).toHaveTextContent("Start the new chat in the background");
    try {
      act(() => writeBackgroundSendShortcut("Alt+Shift+Enter"));
      expect(keys.at(-1)).toHaveTextContent(formatChord("Alt+Shift+Enter"));
    } finally {
      act(() => resetBackgroundSendShortcut());
    }
  });

  it("restores focus to the previously focused element on close", () => {
    const onClose = vi.fn();
    const trigger = document.createElement("button");
    trigger.textContent = "Open cheat sheet";
    document.body.appendChild(trigger);
    trigger.focus();
    try {
      const { rerender } = render(<KeyboardCheatSheet open={true} onClose={onClose} />);
      // Now the close button is focused.
      expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
      rerender(<KeyboardCheatSheet open={false} onClose={onClose} />);
      expect(trigger).toHaveFocus();
    } finally {
      document.body.removeChild(trigger);
    }
  });
});
