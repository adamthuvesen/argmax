import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { baseSession, renderConversation } from "../../test/sessionConversationTestHarness.js";

describe("SessionConversation — header", () => {
  afterEach(cleanup);

  it("names the chat, keeps the repository secondary and preserves chat actions", () => {
    renderConversation(baseSession());

    expect(screen.getByRole("button", { name: "Chat actions" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Argmax" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Build dashboard", level: 2 })).toHaveAttribute(
      "title",
      "Build dashboard",
    );
    expect(screen.getByTitle("Argmax")).toHaveTextContent("Argmax");
  });
});
