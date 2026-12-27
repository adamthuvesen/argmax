import { describe, expect, it } from "vitest";
import { PROVIDER_MODELS, reasoningEffortsForModel } from "../../shared/providerModels.js";
import type { DiscoveredProvider, ProviderId, SessionSummary } from "../../shared/types.js";
import {
  allModelOptions,
  AUTO_TIERS,
  autoTierSelection,
  FALLBACK_LAUNCH_MODEL,
  modelDefaultForProvider,
  modelPickerSelectionFromSession,
  modelSelectionFromSession,
  preferredLaunchModel,
  preferredLaunchProvider,
  PROVIDER_LAUNCH_PRIORITY,
} from "./models.js";

const BASE_SESSION: SessionSummary = {
  id: "session-1",
  workspaceId: "workspace-1",
  provider: "codex",
  modelLabel: "GPT-6.1 Sol",
  modelId: "gpt-6.1-sol",
  permissionMode: "auto-approve",
  providerConversationId: null,
  prompt: "Review this",
  state: "complete",
  attention: "normal",
  startedAt: "2026-07-04T10:00:00.000Z",
  completedAt: "2026-07-04T10:01:00.000Z",
  lastActivityAt: "2026-07-04T10:01:00.000Z",
  costUsd: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextTokens: 0,
  imported: false,
  launchKind: "agent",
};

describe("Router tier selections", () => {
  it("keeps the Speed wire value and gives Cost its own Sol fallback", () => {
    expect(AUTO_TIERS).toEqual(["intelligence", "balanced", "cost", "economy"]);
    expect(autoTierSelection("cost")).toEqual({
      provider: "claude",
      label: "Router Speed",
      modelId: "claude-opus-5-5",
      reasoningEffort: "medium",
      autoTier: "cost",
    });
    expect(autoTierSelection("economy")).toEqual({
      provider: "codex",
      label: "Router Cost",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "medium",
      autoTier: "economy",
    });
  });
});

describe("modelSelectionFromSession", () => {
  it.each([
    ["claude", "claude-sonnet-5-5"],
    ["cursor", "claude-sonnet-5-5-medium"],
    ["grok", "grok-4.7"],
  ] as const)("keeps hidden %s model %s for a saved session", (provider, modelId) => {
    expect(
      modelPickerSelectionFromSession({
        ...BASE_SESSION,
        provider,
        modelId,
        reasoningEffort: "high",
      }),
    ).toMatchObject({ provider, modelId, reasoningEffort: "high" });
  });

  it("preserves the stored session model", () => {
    const session: SessionSummary = { ...BASE_SESSION, reasoningEffort: "high" };
    expect(modelSelectionFromSession(session)).toEqual({
      label: "GPT-6.1 Sol",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "high",
    });
    expect(modelPickerSelectionFromSession(session)).toEqual({
      provider: "codex",
      label: "GPT-6.1 Sol",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "high",
    });
  });

  it("names the default effort when the session row carries none", () => {
    // Imported sessions and older rows have no effort, but the model runs at
    // one — the composer chip reads "GPT-6.1 Sol Medium", not the model alone.
    expect(modelSelectionFromSession(BASE_SESSION)).toEqual({
      label: "GPT-6.1 Sol",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "medium",
    });
  });

  it("leaves a fast model's selection effort-free", () => {
    const fast: SessionSummary = {
      ...BASE_SESSION,
      provider: "claude",
      modelLabel: "Haiku 5.5",
      modelId: "claude-haiku-5-5",
    };

    expect(modelSelectionFromSession(fast)).toEqual({
      label: "Haiku 5.5",
      modelId: "claude-haiku-5-5",
    });
  });

  it("shows the catalog label when a session stored a raw API id", () => {
    // An imported Claude session records `claude-opus-5-5` as its label, because
    // that is what the provider's transcript names. The chip must read "Opus 5.5".
    const imported: SessionSummary = {
      ...BASE_SESSION,
      provider: "claude",
      modelLabel: "claude-opus-5-5",
      modelId: "claude-opus-5-5",
    };

    expect(modelSelectionFromSession(imported)).toEqual({
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "medium",
    });
  });

  it("follows Sonnet 5 onto Sonnet 5.5", () => {
    const session: SessionSummary = {
      ...BASE_SESSION,
      provider: "claude",
      modelLabel: "Sonnet 5",
      modelId: "claude-sonnet-5",
      reasoningEffort: "high",
    };

    expect(modelSelectionFromSession(session)).toEqual({
      label: "Sonnet 5.5",
      modelId: "claude-sonnet-5-5",
      reasoningEffort: "high",
    });
  });

  it("follows a saved DeepSeek Flash selection onto the 1017 snapshot", () => {
    expect(
      modelSelectionFromSession({
        ...BASE_SESSION,
        provider: "opencode",
        modelLabel: "DeepSeek V4.1 Flash",
        modelId: "openrouter/deepseek/deepseek-v4.1-flash",
        reasoningEffort: "high",
      }),
    ).toEqual({
      label: "DeepSeek V4.1 Flash 1017",
      modelId: "openrouter/deepseek/deepseek-v4.1-flash-1017",
      reasoningEffort: "high",
    });
  });

  it("falls back to the provider's default when the model is not in the catalog", () => {
    const retired: SessionSummary = {
      ...BASE_SESSION,
      provider: "claude",
      modelLabel: "claude-opus-3-ancient",
      modelId: "claude-opus-3-ancient",
    };

    const selection = modelSelectionFromSession(retired);

    expect(selection).toEqual(modelDefaultForProvider("claude"));
    expect(selection.modelId).not.toBe("claude-opus-3-ancient");
  });
});

function discovered(
  provider: ProviderId,
  flags: { installed?: boolean; authenticated?: boolean | null } = {},
): DiscoveredProvider {
  const installed = flags.installed ?? true;
  return {
    provider,
    displayName: provider,
    binaryName: provider,
    installed,
    binaryPath: installed ? `/bin/${provider}` : null,
    version: installed ? "1.0" : null,
    authenticated: flags.authenticated === undefined ? true : flags.authenticated,
    setupGuidance: null,
    approvalSupport: "unsupported",
  };
}

describe("preferredLaunchModel", () => {
  it("prefers Claude, then Codex, then Cursor, then OpenCode", () => {
    const all = [
      discovered("opencode"),
      discovered("cursor"),
      discovered("codex"),
      discovered("claude"),
    ];
    expect(preferredLaunchProvider(all)).toBe("claude");
    expect(preferredLaunchModel(all)).toEqual({
      provider: "claude",
      ...modelDefaultForProvider("claude"),
    });

    expect(
      preferredLaunchModel([discovered("codex"), discovered("cursor"), discovered("opencode")]),
    ).toEqual({
      provider: "codex",
      ...modelDefaultForProvider("codex"),
    });
    expect(preferredLaunchModel([discovered("cursor"), discovered("opencode")])).toEqual({
      provider: "cursor",
      ...modelDefaultForProvider("cursor"),
    });
    expect(preferredLaunchModel([discovered("opencode")])).toEqual({
      provider: "opencode",
      ...modelDefaultForProvider("opencode"),
    });
  });

  it("skips a provider that is installed but logged out", () => {
    expect(
      preferredLaunchProvider([
        discovered("claude", { authenticated: false }),
        discovered("codex"),
      ]),
    ).toBe("codex");
  });

  it("falls back to OpenCode's default when no provider is usable", () => {
    expect(preferredLaunchModel([])).toEqual(FALLBACK_LAUNCH_MODEL);
    expect(
      preferredLaunchModel([
        discovered("claude", { installed: false, authenticated: null }),
        discovered("codex", { installed: false, authenticated: null }),
      ]),
    ).toEqual(FALLBACK_LAUNCH_MODEL);
  });
});

describe("allModelOptions", () => {
  it("seeds every effort-capable model with an effort that model actually offers", () => {
    // The seed is what the picker shows and what launch sends, so a level the
    // model has no variant for is silently remapped by the adapter.
    const offenders = allModelOptions
      .filter(
        (option) =>
          option.supportsReasoningEffort &&
          (!option.reasoningEffort ||
            !reasoningEffortsForModel(option.provider, option.modelId).includes(
              option.reasoningEffort,
            )),
      )
      .map((option) => `${option.modelId}=${String(option.reasoningEffort)}`);
    expect(offenders).toEqual([]);
  });

  it("seeds Qwen3.8 Flash with high, its lowest variant, not the default medium", () => {
    const qwen = allModelOptions.find(
      (option) => option.modelId === "openrouter/qwen/qwen3.8-flash",
    );
    expect(qwen?.reasoningEffort).toBe("high");
  });
});

describe("PROVIDER_LAUNCH_PRIORITY", () => {
  // The constant is a plain array, so omitting a provider compiles fine and
  // then silently hides it from the launcher. PROVIDER_MODELS is keyed by
  // ProviderId, so it is the authority on what must be listed.
  it("lists every provider exactly once", () => {
    expect([...PROVIDER_LAUNCH_PRIORITY].sort()).toEqual(Object.keys(PROVIDER_MODELS).sort());
  });

  it("does not seed new chats from the legacy Grok-only CLI", () => {
    expect(preferredLaunchModel([discovered("grok")])).toEqual(FALLBACK_LAUNCH_MODEL);
    expect(preferredLaunchModel([discovered("grok"), discovered("cursor")]).provider).toBe(
      "cursor",
    );
  });
});
