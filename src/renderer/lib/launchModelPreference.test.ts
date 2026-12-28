// @vitest-environment jsdom
import { isPickerModel, resolveModelId } from "../../shared/providerModels.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_EFFORT_KEY,
  LAUNCH_MODEL_KEY,
  LAUNCH_MODEL_RECENCY_KEY,
  persistDefaultEffort,
  persistLaunchModel,
  readLaunchModelRecency,
  readStoredDefaultEffort,
  readStoredLaunchModel,
} from "./launchModelPreference.js";
import { allModelOptions, autoTierSelection } from "./models.js";

afterEach(() => {
  window.localStorage.clear();
});

describe("launch model preference", () => {
  it("round-trips a persisted selection and rebuilds the label from the catalog", () => {
    const option = allModelOptions.find((candidate) => candidate.supportsReasoningEffort);
    if (!option) throw new Error("catalog has no effort-capable model");

    persistLaunchModel({ ...option, reasoningEffort: "high" });

    expect(readStoredLaunchModel()).toEqual({
      provider: option.provider,
      label: option.label,
      modelId: option.modelId,
      reasoningEffort: "high",
    });
  });

  it("round-trips an Auto pick with its tier, leaving the default effort alone", () => {
    persistDefaultEffort("high");

    persistLaunchModel(autoTierSelection("intelligence"));

    expect(readStoredLaunchModel()).toEqual(autoTierSelection("intelligence"));
    expect(readStoredLaunchModel()?.label).toBe("Router Frontier");
    expect(readStoredDefaultEffort()).toBe("high");
    expect(readLaunchModelRecency()).toEqual(["auto:intelligence"]);
  });

  it.each([
    ["claude", "claude-sonnet-5"],
    ["claude", "claude-sonnet-5-5"],
    ["cursor", "claude-sonnet-5-5-medium"],
    ["grok", "grok-4.7"],
  ])("does not seed a new chat with a hidden %s default %s", (provider, modelId) => {
    const saved = JSON.stringify({ provider, modelId });
    window.localStorage.setItem(LAUNCH_MODEL_KEY, saved);
    expect(readStoredLaunchModel()).toBeNull();
    expect(window.localStorage.getItem(LAUNCH_MODEL_KEY)).toBe(saved);
  });

  it.each([
    [
      "opencode",
      "openrouter/deepseek/deepseek-v4.1-flash-1017",
      "openrouter/deepseek/deepseek-v4.1-flash-1214",
    ],
    ["opencode", "openrouter/moonshotai/kimi-k3", "openrouter/moonshotai/kimi-k3.1-pro"],
    ["opencode", "openrouter/z-ai/glm-5.3", "openrouter/z-ai/glm-5.4"],
    ["opencode", "openrouter/qwen/qwen3.8-max-0902", "openrouter/qwen/qwen4-35b-a3b"],
    ["opencode", "openrouter/qwen/qwen3.8-flash", "openrouter/qwen/qwen4-35b-a3b"],
    ["claude", "claude-fable-5-1", "claude-fable-5-2"],
    ["claude", "claude-opus-5-5", "claude-opus-5-6"],
    ["codex", "gpt-6-astra", "gpt-6.3-astra"],
    ["codex", "gpt-6.2-astra", "gpt-6.3-astra"],
    ["codex", "gpt-6.1-sol", "gpt-6.2-sol"],
    ["codex", "gpt-5.6-sol", "gpt-6.2-sol"],
    ["codex", "gpt-5.6-terra", "gpt-6.1-terra"],
    ["codex", "gpt-5.6-luna", "gpt-6-luna"],
    ["cursor", "claude-opus-5-5-medium", "claude-opus-5-6-medium"],
    ["cursor", "gpt-5.6-sol-medium", "gpt-6.2-sol-medium"],
    ["cursor", "gpt-5.6-terra-medium", "gpt-6.1-terra-medium"],
    ["cursor", "gpt-5.6-luna-medium", "gpt-6-luna-medium"],
  ] as const)("updates only new picks for %s %s", (provider, modelId, latest) => {
    const saved = JSON.stringify({ provider, modelId });
    window.localStorage.setItem(LAUNCH_MODEL_KEY, saved);
    window.localStorage.setItem(
      LAUNCH_MODEL_RECENCY_KEY,
      JSON.stringify([provider + ":" + modelId]),
    );
    expect(readStoredLaunchModel()).toMatchObject({ provider, modelId: latest });
    expect(readLaunchModelRecency()).toEqual([provider + ":" + latest]);
    expect(window.localStorage.getItem(LAUNCH_MODEL_KEY)).toBe(saved);
    expect(isPickerModel({ modelId })).toBe(false);
    expect(resolveModelId(provider, modelId)).toBe(modelId);
  });

  it("follows a stored GPT-6 Sol pick onto GPT-6.2 Sol", () => {
    window.localStorage.setItem(
      LAUNCH_MODEL_KEY,
      JSON.stringify({ provider: "codex", modelId: "gpt-6-sol" }),
    );
    expect(readStoredLaunchModel()).toMatchObject({
      provider: "codex",
      label: "GPT-6.2 Sol",
      modelId: "gpt-6.2-sol",
    });
  });

  it("returns null for a model that left the catalog", () => {
    window.localStorage.setItem(
      LAUNCH_MODEL_KEY,
      JSON.stringify({ provider: "codex", modelId: "gpt-2" }),
    );
    expect(readStoredLaunchModel()).toBeNull();
  });

  it("returns null for corrupt JSON", () => {
    window.localStorage.setItem(LAUNCH_MODEL_KEY, "{not json");
    expect(readStoredLaunchModel()).toBeNull();
  });

  it("falls back to Medium when no default effort was ever chosen", () => {
    expect(readStoredDefaultEffort()).toBe("medium");
    window.localStorage.setItem(DEFAULT_EFFORT_KEY, "turbo");
    expect(readStoredDefaultEffort()).toBe("medium");
  });

  it("applies the app-wide default effort to whatever model is stored", () => {
    persistDefaultEffort("xhigh");
    window.localStorage.setItem(
      LAUNCH_MODEL_KEY,
      JSON.stringify({ provider: "claude", modelId: "claude-opus-5-5" }),
    );

    expect(readStoredLaunchModel()?.reasoningEffort).toBe("xhigh");
  });

  it("falls back for a model whose ladder stops below the default effort", () => {
    // Cursor Grok stops at Extra High, so an Ultra default
    // lands on Medium rather than being sent through and refused.
    persistDefaultEffort("ultra");
    window.localStorage.setItem(
      LAUNCH_MODEL_KEY,
      JSON.stringify({ provider: "cursor", modelId: "grok-4.7-medium" }),
    );

    expect(readStoredLaunchModel()?.reasoningEffort).toBe("medium");
  });

  it("clamps onto the discrete variant lists when Medium is missing too", () => {
    // Neither GLM nor Qwen offers Medium on the new variants.
    const stored = (modelId: string): string | undefined => {
      window.localStorage.setItem(
        LAUNCH_MODEL_KEY,
        JSON.stringify({ provider: "opencode", modelId }),
      );
      return readStoredLaunchModel()?.reasoningEffort;
    };

    expect(stored("openrouter/z-ai/glm-5.4")).toBe("low");
    expect(stored("openrouter/qwen/qwen3.8-flash")).toBe("low");
  });

  it.each([
    "openrouter/z-ai/glm-5.3-flash",
    "openrouter/meta/muse-spark-1.3-contributor",
    "openrouter/meta/muse-wonder",
    "openrouter/deepseek/deepseek-v4-pro-0813",
  ])("keeps a displaced %s preference on OpenCode", (modelId) => {
    persistDefaultEffort("max");
    window.localStorage.setItem(
      LAUNCH_MODEL_KEY,
      JSON.stringify({ provider: "opencode", modelId }),
    );
    expect(readStoredLaunchModel()).toMatchObject({
      provider: "opencode",
      modelId: "openrouter/deepseek/deepseek-v4.1-flash-1214",
      reasoningEffort: "max",
    });
    expect(resolveModelId("opencode", modelId)).toBe(modelId);
  });

  it("keeps the stored default when a model can only offer a fallback", () => {
    persistDefaultEffort("ultra");
    // Grok resolves to Medium — a fallback, not a choice, so Ultra survives.
    persistLaunchModel({
      provider: "grok",
      label: "Grok 4.7",
      modelId: "grok-4.7",
      reasoningEffort: "medium",
    });
    expect(readStoredDefaultEffort()).toBe("ultra");

    // Picking High on that same model is an explicit choice and moves the default.
    persistLaunchModel({
      provider: "grok",
      label: "Grok 4.7",
      modelId: "grok-4.7",
      reasoningEffort: "high",
    });
    expect(readStoredDefaultEffort()).toBe("high");
  });

  it("records model recency so the picker can sort by last use", () => {
    persistLaunchModel({
      provider: "claude",
      label: "Opus 5.5",
      modelId: "claude-opus-5-5",
      reasoningEffort: "medium",
    });
    persistLaunchModel({
      provider: "codex",
      label: "GPT-5.6 Sol",
      modelId: "gpt-5.6-sol",
      reasoningEffort: "medium",
    });

    expect(readLaunchModelRecency()).toEqual(["codex:gpt-6.2-sol", "claude:claude-opus-5-6"]);
    expect(window.localStorage.getItem(LAUNCH_MODEL_RECENCY_KEY)).toContain("codex:gpt-5.6-sol");
  });
});
