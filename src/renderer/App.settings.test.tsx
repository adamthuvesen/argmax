import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import type { DashboardSnapshot } from "../shared/types.js";
import { ACCENT_STORAGE_KEY } from "./lib/accent.js";
import { CHAT_WIDTH_KEY } from "./lib/chatWidth.js";
import { BROWSER_THEME_STORAGE_KEY } from "./lib/browserTheme.js";
import { LAUNCH_MODEL_KEY } from "./lib/launchModelPreference.js";
import {
  CHAT_VERBOSITY_KEY,
  ESCAPE_STOPS_CHAT_KEY,
  FOLLOW_UP_DELIVERY_KEY,
  COMPOSER_CONTEXT_INDICATOR_KEY,
  TURN_REVERT_ENABLED_KEY,
  DESKTOP_NOTIFICATIONS_KEY,
  FAST_MODE_KEY,
  GOAL_ENABLED_KEY,
  PR_MILESTONE_CELEBRATION_KEY,
  RANDOM_SESSION_ICON_KEY,
  SIDEBAR_TIMESTAMPS_KEY,
} from "./lib/uiPreferences.js";
import { WINDOW_TRANSLUCENCY_KEY, WINDOW_TRANSLUCENT_KEY } from "./lib/windowTranslucency.js";
import { USER_BUBBLE_TINT_STORAGE_KEY } from "./lib/userBubbleTint.js";
import {
  diagnosticsStub,
  launchProvider,
  listDetectedIdes,
  mockDashboardSnapshot,
  openInIde,
  providersDiscover,
  closeSettings,
  dashboardDeltaListener,
  openSettings,
  agentToolsStub,
  setBrowserToolsStub,
  setNotificationsEnabledStub,
  setupAppTestMocks,
  snapshot,
  testNotificationStub,
} from "../test/appTestHarness.js";

async function openArgmaxMenu(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Argmax menu" }));
  return screen.findByRole("menu", { name: "Argmax menu" });
}

// The default IDE action lives in the session row's right-click menu; discovery is
// async, so wait for the item to come out of its "no IDEs yet" disabled state.
async function openIdeMenu(): Promise<HTMLElement> {
  fireEvent.contextMenu(screen.getByRole("button", { name: "Build dashboard" }));
  const ideItem = await screen.findByRole("menuitem", { name: /^Open in (?!New Window)/ });
  await waitFor(() => expect(ideItem).not.toBeDisabled());
  fireEvent.click(ideItem);
  return ideItem;
}

describe("App settings", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    setupAppTestMocks();
  });

  it("opens the settings page from the sidebar and lets the user close it", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings();

    expect(
      await screen.findByRole("complementary", { name: "Settings groups" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "General" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Startup" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Notifications" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Handoff" })).toBeInTheDocument();
    // The app sidebar yields its column to the settings rail.
    expect(screen.queryByRole("button", { name: "Build dashboard" })).not.toBeInTheDocument();
    // The launcher prompt is hidden while the settings panel is showing.
    expect(screen.queryByLabelText("Task prompt")).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: ",", metaKey: true });
    expect(await screen.findByLabelText("Task prompt")).toBeInTheDocument();
  });

  it("lands on the named Settings section and keeps the title for the first section", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings();
    const search = await screen.findByRole("searchbox", { name: "Search settings" });
    const scroller = screen.getByTestId("work-scroll");
    const notifications = screen.getByRole("region", { name: "Notifications" });
    // Let the group-opening frame reset the scroll position before simulating a jump.
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    // A previous jump has already scrolled the panel. Keep the next jump
    // inside it, even when the target is too close to the end to align.
    scroller.scrollTop = 90;
    notifications.style.scrollMarginTop = "54px";
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 20, 800, 600));
    vi.spyOn(notifications, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 487, 720, 140));
    const reveal = vi.spyOn(notifications, "scrollIntoView");

    fireEvent.change(search, { target: { value: "test notification" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Test notification General · Notifications" }),
    );
    await waitFor(() =>
      expect(within(notifications).getByRole("heading", { level: 2 })).toHaveFocus(),
    );
    expect(scroller.scrollTop).toBe(90 + 487 - 20 - 54);
    expect(reveal).not.toHaveBeenCalled();

    scroller.scrollTop = 320;
    fireEvent.change(search, { target: { value: "background shortcut" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Start in background shortcut General · Startup" }),
    );
    const heading = screen.getByRole("heading", { name: "Startup", level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(scroller.scrollTop).toBe(0);
  });

  it("opens command palette and keyboard shortcuts from the identity menu", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    let menu = await openArgmaxMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Command Palette/ }));
    await act(async () => {});
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument(),
    );

    menu = await openArgmaxMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Keyboard Shortcuts/ }));
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("deep-links providers, diagnostics, and about from the identity menu", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    let menu = await openArgmaxMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Providers/ }));
    expect(
      await screen.findByRole("complementary", { name: "Settings groups" }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Providers" })).toBeInTheDocument();

    await closeSettings();
    menu = await openArgmaxMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Diagnostics & Logs/ }));
    expect(await screen.findByRole("heading", { name: "Diagnostics" })).toBeInTheDocument();
    assert(window.argmax);
    const openPath = vi.spyOn(window.argmax.system, "openPath");
    const openArchives = await screen.findByRole("button", { name: "Open archived workspaces" });
    await waitFor(() => expect(openArchives).toBeEnabled());
    fireEvent.click(openArchives);
    await waitFor(() => expect(openPath).toHaveBeenCalledWith({ path: "/tmp/workspace-archive" }));
    expect(screen.queryByText("/tmp/workspace-archive")).not.toBeInTheDocument();
    openPath.mockRestore();

    await closeSettings();
    menu = await openArgmaxMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /About Argmax/ }));
    expect(await screen.findByRole("heading", { name: "About" })).toBeInTheDocument();
    expect(screen.getByText("Claude · Codex · Cursor · OpenCode · Grok")).toBeInTheDocument();
  });

  it("forces a provider re-probe on the first Refresh, even when boot discovery was kept", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    const menu = await openArgmaxMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Providers/ }));
    const refresh = await screen.findByRole("button", { name: "Refresh provider discovery" });
    await waitFor(() => expect(refresh).toBeEnabled());
    fireEvent.click(refresh);
    await waitFor(() => expect(providersDiscover).toHaveBeenLastCalledWith(true));
  });

  // The report is nine `COUNT(*)` scans over the whole database, so it belongs
  // to the one group that shows it — collecting it on every open is what made
  // Settings take a second and a half to appear.
  it("collects diagnostics only for the group that shows them", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("General");
    expect(diagnosticsStub).not.toHaveBeenCalled();

    await closeSettings();
    const menu = await openArgmaxMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Diagnostics & Logs/ }));
    await screen.findByRole("heading", { name: "Diagnostics" });
    await waitFor(() => expect(diagnosticsStub).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByRole("heading", { name: "SQLite readers" })).toBeInTheDocument();
    expect(screen.getByText("1 active of 4 · peak 3 · 2 idle")).toBeInTheDocument();
  });

  it("resets the reused workspace scroller when opening settings", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    const scroller = screen.getByTestId("work-scroll");
    scroller.scrollTop = 96;

    await openSettings();

    const settingsScroller = screen.getByTestId("work-scroll");
    expect(settingsScroller).toBe(scroller);
    expect(settingsScroller).toHaveClass("settings-scroll");
    expect(settingsScroller.scrollTop).toBe(0);
  });

  it("toggles settings with Cmd+, including from the focused launcher prompt", async () => {
    render(<App />);

    const prompt = await screen.findByLabelText("Task prompt");
    prompt.focus();
    fireEvent.keyDown(prompt, { key: ",", metaKey: true });

    expect(
      await screen.findByRole("complementary", { name: "Settings groups" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: ",", metaKey: true });
    expect(await screen.findByLabelText("Task prompt")).toBeInTheDocument();
  });

  it("settings Default model label is wired to the custom picker via htmlFor/id", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("Agents");
    await screen.findByRole("heading", { name: "Defaults" });

    // getByLabelText only resolves the trigger when label.htmlFor matches the
    // picker button's id — i.e. the wiring is correct end-to-end.
    const trigger = screen.getByLabelText("Default model");
    expect(trigger.tagName).toBe("BUTTON");
    fireEvent.click(trigger);
    const listbox = await screen.findByRole("listbox", { name: "Default model" });
    expect(listbox).toBeInTheDocument();
    expect(listbox).not.toHaveTextContent("GPT-5.3");
  });

  it("settings Chat detail & verbosity default persists to localStorage", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("Agents");

    const verbosity = await screen.findByRole("slider", { name: "Chat detail & verbosity" });
    expect(verbosity).toHaveValue("2");
    expect(verbosity).toHaveAttribute("max", "4");
    fireEvent.change(verbosity, { target: { value: "1" } });

    await waitFor(() => expect(window.localStorage.getItem(CHAT_VERBOSITY_KEY)).toBe("1"));
  });

  it("defaults working follow-ups to Queue and persists Steer when selected", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("General");

    const setting = await screen.findByRole("radiogroup", { name: "Follow-up while agent works" });
    expect(within(setting).getByRole("radio", { name: "Queue" })).toBeChecked();
    fireEvent.click(within(setting).getByRole("radio", { name: "Steer" }));

    await waitFor(() => expect(window.localStorage.getItem(FOLLOW_UP_DELIVERY_KEY)).toBe("steer"));
  });

  // Toggles whose whole contract is "off until you turn it on, and it sticks".
  // A preference that also changes something on screen gets its own test.
  it.each([
    ["Appearance", "Layout", "Celebrate PR milestones", PR_MILESTONE_CELEBRATION_KEY],
    ["General", "Startup", "Random icon for new chats", RANDOM_SESSION_ICON_KEY],
    ["General", "Startup", "Escape stops a running chat", ESCAPE_STOPS_CHAT_KEY],
  ] as const)(
    "leaves %s → %s's “%s” off until it is turned on",
    async (group, heading, label, key) => {
      render(<App />);
      await screen.findByRole("button", { name: "Build dashboard" });

      await openSettings(group);
      await screen.findByRole("heading", { name: heading });

      const toggle = screen.getByRole("checkbox", { name: label });
      expect(toggle).not.toBeChecked();

      fireEvent.click(toggle);
      await waitFor(() => expect(window.localStorage.getItem(key)).toBe("true"));
    },
  );

  it("disables the composer context indicator by default and persists turning it on", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Layout" });

    const toggle = screen.getByRole("checkbox", { name: "Context indicator in composer" });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(window.localStorage.getItem(COMPOSER_CONTEXT_INDICATOR_KEY)).toBe("true"),
    );

    await closeSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));
    await screen.findByText("Dashboard ready.");
    await act(async () => {
      dashboardDeltaListener?.({
        sessions: [{ ...snapshot.sessions[0], contextTokens: 10_000, contextWindow: 100_000 }],
      });
      await Promise.resolve();
    });
    expect(
      await screen.findByRole("button", {
        name: "Context window 10% full — 10,000 of 100,000 tokens",
      }),
    ).toBeInTheDocument();
  });

  it("keeps the window opaque by default and persists its translucency settings", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    const root = document.documentElement;
    const shell = screen.getByRole("main");
    expect(root).not.toHaveAttribute("data-window-translucent");

    await openSettings("Appearance");
    const toggle = screen.getByRole("checkbox", { name: "Translucent window" });
    const slider = screen.getByRole("slider", { name: "Window translucency" });
    expect(toggle).not.toBeChecked();
    expect(slider).toBeDisabled();
    expect(slider).toHaveValue("30");

    fireEvent.click(toggle);
    expect(root).toHaveAttribute("data-window-translucent", "true");
    expect(slider).toBeEnabled();

    fireEvent.change(slider, { target: { value: "50" } });
    await waitFor(() => {
      expect(window.localStorage.getItem(WINDOW_TRANSLUCENT_KEY)).toBe("true");
      expect(window.localStorage.getItem(WINDOW_TRANSLUCENCY_KEY)).toBe("50");
      expect(root.style.getPropertyValue("--window-translucency")).toBe("50%");
    });

    await closeSettings();
    expect(root).toHaveAttribute("data-window-translucent", "true");
    // The sidebar stays in the grid: the desktop shows through its column, so
    // the workspace never has to make room for an overlay.
    expect(shell.style.gridTemplateColumns).toBe("272px minmax(0, 1fr)");

    await openSettings("Appearance");
    fireEvent.click(screen.getByRole("checkbox", { name: "Translucent window" }));
    await closeSettings();
    expect(root).not.toHaveAttribute("data-window-translucent");
    expect(root.style.getPropertyValue("--window-translucency")).toBe("");
  });

  it("shows the fox by default and hides every mascot when turned off", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    expect(screen.getAllByRole("img", { name: /^Fox mascot/ }).length).toBeGreaterThan(0);

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Layout" });

    const toggle = screen.getByRole("checkbox", { name: "Fox mascot" });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() => expect(window.localStorage.getItem("argmax.mascot.visible")).toBe("false"));
    expect(screen.queryByRole("img", { name: /^Fox mascot/ })).toBeNull();
  });

  it("keeps goals and turn revert on by default and persists turning them off", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Agents");
    await screen.findByRole("heading", { name: "Conversation" });

    const goals = screen.getByRole("checkbox", { name: "Goals" });
    const revert = screen.getByRole("checkbox", { name: "Revert to a turn" });
    expect(goals).toBeChecked();
    expect(revert).toBeChecked();

    fireEvent.click(goals);
    await waitFor(() => expect(window.localStorage.getItem(GOAL_ENABLED_KEY)).toBe("false"));

    fireEvent.click(revert);
    await waitFor(() => expect(window.localStorage.getItem(TURN_REVERT_ENABLED_KEY)).toBe("false"));
  });

  it("reads the browser-tools setting from the app and writes the change back", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Agents");
    await screen.findByRole("heading", { name: "Tools" });
    expect(agentToolsStub).toHaveBeenCalled();

    const toggle = screen.getByRole("checkbox", { name: "Browser tools" });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() => expect(setBrowserToolsStub).toHaveBeenCalledWith({ enabled: false }));
    expect(toggle).not.toBeChecked();
  });

  it("toasts a failed browser-tools save and restores the toggle", async () => {
    setBrowserToolsStub.mockRejectedValueOnce(new Error("no database"));
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Agents");
    await screen.findByRole("heading", { name: "Tools" });

    const toggle = screen.getByRole("checkbox", { name: "Browser tools" });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(await screen.findByRole("status")).toHaveTextContent("no database");
  });

  it("hides the goal turn budget when goals are off", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Agents");
    await screen.findByRole("heading", { name: "Conversation" });
    expect(screen.getByRole("slider", { name: "Turns a goal may spend" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Goals" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("slider", { name: "Turns a goal may spend" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("enables desktop notifications by default and persists turning them off", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings();
    await screen.findByRole("heading", { name: "Notifications" });

    const toggle = screen.getByRole("checkbox", { name: "Notify when agent finishes" });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(window.localStorage.getItem(DESKTOP_NOTIFICATIONS_KEY)).toBe("false"),
    );
    expect(setNotificationsEnabledStub).toHaveBeenCalledWith(false);
  });

  it("sends a test desktop notification and displays confirmation status", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings();
    await screen.findByRole("heading", { name: "Notifications" });

    const testBtn = screen.getByRole("button", { name: "Send test notification" });
    fireEvent.click(testBtn);

    expect(testNotificationStub).toHaveBeenCalled();
    expect(await screen.findByRole("status")).toHaveTextContent("Test notification sent");
  });

  it("disables Open in IDE when the workspace has no path yet", async () => {
    listDetectedIdes.mockResolvedValue([
      {
        id: "vscode",
        label: "VS Code",
        appPath: "/Applications/Visual Studio Code.app",
        hasCli: true,
      },
    ]);
    const pathless: DashboardSnapshot = {
      ...snapshot,
      workspaces: snapshot.workspaces.map((workspace) => ({ ...workspace, path: "" })),
    };
    mockDashboardSnapshot(pathless);

    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    fireEvent.contextMenu(screen.getByRole("button", { name: "Build dashboard" }));
    const ideItem = await screen.findByRole("menuitem", { name: /^Open in (?!New Window)/ });
    expect(ideItem).toBeDisabled();
    expect(ideItem).toHaveAttribute("title", "Worktree not ready yet");
  });

  it("auto-opens the only detected GUI IDE when none is stored", async () => {
    listDetectedIdes.mockResolvedValue([
      { id: "windsurf", label: "Windsurf", appPath: "/Applications/Windsurf.app", hasCli: false },
      {
        id: "terminal",
        label: "Terminal",
        appPath: "/System/Applications/Utilities/Terminal.app",
        hasCli: false,
      },
    ]);

    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    const ideItem = await openIdeMenu();
    expect(ideItem).toHaveAccessibleName("Open in Windsurf");

    await waitFor(() => expect(openInIde).toHaveBeenCalledTimes(1));
    expect(openInIde).toHaveBeenCalledWith({ workspaceId: "workspace-1", ide: "windsurf" });
  });

  it("opens the default IDE from the right-click menu without changing the stored default", async () => {
    window.localStorage.setItem("argmax.defaultIde", "vscode");

    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openIdeMenu();

    await waitFor(() => expect(openInIde).toHaveBeenCalledTimes(1));
    expect(openInIde).toHaveBeenCalledWith({ workspaceId: "workspace-1", ide: "vscode" });
    expect(window.localStorage.getItem("argmax.defaultIde")).toBe("vscode");
  });

  it("settings Handoff group writes the chosen default IDE to localStorage", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings();
    await screen.findByRole("heading", { name: "Handoff" });

    const trigger = screen.getByRole("button", { name: "Default IDE" });
    expect(trigger.tagName).toBe("BUTTON");
    fireEvent.click(trigger);
    const listbox = await screen.findByRole("listbox", { name: "Default IDE" });
    fireEvent.click(within(listbox).getByRole("button", { name: "Cursor" }));

    await waitFor(() => expect(window.localStorage.getItem("argmax.defaultIde")).toBe("cursor"));

    fireEvent.click(trigger);
    fireEvent.click(
      within(await screen.findByRole("listbox", { name: "Default IDE" })).getByRole("button", {
        name: "Ask each time",
      }),
    );

    // "Ask each time" persists the explicit "none" sentinel — a missing key now
    // means the factory default (Cursor), so removal would silently re-pin it.
    await waitFor(() => expect(window.localStorage.getItem("argmax.defaultIde")).toBe("none"));
  });

  it("settings Permissions section persists the chosen mode and propagates it through the next launch", async () => {
    providersDiscover.mockResolvedValue([
      {
        provider: "claude",
        displayName: "Claude Code",
        binaryName: "claude",
        installed: true,
        binaryPath: "/usr/local/bin/claude",
        version: "1.2.3",
        authenticated: true,
        setupGuidance: null,
        approvalSupport: "respondable",
      },
    ]);
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Agents");
    await screen.findByRole("heading", { name: "Permissions" });

    const permissionTrigger = screen.getByRole("button", { name: "Claude tool permissions" });
    expect(permissionTrigger).toHaveTextContent("Provider defaults");
    fireEvent.click(permissionTrigger);
    fireEvent.click(
      within(await screen.findByRole("listbox", { name: "Claude tool permissions" })).getByRole(
        "button",
        {
          name: "Ask for approval",
        },
      ),
    );
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem("argmax.providerPermissionModes")!)).toEqual(
        expect.objectContaining({ claude: "ask-each-time", codex: "provider-defaults" }),
      ),
    );

    // Toggle Settings closed to get back to the launcher.
    fireEvent.keyDown(document, { key: ",", metaKey: true });

    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Gate this run" },
    });
    fireEvent.click(screen.getByTitle("Send prompt"));

    await waitFor(() =>
      expect(launchProvider).toHaveBeenCalledWith(
        expect.objectContaining({ permissionMode: "ask-each-time" }),
      ),
    );
  });

  it.each([
    ["claude", "claude-opus-5-5", "auto-approve"],
    ["codex", "gpt-6.1-sol", "provider-defaults"],
  ] as const)(
    "keeps provider choices independent after reload and launches %s with its own policy",
    async (provider, modelId, permissionMode) => {
      window.localStorage.setItem("argmax.permissionMode", "auto-approve");
      window.localStorage.setItem(LAUNCH_MODEL_KEY, JSON.stringify({ provider, modelId }));
      render(<App />);
      await screen.findByRole("button", { name: "Build dashboard" });
      await openSettings("Agents");
      expect(screen.getByRole("button", { name: "Claude tool permissions" })).toHaveTextContent(
        "Full access",
      );
      fireEvent.click(screen.getByRole("button", { name: "Codex tool permissions" }));
      fireEvent.click(
        within(await screen.findByRole("listbox", { name: "Codex tool permissions" })).getByRole(
          "button",
          {
            name: "Provider defaults",
          },
        ),
      );
      await waitFor(() =>
        expect(window.argmax!.system.setDefaultAgent).toHaveBeenLastCalledWith(
          expect.objectContaining({
            permissionModes: {
              claude: "auto-approve",
              codex: "provider-defaults",
              cursor: "auto-approve",
              opencode: "auto-approve",
              grok: "auto-approve",
            },
          }),
        ),
      );
      cleanup();
      render(<App />);
      await screen.findByRole("button", { name: "Codex tool permissions" });
      expect(screen.getByRole("button", { name: "Claude tool permissions" })).toHaveTextContent(
        "Full access",
      );
      expect(screen.getByRole("button", { name: "Codex tool permissions" })).toHaveTextContent(
        "Provider defaults",
      );
      fireEvent.keyDown(document, { key: ",", metaKey: true });
      fireEvent.change(await screen.findByLabelText("Task prompt"), {
        target: { value: "Use this provider policy" },
      });
      fireEvent.click(screen.getByTitle("Send prompt"));
      await waitFor(() =>
        expect(launchProvider).toHaveBeenCalledWith(
          expect.objectContaining({ provider, permissionMode }),
        ),
      );
    },
  );

  it("launches a Router pick without a permission mode, so the routed provider's applies", async () => {
    window.argmax!.settings.routing = () =>
      Promise.resolve({ enabled: true, keyHint: "abcd", projectCheck: "switch" });
    window.localStorage.setItem(
      LAUNCH_MODEL_KEY,
      JSON.stringify({ provider: "claude", modelId: "claude-opus-5-5", autoTier: "balanced" }),
    );
    render(<App />);
    fireEvent.change(await screen.findByLabelText("Task prompt"), {
      target: { value: "Route this run" },
    });
    fireEvent.click(screen.getByTitle("Send prompt"));

    await waitFor(() =>
      expect(launchProvider).toHaveBeenCalledWith(
        expect.objectContaining({ autoTier: "balanced", permissionMode: null }),
      ),
    );
  });

  it("keeps the pinned default agent model when the launcher switches to a Router row", async () => {
    window.argmax!.settings.routing = () =>
      Promise.resolve({ enabled: true, keyHint: "abcd", projectCheck: "switch" });
    window.localStorage.setItem(
      LAUNCH_MODEL_KEY,
      JSON.stringify({ provider: "claude", modelId: "claude-sonnet-5-6" }),
    );
    const save = vi.mocked(window.argmax!.system.setDefaultAgent);
    render(<App />);
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ modelId: "claude-sonnet-5-6" }),
      ),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Switch model" }));
    fireEvent.click(
      within(await screen.findByRole("listbox", { name: "Switch model" })).getByRole("button", {
        name: "Router Balance",
      }),
    );

    await waitFor(() =>
      expect(window.localStorage.getItem(LAUNCH_MODEL_KEY)).toContain("balanced"),
    );
    for (const [input] of save.mock.calls) expect(input.modelLabel).not.toBe("Router Balance");
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ modelLabel: "Sonnet 5.6", modelId: "claude-sonnet-5-6" }),
    );
  });

  it("toasts a failed host defaults save and retries the current preference", async () => {
    const save = vi.mocked(window.argmax!.system.setDefaultAgent);
    save.mockRejectedValueOnce(new Error("DEFAULT_AGENT_WRITE"));
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("Agents");
    const toastText = await screen.findByText(
      /Scheduled and automatic chats still use the previous settings/,
    );
    const toast = screen.getByTestId("toast");
    expect(toast).toHaveAttribute("role", "status");
    expect(toast).toContainElement(toastText);
    expect(screen.getByText("Default settings are not saved.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry saving defaults" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry saving defaults" })).toBeNull(),
    );
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        permissionModes: {
          claude: "provider-defaults",
          codex: "provider-defaults",
          cursor: "provider-defaults",
          opencode: "provider-defaults",
          grok: "provider-defaults",
        },
      }),
    );
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("serializes host defaults writes so an older preference cannot win", async () => {
    const save = vi.mocked(window.argmax!.system.setDefaultAgent);
    let finishFirst!: (result: { ok: true }) => void;
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("Agents");
    fireEvent.click(screen.getByRole("button", { name: "Claude tool permissions" }));
    fireEvent.click(
      within(await screen.findByRole("listbox", { name: "Claude tool permissions" })).getByRole(
        "button",
        {
          name: "Full access",
        },
      ),
    );
    expect(save).toHaveBeenCalledTimes(1);
    finishFirst({ ok: true });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        permissionModes: {
          claude: "auto-approve",
          codex: "provider-defaults",
          cursor: "provider-defaults",
          opencode: "provider-defaults",
          grok: "provider-defaults",
        },
      }),
    );
  });

  it.each([
    ["codex", "gpt-6.2-sol", true, "gpt-6.2-sol"],
    ["claude", "claude-opus-5-6", false, "claude-opus-5-6"],
    ["claude", "claude-opus-5-5", false, "claude-opus-5-6"],
    ["claude", "claude-sonnet-5-6", false, "claude-sonnet-5-6"],
  ] as const)(
    "settings Fast mode persists and gates the next %s launch",
    async (provider, modelId, fastMode, expectedModelId) => {
      window.localStorage.setItem(LAUNCH_MODEL_KEY, JSON.stringify({ provider, modelId }));
      render(<App />);
      await screen.findByRole("button", { name: "Build dashboard" });

      await openSettings("Agents");
      await screen.findByRole("heading", { name: "Defaults" });

      const toggle = screen.getByRole("checkbox", { name: "Fast mode" });
      expect(toggle).not.toBeChecked();

      fireEvent.click(toggle);
      await waitFor(() => expect(window.localStorage.getItem(FAST_MODE_KEY)).toBe("true"));

      fireEvent.keyDown(document, { key: ",", metaKey: true });
      fireEvent.change(await screen.findByLabelText("Task prompt"), {
        target: { value: "Launch quickly" },
      });
      fireEvent.click(screen.getByTitle("Send prompt"));

      await waitFor(() =>
        expect(launchProvider).toHaveBeenCalledWith(
          expect.objectContaining({ provider, modelId: expectedModelId, fastMode }),
        ),
      );
    },
  );

  it.each([
    ["System Sans (SF Pro)", "system"],
    ["DM Sans", "dm-sans"],
  ])("settings Appearance page switches to %s and persists it", async (label, id) => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Theme" });

    fireEvent.click(screen.getByRole("button", { name: "Font family" }));
    fireEvent.click(screen.getByRole("button", { name: label }));

    await waitFor(() => expect(window.localStorage.getItem("argmax.font.family")).toBe(id));
    expect(document.documentElement.getAttribute("data-font")).toBe(id);
    expect(window.localStorage.getItem("argmax.font.scale")).toBe("6");
    expect(document.documentElement.getAttribute("data-font-size")).toBe("6");
  });

  it("finds the opt-in sidebar timestamps in Settings and restores them across launches", async () => {
    const first = render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    const age = () =>
      within(screen.getByRole("button", { name: "Build dashboard" })).queryByText(
        /^(?:now|\d+[mhdwy])$/,
      );
    expect(age()).toBeNull();
    await openSettings();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search settings" }), {
      target: { value: "timestamps" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Show sidebar timestamps Appearance · Layout" }),
    );
    const toggle = await screen.findByRole("checkbox", { name: "Show sidebar timestamps" });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(window.localStorage.getItem(SIDEBAR_TIMESTAMPS_KEY)).toBe("true");
    await closeSettings();
    expect(age()).toBeInTheDocument();
    first.unmount();

    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    expect(age()).toBeInTheDocument();
    await openSettings("Appearance");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show sidebar timestamps" }));
    await closeSettings();
    expect(window.localStorage.getItem(SIDEBAR_TIMESTAMPS_KEY)).toBe("false");
    expect(age()).toBeNull();
  });

  it("follows system theme changes without persisting untouched defaults", async () => {
    const query = "(prefers-color-scheme: dark)";
    const media = window.matchMedia(query);
    const events = new EventTarget();
    media.addEventListener = events.addEventListener.bind(events);
    media.removeEventListener = events.removeEventListener.bind(events);
    let dark = false;
    Object.defineProperty(media, "matches", { get: () => dark });
    const match = window.matchMedia;
    const spy = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((q) => (q === query ? media : match(q)));
    try {
      render(<App />);
      await screen.findByRole("button", { name: "Build dashboard" });
      const levels = () => {
        const { theme, backgroundIntensity, sidebarIntensity, contrast } =
          document.documentElement.dataset;
        return [theme, backgroundIntensity, sidebarIntensity, contrast];
      };
      expect(levels()).toEqual(["light", "90", "75", "50"]);
      dark = true;
      act(() => {
        events.dispatchEvent(new Event("change"));
      });
      expect(levels()).toEqual(["dark", "75", "91", "20"]);
      dark = false;
      act(() => {
        events.dispatchEvent(new Event("change"));
      });
      expect(levels()).toEqual(["light", "90", "75", "50"]);
      for (const name of ["background", "sidebar", "contrast"]) {
        for (const suffix of ["", ".light", ".dark"]) {
          expect(window.localStorage.getItem(`argmax.${name}.level${suffix}`)).toBeNull();
        }
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps older shared choices until a slider changes or its theme is reset", async () => {
    window.localStorage.setItem("argmax.background.level", "100");
    window.localStorage.setItem("argmax.sidebar.level", "62");
    window.localStorage.setItem("argmax.contrast.level", "0");
    window.localStorage.setItem("argmax.font.family", "system");
    window.localStorage.setItem("argmax.theme.mode", "dark");
    const first = render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("Appearance");
    const levels = () =>
      ["Background intensity", "Sidebar intensity", "Contrast"].map(
        (name) => screen.getByRole<HTMLInputElement>("slider", { name }).value,
      );
    const switchTo = (name: string) =>
      fireEvent.click(
        within(screen.getByRole("radiogroup", { name: "Theme" })).getByRole("radio", { name }),
      );
    expect(levels()).toEqual(["100", "62", "0"]);
    fireEvent.click(screen.getByRole("button", { name: "Reset dark theme levels" }));
    expect(levels()).toEqual(["75", "91", "20"]);
    switchTo("Light");
    expect(levels()).toEqual(["100", "62", "0"]);
    fireEvent.click(screen.getByRole("button", { name: "Reset light theme levels" }));
    expect(levels()).toEqual(["90", "75", "50"]);
    fireEvent.change(screen.getByRole("slider", { name: "Background intensity" }), {
      target: { value: "42" },
    });
    await closeSettings();
    first.unmount();

    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("Appearance");
    expect(levels()).toEqual(["42", "75", "50"]);
    switchTo("Dark");
    expect(levels()).toEqual(["75", "91", "20"]);
    expect(document.documentElement.dataset.font).toBe("system");
    expect(window.localStorage.getItem("argmax.background.level")).toBe("100");
  });

  it("changes the browser theme without changing the app theme", async () => {
    window.localStorage.setItem("argmax.theme.mode", "dark");
    const setBrowserTheme = vi.spyOn(window.argmax!.browser, "setTheme");
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    const browserTheme = screen.getByRole("radiogroup", { name: "Browser theme" });
    fireEvent.click(within(browserTheme).getByRole("radio", { name: "Light" }));

    await waitFor(() => expect(setBrowserTheme).toHaveBeenLastCalledWith("light"));
    expect(window.localStorage.getItem(BROWSER_THEME_STORAGE_KEY)).toBe("light");
    expect(window.localStorage.getItem("argmax.theme.mode")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("persists font heaviness independently of ink and restores it on remount", async () => {
    const view = render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings("Appearance");
    const slider = screen.getByRole("slider", { name: "Font heaviness" });
    expect(slider).toHaveValue("4");
    const ink = document.documentElement.getAttribute("data-ink-strength");
    fireEvent.change(slider, { target: { value: "10" } });
    expect(window.localStorage.getItem("argmax.font.heaviness")).toBe("10");
    expect(document.documentElement.style.getPropertyValue("--font-weight-offset")).toBe("125");
    expect(document.documentElement.getAttribute("data-ink-strength")).toBe(ink);
    view.unmount();
    document.documentElement.style.removeProperty("--font-weight-offset");
    render(<App />);
    await openSettings("Appearance");
    expect(screen.getByRole("slider", { name: "Font heaviness" })).toHaveValue("10");
    expect(document.documentElement.style.getPropertyValue("--font-weight-offset")).toBe("125");
    fireEvent.change(screen.getByRole("slider", { name: "Font heaviness" }), {
      target: { value: "5" },
    });
    expect(document.documentElement.style.getPropertyValue("--font-weight-offset")).toBe("0");
  });

  it("settings Appearance page switches the app font size and persists it", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Theme" });

    const fontSize = screen.getByRole("slider", { name: "App font size" });
    expect(fontSize).toHaveValue("6");

    // The slider reaches past the old 1–5 scale at both ends.
    fireEvent.change(fontSize, { target: { value: "10" } });
    await waitFor(() => expect(window.localStorage.getItem("argmax.font.scale")).toBe("10"));
    expect(document.documentElement.getAttribute("data-font-size")).toBe("10");

    fireEvent.change(fontSize, { target: { value: "1" } });
    await waitFor(() => expect(window.localStorage.getItem("argmax.font.scale")).toBe("1"));
    expect(document.documentElement.getAttribute("data-font-size")).toBe("1");
  });

  it("settings Appearance page sizes agent windows independently of app chrome", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Theme" });

    const appFontSize = screen.getByRole("slider", { name: "App font size" });
    const chatFontSize = screen.getByRole("slider", { name: "Agent window font size" });
    expect(chatFontSize).toHaveValue("6");

    fireEvent.change(chatFontSize, { target: { value: "7" } });
    await waitFor(() => expect(window.localStorage.getItem("argmax.font.scale.chat")).toBe("7"));
    // App chrome must not follow the agent-window size.
    expect(window.localStorage.getItem("argmax.font.scale")).toBe("6");
    expect(document.documentElement.getAttribute("data-font-size")).toBe("6");
    expect(appFontSize).toHaveValue("6");

    fireEvent.change(appFontSize, { target: { value: "5" } });
    await waitFor(() => expect(document.documentElement.getAttribute("data-font-size")).toBe("5"));
    expect(window.localStorage.getItem("argmax.font.scale.chat")).toBe("7");
    expect(chatFontSize).toHaveValue("7");
  });

  it("carries the agent-window size on the session grid, not on app chrome", async () => {
    window.localStorage.setItem("argmax.font.scale.chat", "5");
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Build dashboard" }));

    const grid = await screen.findByRole("group", { name: "Chat panes" });
    expect(grid).toHaveAttribute("data-font-size", "5");
    const composer = await screen.findByRole("form", { name: "Session composer" });
    expect(composer).toContainElement(await screen.findByLabelText("Chat prompt"));
    expect(composer).toHaveAttribute("data-font-size", "5");
    expect(document.documentElement.getAttribute("data-font-size")).toBe("6");
  });

  it("settings Appearance page switches chat width and persists it", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Theme" });

    const chatWidth = screen.getByRole("slider", { name: "Chat width" });
    expect(chatWidth).toHaveValue("3");
    expect(screen.getByRole("main")).toHaveAttribute("data-chat-width", "3");

    fireEvent.change(chatWidth, { target: { value: "1" } });
    await waitFor(() => expect(window.localStorage.getItem(CHAT_WIDTH_KEY)).toBe("1"));
    expect(screen.getByRole("main")).toHaveAttribute("data-chat-width", "1");

    fireEvent.change(chatWidth, { target: { value: "5" } });
    await waitFor(() => expect(window.localStorage.getItem(CHAT_WIDTH_KEY)).toBe("5"));
    expect(screen.getByRole("main")).toHaveAttribute("data-chat-width", "5");
  });

  it("migrates sizes stored by the old three-way settings", async () => {
    // Small/Default/Large sat one step either side of the default: levels 5, 6
    // and 7 on the font scale, 2, 3 and 4 on the chat-width scale.
    window.localStorage.setItem("argmax.font.size", "large");
    window.localStorage.setItem("argmax.font.size.chat", "small");
    window.localStorage.setItem(CHAT_WIDTH_KEY, "wide");
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await waitFor(() => expect(document.documentElement.getAttribute("data-font-size")).toBe("7"));
    expect(screen.getByRole("main")).toHaveAttribute("data-chat-width", "4");
    // The level is written back under the new key, so the legacy value
    // converts on first run.
    await waitFor(() => expect(window.localStorage.getItem("argmax.font.scale")).toBe("7"));
    expect(window.localStorage.getItem("argmax.font.scale.chat")).toBe("5");
    expect(window.localStorage.getItem(CHAT_WIDTH_KEY)).toBe("4");
  });

  it("resets settings scroll when the active Settings sidebar button is clicked again", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });
    await openSettings();

    const settingsScroller = screen.getByTestId("work-scroll");
    expect(settingsScroller).toHaveClass("settings-scroll");
    settingsScroller.scrollTop = 96;

    await openSettings();

    expect(settingsScroller.scrollTop).toBe(0);
  });

  it("migrates a stored 1–5 level onto the 1–10 scale", async () => {
    window.localStorage.setItem("argmax.font.size", "4");
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    // Old level 4 (one step up) becomes new level 7 and persists under the new key.
    expect(document.documentElement.getAttribute("data-font-size")).toBe("7");
    await waitFor(() => expect(window.localStorage.getItem("argmax.font.scale")).toBe("7"));
  });

  it("settings Appearance page renders the Accent picker and persists accent changes", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Theme" });

    const accentPicker = screen.getByRole("radiogroup", { name: "Accent" });
    expect(within(accentPicker).getByRole("radio", { name: "Green" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(accentPicker).getByRole("radio", { name: "Black" })).toBeTruthy();

    fireEvent.click(within(accentPicker).getByRole("radio", { name: "Orange" }));
    await waitFor(() => expect(window.localStorage.getItem(ACCENT_STORAGE_KEY)).toBe("orange"));
    expect(document.documentElement.getAttribute("data-accent")).toBe("orange");

    fireEvent.click(within(accentPicker).getByRole("radio", { name: "Blue" }));
    await waitFor(() => expect(window.localStorage.getItem(ACCENT_STORAGE_KEY)).toBe("blue"));
    expect(document.documentElement.getAttribute("data-accent")).toBe("blue");
  });

  it("settings Appearance page takes user bubbles off the accent and back", async () => {
    window.localStorage.setItem(USER_BUBBLE_TINT_STORAGE_KEY, "accent");
    render(<App />);
    await screen.findByRole("button", { name: "Build dashboard" });

    await openSettings("Appearance");
    await screen.findByRole("heading", { name: "Theme" });

    const tintPicker = screen.getByRole("radiogroup", { name: "Your message bubbles" });
    expect(within(tintPicker).getByRole("radio", { name: "Accent" })).toBeChecked();
    expect(document.documentElement.getAttribute("data-user-bubble")).toBe("accent");

    fireEvent.click(within(tintPicker).getByRole("radio", { name: "Neutral" }));
    await waitFor(() =>
      expect(window.localStorage.getItem(USER_BUBBLE_TINT_STORAGE_KEY)).toBe("neutral"),
    );
    expect(document.documentElement.getAttribute("data-user-bubble")).toBe("neutral");

    fireEvent.click(within(tintPicker).getByRole("radio", { name: "Accent" }));
    await waitFor(() =>
      expect(window.localStorage.getItem(USER_BUBBLE_TINT_STORAGE_KEY)).toBe("accent"),
    );
    expect(document.documentElement.getAttribute("data-user-bubble")).toBe("accent");
  });
});
