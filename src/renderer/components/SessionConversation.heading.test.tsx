import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { baseSession, renderConversation } from "../../test/sessionConversationTestHarness.js";

describe("SessionConversation — header", () => {
  afterEach(cleanup);

  it("shows only the chat title and keeps project and provider in Chat actions", () => {
    renderConversation(baseSession());

    expect(screen.getByRole("button", { name: "Chat actions" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Argmax" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Build dashboard", level: 2 })).toHaveAttribute(
      "title",
      "Build dashboard",
    );
    const header = screen.getByRole("heading", { name: "Build dashboard" }).parentElement!;
    expect(header.textContent).toBe("Build dashboard");
    fireEvent.click(screen.getByRole("button", { name: "Chat actions" }));
    const menu = screen.getByRole("menu", { name: "Chat actions" });
    expect(within(menu).getByText("Argmax · Codex")).toBeVisible();
  });
});
