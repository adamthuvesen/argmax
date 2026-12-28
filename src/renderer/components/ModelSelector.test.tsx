import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { optionName } from "../../test/optionName.js";
import {
  PROVIDER_MODELS,
  reasoningEffortsForModel,
  isPickerModel,
  type ProviderModelSelection,
} from "../../shared/providerModels.js";
import { LAUNCH_MODEL_RECENCY_KEY } from "../lib/launchModelPreference.js";
import { LaunchModelSelector, ModelSelector, type ProviderAvailability } from "./ModelSelector.js";
import { effortLabel, autoTierSelection, type ModelPickerSelection } from "../lib/models.js";

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(LAUNCH_MODEL_RECENCY_KEY);
});

const HAIKU: ProviderModelSelection = { label: "Haiku 5.5", modelId: "claude-haiku-5-5" };
const OPUS_MEDIUM: ProviderModelSelection = {
  label: "Opus 5.6",
  modelId: "claude-opus-5-6",
  reasoningEffort: "medium",
};

function openClaudePicker(value: ProviderModelSelection = HAIKU): ReturnType<typeof vi.fn> {
  const onChange = vi.fn();
  render(
    <ModelSelector ariaLabel="Chat model" provider="claude" value={value} onChange={onChange} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Chat model" }));
  return onChange;
}

describe("ModelSelector — one row per model", () => {
  it.each([
    ["codex", "GPT-6.3 Astra", "gpt-6.3-astra"],
    ["codex", "GPT-6.2 Sol", "gpt-6.2-sol"],
    ["codex", "GPT-6.1 Terra", "gpt-6.1-terra"],
    ["codex", "GPT-6 Luna", "gpt-6-luna"],
    ["cursor", "GPT-6.3 Astra (Cursor)", "gpt-6.3-astra-medium"],
    ["cursor", "GPT-6.2 Sol (Cursor)", "gpt-6.2-sol-medium"],
    ["cursor", "GPT-6.1 Terra (Cursor)", "gpt-6.1-terra-medium"],
    ["cursor", "GPT-6 Luna (Cursor)", "gpt-6-luna-medium"],
    ["cursor", "Claude Opus 5.6 (Cursor)", "claude-opus-5-6-medium"],
    ["cursor", "Claude Sonnet 5.6 (Cursor)", "claude-sonnet-5-6-medium"],
    ["cursor", "Claude Fable 5.2 (Cursor)", "claude-fable-5-2-medium"],
    ["cursor", "Gemini Helium (Cursor)", "gemini-helium-medium"],
    ["claude", "Fable 5.2", "claude-fable-5-2"],
    ["claude", "Opus 5.6", "claude-opus-5-6"],
    ["claude", "Sonnet 5.6", "claude-sonnet-5-6"],
  ] as const)("launch picker selects %s %s by its pinned id", (provider, label, modelId) => {
    const onChange = vi.fn();
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        value={{ provider: "claude", ...OPUS_MEDIUM }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(onChange).toHaveBeenCalledWith({ provider, label, modelId, reasoningEffort: "medium" });
  });

  it("picking a model row selects it with the default Medium effort", () => {
    const onChange = openClaudePicker();
    fireEvent.click(screen.getByText("Opus 5.6"));
    expect(onChange).toHaveBeenCalledWith({
      label: "Opus 5.6",
      modelId: "claude-opus-5-6",
      reasoningEffort: "medium",
    });
  });

  it("picking a fast model selects it with no effort", () => {
    const onChange = openClaudePicker({
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "high",
    });
    fireEvent.click(screen.getByText("Haiku 5.5"));
    expect(onChange).toHaveBeenCalledWith({ label: "Haiku 5.5", modelId: "claude-haiku-5-5" });
  });

  it("lists only the locked provider's catalog, with no Recent block", () => {
    window.localStorage.setItem(
      LAUNCH_MODEL_RECENCY_KEY,
      JSON.stringify(["claude:claude-haiku-5-5", "codex:gpt-6-luna"]),
    );
    openClaudePicker(OPUS_MEDIUM);

    const list = screen.getByRole("listbox", { name: "Chat model" });
    expect(within(list).queryByText("Recent")).not.toBeInTheDocument();
    expect(
      within(list)
        .getAllByRole("option")
        .map((option) => optionName(option)),
    ).toEqual(["Fable 5.2", "Opus 5.6", "Sonnet 5.6", "Haiku 5.5"]);
  });

  it("shows at most three recent models before the full catalog", () => {
    window.localStorage.setItem(
      LAUNCH_MODEL_RECENCY_KEY,
      JSON.stringify([
        "opencode:openrouter/deepseek/deepseek-v4.1-flash-1017",
        "opencode:openrouter/deepseek/deepseek-v4-pro-0813",
        "opencode:openrouter/moonshotai/kimi-k3",
        "grok:grok-4.7",
        "claude:claude-sonnet-5-5",
        "cursor:grok-4.7-medium",
        "cursor:claude-opus-5-5-medium",
        "codex:gpt-6-luna",
      ]),
    );
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        value={{ provider: "claude", ...OPUS_MEDIUM }}
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));

    const labels = within(screen.getByRole("listbox", { name: "Launch model" }))
      .getAllByRole("option")
      .map((option) => optionName(option));
    expect(labels.slice(0, 3)).toEqual([
      "DeepSeek V4.1 Flash 1214",
      "Kimi K3.1 Pro",
      "Grok 4.7 (Cursor)",
    ]);
    expect(labels).toContain("DeepSeek V4.1 Flash 1214");
    expect(labels).toContain("Grok 4.7 (Cursor)");
    expect(labels.filter((label) => label === "Grok 4.7 (Cursor)")).toHaveLength(2);
    expect(labels).not.toContain("Grok 4.7");
    for (const stale of [
      "DeepSeek V4.1 Flash 1017",
      "DeepSeek V4 Pro",
      "Kimi K3",
      "GLM-5.3-Flash",
      "GLM-5.3",
      "Muse Spark 1.3 Contributor",
      "Muse Wonder",
      "Qwen3.8 Max",
      "Qwen3.8 Flash",
      "Fable 5.1",
      "Opus 5.5",
      "Claude Opus 5.5 (Cursor)",
      "GPT-6 Astra",
      "GPT-6.2 Astra",
      "GPT-6.1 Sol",
      "GPT-5.6 Terra",
      "GPT-5.6 Sol (Cursor)",
      "GPT-5.6 Terra (Cursor)",
      "GPT-5.6 Luna (Cursor)",
    ]) {
      expect(labels).not.toContain(stale);
    }
    expect(labels).not.toContain("Sonnet 5.5");
    expect(labels).not.toContain("Claude Sonnet 5.5 (Cursor)");
    expect(
      labels.some(
        (label) =>
          label.includes("Grok 4.6") || label.includes("Grok 4.5") || label.includes("Nemotron"),
      ),
    ).toBe(false);
    expect(labels.indexOf("DeepSeek V4.1 Flash 1214")).toBeLessThan(
      labels.lastIndexOf("DeepSeek V4.1 Flash 1214"),
    );
    expect(labels.indexOf("Grok 4.7 (Cursor)")).toBeLessThan(
      labels.lastIndexOf("Grok 4.7 (Cursor)"),
    );
    expect(labels.slice(3, 4)).toEqual(["Fable 5.2"]);
  });
});

describe("Cursor Auto models", () => {
  const autoModels = [
    { label: "Auto Cost (Cursor)", modelId: "auto-smart[optimize_for=cost]" },
    { label: "Auto Balance (Cursor)", modelId: "auto-smart[optimize_for=balanced]" },
    { label: "Auto Intelligence (Cursor)", modelId: "auto-smart[optimize_for=intelligence]" },
  ];

  it("places Auto modes before the other Cursor models in the launch catalog", () => {
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        value={{ provider: "claude", ...OPUS_MEDIUM }}
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    const cursorLabels = within(screen.getByRole("listbox", { name: "Launch model" }))
      .getAllByRole("option")
      .map((option) => optionName(option))
      .filter((label) => label?.includes("(Cursor)"));
    expect(cursorLabels.slice(0, 4)).toEqual([
      ...autoModels.map((model) => model.label),
      "Composer 2.5 (Cursor)",
    ]);
  });

  it.each(autoModels)("selects $label without effort or speed overrides", (model) => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ModelSelector
        ariaLabel="Chat model"
        provider="cursor"
        value={{ label: "Grok 4.7 (Cursor)", modelId: "grok-4.7-medium", reasoningEffort: "high" }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Chat model" }));
    fireEvent.click(
      within(screen.getByRole("option", { name: model.label })).getByRole("button", {
        name: model.label,
      }),
    );
    expect(onChange).toHaveBeenCalledWith(model);

    rerender(
      <ModelSelector
        ariaLabel="Chat model"
        provider="cursor"
        value={model}
        onChange={onChange}
        withEffortPicker
        fastModeEnabled
        onFastModeEnabledChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Chat model effort" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Chat model" }));
    expect(screen.queryByRole("button", { name: /Fast mode/ })).toBeNull();
  });
});

describe("ModelSelector type to filter", () => {
  it("focuses the currently selected model when opened so only one row is highlighted", () => {
    openClaudePicker(OPUS_MEDIUM);
    const list = screen.getByRole("listbox", { name: "Chat model" });
    const options = within(list).getAllByRole("option");
    const selected = options.find((option) => optionName(option) === OPUS_MEDIUM.label);
    expect(selected).toBeDefined();
    for (const option of options) {
      expect(option).toHaveAttribute("aria-selected", String(option === selected));
      if (option === selected) expect(option).toHaveAttribute("data-active", "true");
      else expect(option).not.toHaveAttribute("data-active");
    }
  });

  it("picks the currently selected model on immediate Enter without typing", () => {
    const onChange = openClaudePicker(OPUS_MEDIUM);
    const list = screen.getByRole("listbox", { name: "Chat model" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({
      label: "Opus 5.6",
      modelId: "claude-opus-5-6",
      reasoningEffort: "medium",
    });
  });

  it("takes focus on open without panning ancestor scrollers", () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      openClaudePicker(OPUS_MEDIUM);
      const list = screen.getByRole("listbox", { name: "Chat model" });
      expect(list).toHaveFocus();
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      scrollIntoView.mockRestore();
      focus.mockRestore();
    }
  });

  it("takes focus on open so typing narrows the list instead of the input behind it", () => {
    openClaudePicker();
    const list = screen.getByRole("listbox", { name: "Chat model" });
    expect(list).toHaveFocus();

    fireEvent.keyDown(list, { key: "h" });

    expect(within(list).getByText("Haiku 5.5")).toBeInTheDocument();
    expect(within(list).queryByText("Opus 5.6")).not.toBeInTheDocument();
    // The query is echoed with a match count. A list that silently shrank
    // would leave the user guessing.
    expect(within(list).getByText("h")).toBeInTheDocument();
    expect(within(list).getByText("1 of 4")).toBeInTheDocument();
  });

  it("picks the highlighted match on Enter", () => {
    const onChange = openClaudePicker();
    const list = screen.getByRole("listbox", { name: "Chat model" });

    fireEvent.keyDown(list, { key: "o" });
    fireEvent.keyDown(list, { key: "p" });
    fireEvent.keyDown(list, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith({
      label: "Opus 5.6",
      modelId: "claude-opus-5-6",
      reasoningEffort: "medium",
    });
  });

  it("backspaces out of a query that matches nothing", () => {
    openClaudePicker();
    const list = screen.getByRole("listbox", { name: "Chat model" });

    fireEvent.keyDown(list, { key: "z" });
    expect(within(list).getByText("No models match")).toBeInTheDocument();

    fireEvent.keyDown(list, { key: "Backspace" });
    expect(within(list).getAllByRole("option")).toHaveLength(4);
    expect(within(list).queryByText("No models match")).not.toBeInTheDocument();
  });

  it("forgets the query when the picker closes", () => {
    openClaudePicker();
    const list = screen.getByRole("listbox", { name: "Chat model" });
    fireEvent.keyDown(list, { key: "h" });
    expect(within(list).getAllByRole("option")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Chat model" }));
    fireEvent.click(screen.getByRole("button", { name: "Chat model" }));

    const reopened = screen.getByRole("listbox", { name: "Chat model" });
    expect(within(reopened).getAllByRole("option")).toHaveLength(4);
  });

  it("does not duplicate recent catalog twins when filtering", () => {
    window.localStorage.setItem(LAUNCH_MODEL_RECENCY_KEY, JSON.stringify(["cursor:composer-2.5"]));
    const value: ModelPickerSelection = {
      provider: "claude",
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "medium",
    };
    render(<LaunchModelSelector ariaLabel="Launch model" value={value} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    const list = screen.getByRole("listbox", { name: "Launch model" });

    fireEvent.keyDown(list, { key: "c" });
    fireEvent.keyDown(list, { key: "o" });
    fireEvent.keyDown(list, { key: "m" });
    fireEvent.keyDown(list, { key: "p" });
    fireEvent.keyDown(list, { key: "o" });
    fireEvent.keyDown(list, { key: "s" });
    fireEvent.keyDown(list, { key: "e" });
    fireEvent.keyDown(list, { key: "r" });

    expect(within(list).getByText(/^2 of \d+$/)).toBeInTheDocument();
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(within(list).getAllByText("Composer 2.5")).toHaveLength(2);
  });
});

describe("LaunchModelSelector — all providers", () => {
  it("groups models by provider and keeps Cursor model ids intact", () => {
    const value: ModelPickerSelection = {
      provider: "cursor",
      label: "GPT-6.2 Sol (Cursor)",
      modelId: "gpt-6.2-sol-medium",
      reasoningEffort: "medium",
    };
    render(<LaunchModelSelector ariaLabel="Launch model" value={value} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    // Every provider heads its own group, and a row under a provider header
    // drops the "(Cursor)" suffix the catalog label carries.
    for (const provider of ["Claude", "Codex", "Cursor", "OpenCode"]) {
      expect(screen.getByText(provider)).toBeInTheDocument();
    }
    expect(screen.queryByText("Grok Build")).not.toBeInTheDocument();
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    expect(screen.getAllByText("GPT-6.2 Sol")).toHaveLength(2);
    expect(
      within(screen.getByRole("listbox", { name: "Launch model" })).queryByText(
        "GPT-6.2 Sol (Cursor)",
      ),
    ).not.toBeInTheDocument();
    // The chosen row is the one carrying the check, not a fill.
    const chosen = screen.getByRole("option", { selected: true });
    expect(chosen).toHaveTextContent("GPT-6.2 Sol");
    expect(within(chosen).getByTestId("picker-lead-check")).toBeInTheDocument();
  });

  // Both boxes are placed by `useAnchoredPopover` — the flyout against the
  // chip, the Fast mode submenu against its own row. jsdom has no layout to check
  // where they land, so this pins the wiring: each carries the primitive's
  // inline positioning rather than falling back to a hard-coded side in CSS,
  // which is what used to leave the flyout clipped at the viewport edge.
  it("positions the model flyout and speed submenu with the shared primitive", async () => {
    const value: ModelPickerSelection = {
      provider: "codex",
      label: "GPT-6.1 Sol",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "high",
    };
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        value={value}
        onChange={vi.fn()}
        fastModeEnabled={false}
        onFastModeEnabledChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
    const flyout = screen.getByTestId("model-picker-flyout");
    // oxlint-disable-next-line argmax/no-node-access -- the height cap belongs on the flyout, which must be the listbox's direct parent
    expect(screen.getByRole("listbox", { name: "Launch model" }).parentElement).toBe(flyout);
    expect(flyout).toHaveStyle({ position: "absolute" });
    // Without `openBelow` the menu may flip upward (session composer). The
    // launcher is what pins the height; this path must not write that cap.
    expect(flyout.style.maxHeight).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Fast mode" }));
    expect(screen.getByRole("listbox", { name: "Fast mode" })).toHaveStyle({
      position: "absolute",
    });
  });

  it("marks fast mode in the closed chip for a supported model", () => {
    const value: ModelPickerSelection = {
      provider: "codex",
      label: "GPT-6.1 Sol",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "medium",
    };
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        value={value}
        onChange={vi.fn()}
        fastModeEnabled={true}
        onFastModeEnabledChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Launch model" })).toHaveAttribute(
      "title",
      "GPT-6.1 Sol · Fast speed",
    );
  });

  const unsupportedFastModeModels = (["claude", "cursor", "opencode", "grok"] as const)
    .flatMap((provider) => PROVIDER_MODELS[provider].map((model) => ({ provider, ...model })))
    .filter((model) => !model.supportsFastMode);

  it.each(unsupportedFastModeModels)(
    "hides fast mode for $provider $label",
    ({ provider, label, modelId, supportsReasoningEffort }) => {
      const value: ModelPickerSelection = {
        provider,
        label,
        modelId,
        ...(supportsReasoningEffort ? { reasoningEffort: "medium" } : {}),
      };
      const onFastModeEnabledChange = vi.fn();
      render(
        <LaunchModelSelector
          ariaLabel="Launch model"
          value={value}
          onChange={vi.fn()}
          fastModeEnabled={true}
          onFastModeEnabledChange={onFastModeEnabledChange}
        />,
      );

      expect(
        screen.getByRole("button", { name: "Launch model" }).getAttribute("title"),
      ).not.toContain("Fast speed");
      fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
      expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
      expect(screen.queryByRole("listbox", { name: "Fast mode" })).toBeNull();
      expect(onFastModeEnabledChange).not.toHaveBeenCalled();
    },
  );

  it("selecting a Cursor model keeps the stored fast preference", () => {
    const value: ModelPickerSelection = {
      provider: "claude",
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "medium",
    };
    const onChange = vi.fn();
    const onFastModeEnabledChange = vi.fn();
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        value={value}
        onChange={onChange}
        fastModeEnabled={true}
        onFastModeEnabledChange={onFastModeEnabledChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    fireEvent.click(screen.getByRole("button", { name: "GPT-6.2 Sol (Cursor)" }));

    expect(onFastModeEnabledChange).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith({
      provider: "cursor",
      label: "GPT-6.2 Sol (Cursor)",
      modelId: "gpt-6.2-sol-medium",
      reasoningEffort: "medium",
    });
  });

  it.each([
    { provider: "codex" as const, label: "GPT-6.3 Astra", modelId: "gpt-6.3-astra" },
    { provider: "codex" as const, label: "GPT-6.2 Astra", modelId: "gpt-6.2-astra" },
    { provider: "codex" as const, label: "GPT-6.2 Sol", modelId: "gpt-6.2-sol" },
    { provider: "codex" as const, label: "GPT-6.1 Terra", modelId: "gpt-6.1-terra" },
    { provider: "codex" as const, label: "GPT-6 Astra", modelId: "gpt-6-astra" },
    { provider: "codex" as const, label: "GPT-6.1 Sol", modelId: "gpt-6.1-sol" },
    { provider: "codex" as const, label: "GPT-5.6 Terra", modelId: "gpt-5.6-terra" },
    { provider: "codex" as const, label: "GPT-6 Luna", modelId: "gpt-6-luna" },
    { provider: "grok" as const, label: "Grok 4.7", modelId: "grok-4.7" },
  ])("offers fast mode for $provider $label", ({ provider, label, modelId }) => {
    const value: ModelPickerSelection = {
      provider,
      label,
      modelId,
      reasoningEffort: "medium",
    };
    const onFastModeEnabledChange = vi.fn();
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        value={value}
        onChange={vi.fn()}
        fastModeEnabled={false}
        onFastModeEnabledChange={onFastModeEnabledChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    fireEvent.click(screen.getByRole("button", { name: "Fast mode" }));
    const speedMenu = screen.getByRole("listbox", { name: "Fast mode" });
    const fastButton = within(speedMenu).getByRole("button", { name: "On" });
    expect(fastButton).toBeEnabled();
    fireEvent.click(fastButton);
    expect(onFastModeEnabledChange).toHaveBeenCalledWith(true);
  });
});

describe("LaunchModelSelector — provider availability gating", () => {
  // The Codex row, by name: annotated ("… not installed") when gated.
  const CODEX_SOL_ROW = /^GPT-6\.2 Sol(?: not installed| needs login)?$/;
  const CLAUDE_VALUE: ModelPickerSelection = {
    provider: "claude",
    label: "Opus 5.6",
    modelId: "claude-opus-5-6",
    reasoningEffort: "medium",
  };

  function openLauncher(availability?: ProviderAvailability): ReturnType<typeof vi.fn> {
    const onChange = vi.fn();
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        availability={availability}
        value={CLAUDE_VALUE}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    return onChange;
  }

  it("leaves every model selectable when availability is unknown (optimistic)", () => {
    openLauncher(undefined);
    const codexRow = screen.getByRole("option", { name: CODEX_SOL_ROW });
    expect(codexRow).not.toHaveAttribute("data-disabled");
    expect(within(codexRow).getAllByRole("button")[0]).toBeEnabled();
  });

  it("disables and annotates an uninstalled provider's models", () => {
    openLauncher({
      claude: { installed: true, authenticated: true },
      codex: { installed: false, authenticated: null },
      cursor: { installed: true, authenticated: true },
    });
    const codexRow = screen.getByRole("option", { name: CODEX_SOL_ROW });
    expect(codexRow).toHaveAttribute("data-disabled", "true");
    expect(within(codexRow).getByText("not installed")).toBeInTheDocument();
    // The row's primary button is disabled, so it can't be chosen.
    expect(within(codexRow).getAllByRole("button")[0]).toBeDisabled();
  });

  it("annotates an installed-but-unauthenticated provider while keeping it selectable", () => {
    const onChange = openLauncher({
      claude: { installed: true, authenticated: true },
      codex: { installed: true, authenticated: false },
      cursor: { installed: true, authenticated: true },
    });
    const codexRow = screen.getByRole("option", { name: CODEX_SOL_ROW });
    expect(codexRow).not.toHaveAttribute("data-disabled");
    expect(within(codexRow).getByText("needs login")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: CODEX_SOL_ROW }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("ModelSelector — standalone effort menu", () => {
  it("with withEffortPicker the model chip stays effort-free and a separate chip shows it", () => {
    render(
      <ModelSelector
        ariaLabel="Chat model"
        provider="claude"
        value={OPUS_MEDIUM}
        onChange={vi.fn()}
        withEffortPicker
      />,
    );
    const modelButton = screen.getByRole("button", { name: "Chat model" });
    expect(modelButton).toHaveTextContent("Opus 5.6");
    expect(modelButton).toHaveAttribute("title", "Opus 5.6");
    expect(screen.getByRole("button", { name: "Chat model effort" })).toHaveTextContent("Medium");
  });

  it("hides the effort chip for a no-effort (fast) model", () => {
    render(
      <ModelSelector
        ariaLabel="Chat model"
        provider="claude"
        value={HAIKU}
        onChange={vi.fn()}
        withEffortPicker
      />,
    );
    expect(screen.queryByRole("button", { name: "Chat model effort" })).toBeNull();
  });

  it("keeps the full effort menu for a saved Opus 5.5 chat, cancels and selects", () => {
    const onChange = vi.fn();
    render(
      <ModelSelector
        ariaLabel="Chat model"
        provider="claude"
        value={{ ...OPUS_MEDIUM, label: "Opus 5.5", modelId: "claude-opus-5-5" }}
        onChange={onChange}
        withEffortPicker
      />,
    );
    const chip = screen.getByRole("button", { name: "Chat model effort" });
    chip.focus();
    fireEvent.click(chip);
    const list = screen.getByRole("listbox", { name: "Chat model effort" });
    const option = (name: string) => within(list).getByRole("option", { name });
    expect(option("Medium")).toHaveFocus();
    expect(option("Medium")).toHaveAttribute("aria-selected", "true");
    expect(within(option("Medium")).getByTestId("picker-lead-check")).toBeInTheDocument();
    fireEvent.keyDown(option("Medium"), { key: "End" });
    expect(option("Ultra")).toHaveFocus();
    fireEvent.keyDown(option("Ultra"), { key: "ArrowUp" });
    expect(option("Max")).toHaveFocus();
    fireEvent.keyDown(option("Max"), { key: "Home" });
    expect(option("Low")).toHaveFocus();
    fireEvent.keyDown(option("Low"), { key: "Escape" });
    expect(chip).toHaveFocus();
    expect(list).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(chip);
    fireEvent.click(screen.getByRole("option", { name: "Ultra" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      ...OPUS_MEDIUM,
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "ultra",
    });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(chip).toHaveFocus();
  });

  const models = (["claude", "codex", "cursor", "opencode", "grok"] as const).flatMap((provider) =>
    PROVIDER_MODELS[provider].filter(isPickerModel).map((model) => ({ provider, ...model })),
  );

  it.each(models)(
    "offers exactly the supported choices for $provider $modelId",
    ({ provider, modelId, label, supportsReasoningEffort }) => {
      const efforts = supportsReasoningEffort ? reasoningEffortsForModel(provider, modelId) : [];
      const onChange = vi.fn();
      const value = { provider, modelId, label, reasoningEffort: efforts[0] };
      render(
        <LaunchModelSelector
          ariaLabel="Launch model"
          value={value}
          onChange={onChange}
          withEffortPicker
          portaled
        />,
      );
      const trigger = { name: "Launch model effort" };
      if (efforts.length === 0) {
        expect(screen.queryByRole("button", trigger)).toBeNull();
        return;
      }
      const chip = screen.getByRole("button", trigger);
      fireEvent.click(chip);
      const list = screen.getByRole("listbox", trigger);
      expect(within(list).getAllByRole("option").map(optionName)).toEqual(efforts.map(effortLabel));
      const last = efforts[efforts.length - 1];
      fireEvent.click(within(list).getByRole("option", { name: effortLabel(last) }));
      expect(list).not.toBeInTheDocument();
      if (last === efforts[0]) expect(onChange).not.toHaveBeenCalled();
      else
        expect(onChange).toHaveBeenCalledWith(
          expect.objectContaining({ modelId, reasoningEffort: last }),
        );
    },
  );
});

describe("LaunchModelSelector — effort carries across model switches", () => {
  function openWith(value: ModelPickerSelection): ReturnType<typeof vi.fn> {
    const onChange = vi.fn();
    render(<LaunchModelSelector ariaLabel="Launch model" value={value} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    return onChange;
  }

  it("keeps a Claude Ultra selection when switching to Codex Sol", () => {
    const onChange = openWith({
      provider: "claude",
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "ultra",
    });
    fireEvent.click(screen.getByRole("button", { name: "GPT-6.2 Sol" }));
    expect(onChange).toHaveBeenCalledWith({
      provider: "codex",
      label: "GPT-6.2 Sol",
      modelId: "gpt-6.2-sol",
      reasoningEffort: "ultra",
    });
  });

  it("clamps Claude Ultra to Max switching to Codex Luna (its ceiling)", () => {
    const onChange = openWith({
      provider: "claude",
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "ultra",
    });
    fireEvent.click(screen.getByRole("button", { name: "GPT-6 Luna" }));
    expect(onChange).toHaveBeenCalledWith({
      provider: "codex",
      label: "GPT-6 Luna",
      modelId: "gpt-6-luna",
      reasoningEffort: "max",
    });
  });

  it("keeps Extra High (never promotes to Ultra) switching Codex → Claude", () => {
    const onChange = openWith({
      provider: "codex",
      label: "GPT-6.2 Sol",
      modelId: "gpt-6.2-sol",
      reasoningEffort: "xhigh",
    });
    fireEvent.click(screen.getByText("Opus 5.6"));
    expect(onChange).toHaveBeenCalledWith({
      provider: "claude",
      label: "Opus 5.6",
      modelId: "claude-opus-5-6",
      reasoningEffort: "xhigh",
    });
  });

  it("clamps Claude Ultra to Max switching to Cursor Opus (its ceiling)", () => {
    const onChange = openWith({
      provider: "claude",
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "ultra",
    });
    fireEvent.click(screen.getByRole("button", { name: "Claude Opus 5.6 (Cursor)" }));
    expect(onChange).toHaveBeenCalledWith({
      provider: "cursor",
      label: "Claude Opus 5.6 (Cursor)",
      modelId: "claude-opus-5-6-medium",
      reasoningEffort: "max",
    });
  });

  it("carries no effort onto a fast model", () => {
    const onChange = openWith({
      provider: "claude",
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "ultra",
    });
    fireEvent.click(screen.getByText("Haiku 5.5"));
    expect(onChange).toHaveBeenCalledWith({
      provider: "claude",
      label: "Haiku 5.5",
      modelId: "claude-haiku-5-5",
    });
  });
});

describe("LaunchModelSelector — Auto rows", () => {
  const OPUS: ModelPickerSelection = { provider: "claude", ...OPUS_MEDIUM };

  function openLaunchPicker(props: {
    autoRouting?: boolean;
    value?: ModelPickerSelection;
  }): ReturnType<typeof vi.fn> {
    const onChange = vi.fn();
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        autoRouting={props.autoRouting}
        withEffortPicker
        value={props.value ?? OPUS}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    return onChange;
  }

  it("offers no Auto rows while routing is off", () => {
    openLaunchPicker({});
    const list = screen.getByRole("listbox", { name: "Launch model" });
    expect(within(list).queryByRole("button", { name: "Router Balance" })).toBeNull();
  });

  it("leads with four tiers when routing is on and picks each by wire value", () => {
    const onChange = openLaunchPicker({ autoRouting: true });
    const options = within(screen.getByRole("listbox", { name: "Launch model" })).getAllByRole(
      "option",
    );
    expect(options.slice(0, 4).map((option) => optionName(option))).toEqual([
      "Router Frontier",
      "Router Balance",
      "Router Speed",
      "Router Cost",
    ]);
    // Under the Router header the rows drop the repeated prefix.
    expect(options[0]).toHaveTextContent(/^Frontier$/);
    // Router Balance falls back to Opus, but an Opus pick does not select it.
    expect(options[1]).toHaveAttribute("aria-selected", "false");

    fireEvent.click(screen.getByRole("button", { name: "Router Speed" }));
    expect(onChange).toHaveBeenCalledWith(autoTierSelection("cost"));
    fireEvent.click(screen.getByRole("button", { name: "Launch model" }));
    fireEvent.click(screen.getByRole("button", { name: "Router Cost" }));
    expect(onChange).toHaveBeenCalledWith(autoTierSelection("economy"));
  });

  it("uses the short Router label for a recent tier", () => {
    window.localStorage.setItem(LAUNCH_MODEL_RECENCY_KEY, JSON.stringify(["auto:intelligence"]));
    openLaunchPicker({ autoRouting: true });
    const [recent] = within(screen.getByRole("listbox", { name: "Launch model" })).getAllByRole(
      "option",
    );
    expect(recent).toHaveTextContent(/^Frontier$/);
  });

  it("hides the effort chip for an Auto selection", () => {
    render(
      <LaunchModelSelector
        ariaLabel="Launch model"
        autoRouting
        withEffortPicker
        value={autoTierSelection("balanced")}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Launch model" }).textContent).toBe("Balance");
    expect(screen.queryByRole("button", { name: "Launch model effort" })).toBeNull();
  });
});
