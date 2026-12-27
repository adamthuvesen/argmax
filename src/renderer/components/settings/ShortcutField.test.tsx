import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  backgroundSendChordProblem,
  DEFAULT_BACKGROUND_SEND_SHORTCUT,
} from "../../lib/backgroundSend.js";
import { formatChord } from "../../lib/shortcutChord.js";
import { ShortcutField } from "./ShortcutField.js";

afterEach(cleanup);

function setup(value = DEFAULT_BACKGROUND_SEND_SHORTCUT) {
  const onChange = vi.fn();
  render(
    <ShortcutField
      label="Start in background shortcut"
      description="Send a new chat’s prompt and stay on the draft."
      value={value}
      defaultValue={DEFAULT_BACKGROUND_SEND_SHORTCUT}
      validate={backgroundSendChordProblem}
      onChange={onChange}
    />,
  );
  const button = screen.getByRole("button", {
    name: /start in background shortcut/i,
    pressed: false,
  });
  button.focus();
  return { button, onChange };
}

it.each([false, true])(
  "lets Tab leave recording and clears the conflict on blur (shift=%s)",
  (shiftKey) => {
    const { button, onChange } = setup();
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "k", code: "KeyK", ctrlKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Open command palette");
    expect(fireEvent.keyDown(button, { key: "Tab", shiftKey })).toBe(true);
    fireEvent.blur(button);
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/Open command palette/)).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  },
);

it("keeps the saved key accessible through recording, conflict and retry", () => {
  const { button, onChange } = setup();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(button).toHaveAccessibleDescription(formatChord(DEFAULT_BACKGROUND_SEND_SHORTCUT));
  fireEvent.click(button);
  expect(screen.getByRole("status")).toHaveTextContent(/Esc/);
  fireEvent.keyDown(button, { key: "k", code: "KeyK", metaKey: true });
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("Open command palette");
  fireEvent.keyDown(button, { key: "Enter", code: "Enter", shiftKey: true, altKey: true });
  expect(onChange).toHaveBeenCalledExactlyOnceWith("Alt+Shift+Enter");
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute("aria-pressed", "false");
});

it("consumes Escape without changing the shortcut and returns focus on reset", () => {
  const { button, onChange } = setup("Alt+Shift+Enter");
  fireEvent.click(button);
  expect(fireEvent.keyDown(button, { key: "Escape" })).toBe(false);
  expect(button).toHaveAttribute("aria-pressed", "false");
  expect(onChange).not.toHaveBeenCalled();
  const reset = screen.getByRole("button", { name: /Reset start in background shortcut/ });
  reset.focus();
  fireEvent.click(reset);
  expect(onChange).toHaveBeenCalledExactlyOnceWith(DEFAULT_BACKGROUND_SEND_SHORTCUT);
  expect(button).toHaveFocus();
});

it("can reset directly during a conflict without recording the next key", () => {
  const { button, onChange } = setup("Alt+Shift+Enter");
  fireEvent.click(button);
  fireEvent.keyDown(button, { key: "k", code: "KeyK", ctrlKey: true });
  const reset = screen.getByRole("button", { name: /Reset start in background shortcut/ });
  expect(fireEvent.mouseDown(reset)).toBe(false);
  fireEvent.click(reset);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(button).toHaveFocus();
  expect(fireEvent.keyDown(button, { key: "k", code: "KeyK", altKey: true })).toBe(true);
  expect(onChange).toHaveBeenCalledExactlyOnceWith(DEFAULT_BACKGROUND_SEND_SHORTCUT);
});
