import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_MARK_STORAGE_KEY,
  resetActivityMarkForTests,
  setActivityMark,
} from "../lib/activityMark.js";
import { ActivityMarkPicker } from "./settings/settingsPrimitives.js";
import { LoadingLine } from "./LoadingLine.js";
import { ThinkingLabel } from "./ThinkingLabel.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  resetActivityMarkForTests();
});

describe("<ThinkingLabel />", () => {
  it.each(["squares", "bars"] as const)(
    "keeps chat text-only while loading uses the selected %s mark",
    (markId) => {
      vi.spyOn(performance, "now").mockReturnValue(0);
      render(
        <>
          <ActivityMarkPicker value="nest" onChange={setActivityMark} />
          <ThinkingLabel />
          <LoadingLine label="Loading projects" />
        </>,
      );
      const thinking = screen.getByLabelText("Thinking");
      const word = screen.getByTestId("thinking-label").textContent;

      fireEvent.click(screen.getByRole("button", { name: "Activity mark" }));
      fireEvent.click(
        screen.getByRole("button", { name: markId[0].toUpperCase() + markId.slice(1) }),
      );

      expect(window.localStorage.getItem(ACTIVITY_MARK_STORAGE_KEY)).toBe(markId);
      expect(within(thinking).queryByTestId("working-nest")).toBeNull();
      expect(
        within(screen.getByRole("status", { name: "Loading projects" })).getByTestId(
          "working-nest",
        ),
      ).toHaveAttribute("data-mark", markId);
      expect(screen.getByTestId("thinking-label")).toHaveTextContent(word ?? "");
      expect(thinking).toHaveTextContent(/^Thinking$/);
    },
  );

  it("stops claiming the beat while it dissolves", () => {
    // The fade keeps the line on screen for 220ms after another line has taken
    // the beat. It is pixels for that stretch and nothing more: a name and a
    // live region there would announce two live lines at once.
    const { rerender } = render(<ThinkingLabel />);
    const word = screen.getByTestId("thinking-label").textContent;
    expect(screen.getByLabelText("Thinking")).toBeInTheDocument();

    rerender(<ThinkingLabel leaving />);

    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
    expect(screen.getByTestId("thinking-indicator")).toHaveAttribute("data-leaving", "true");

    expect(screen.getByTestId("thinking-label").textContent).toBe(word);
  });
});
