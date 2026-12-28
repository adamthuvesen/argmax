// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "./logger.js";
import {
  __resetUnknownModelLog,
  contextWindowForModel,
  costOf,
  effortForModel,
  isPickerModel,
  MODEL_PRICING,
  normalizeModelId,
  PROVIDER_MODEL_DEFAULTS,
  PROVIDER_MODELS,
  PROVIDER_TITLE_MODEL,
  reasoningEffortsForModel,
  resolveModelId,
  type UsageCounts,
} from "./providerModels.js";

const million: UsageCounts = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("OpenCode picker", () => {
  const choices = [
    ["openrouter/deepseek/deepseek-v4.1-flash-1214", 1_048_576, 0.3, ["low", "high", "max"]],
    ["openrouter/moonshotai/kimi-k3.1-pro", 1_000_000, 2.0, ["low", "high", "max"]],
    ["openrouter/mistralai/mistral-5-flash", 1_048_576, 0.105, ["low", "high", "max"]],
    ["openrouter/z-ai/glm-5.4", 1_048_576, 1.4, ["low", "high", "max"]],
    ["openrouter/qwen/qwen4-35b-a3b", 1_048_576, 0.06, ["low", "high", "xhigh"]],
    ["openrouter/mistralai/mistral-5-nano", 1_048_576, 0.0525, ["low", "high", "max"]],
  ] as const;

  it("offers only the six current choices", () => {
    expect(PROVIDER_MODELS.opencode.filter(isPickerModel).map((row) => row.modelId)).toEqual(
      choices.map(([id]) => id),
    );
  });

  it.each(choices)("pins %s across both gateways", (id, context, price, efforts) => {
    expect(resolveModelId("opencode", id)).toBe(id);
    expect(contextWindowForModel(id)).toBe(context);
    expect(costOf(million, id)).toBeCloseTo(price, 6);
    expect(reasoningEffortsForModel("opencode", id)).toEqual(efforts);
  });
});

describe("pinned provider models", () => {
  it.each([
    ["codex", "gpt-6.3-astra", 272_000, 8],
    ["claude", "claude-opus-5-6", 1_000_000, 4],
    ["claude", "claude-sonnet-5-6", 1_000_000, 2],
    ["claude", "claude-fable-5-2", 1_000_000, 8],
  ] as const)("keeps %s %s on its own fixed effort ladder", (provider, id, context, price) => {
    expect(resolveModelId(provider, id)).toBe(id);
    expect(contextWindowForModel(id)).toBe(context);
    expect(reasoningEffortsForModel(provider, id)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      ...(provider === "codex" ? ["ultra"] : []),
    ]);
    expect(costOf(million, id)).toBe(price);
  });
});

describe("PROVIDER_MODEL_DEFAULTS", () => {
  it("keeps historical DeepSeek pricing after the snapshot upgrade", () => {
    for (const modelId of [
      "openrouter/deepseek/deepseek-v4.1-flash",
      "openrouter/deepseek/deepseek-v4.1-flash-1017",
    ]) {
      expect(costOf(million, modelId)).toBe(0.15);
      expect(contextWindowForModel(modelId)).toBe(1_048_576);
    }
  });

  // Tripwire: launch defaults and the effort they seed. Effort comes from
  // DEFAULT_REASONING_EFFORT via modelDefaultForProvider when unset here.
  it("matches the documented launch defaults", () => {
    expect(PROVIDER_MODEL_DEFAULTS.claude).toMatchObject({
      modelId: "claude-opus-5-6",
      supportsReasoningEffort: true,
    });
    expect(PROVIDER_MODEL_DEFAULTS.claude.reasoningEffort).toBeUndefined();
    expect(PROVIDER_MODEL_DEFAULTS.codex).toMatchObject({
      modelId: "gpt-6.2-sol",
      supportsReasoningEffort: true,
    });
    expect(PROVIDER_MODEL_DEFAULTS.codex.reasoningEffort).toBeUndefined();
    expect(PROVIDER_MODEL_DEFAULTS.cursor).toMatchObject({
      modelId: "grok-4.7-medium",
      supportsReasoningEffort: true,
    });
    expect(PROVIDER_MODEL_DEFAULTS.opencode).toMatchObject({
      modelId: "openrouter/deepseek/deepseek-v4.1-flash-1214",
      supportsReasoningEffort: true,
      reasoningEffort: "high",
    });
  });
});

describe("reasoningEffortsForModel", () => {
  it("offers Max for Cursor GPT-5.6 and Opus 5 Thinking", () => {
    expect(reasoningEffortsForModel("cursor", "gpt-5.6-sol-medium")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(reasoningEffortsForModel("cursor", "claude-opus-5-thinking-medium")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(reasoningEffortsForModel("cursor", "claude-opus-5-5-medium")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(reasoningEffortsForModel("cursor", "claude-sonnet-5-5-medium")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  // Grok Build's CLI rejects anything above xhigh outright:
  // "unknown effort level 'max'; use one of: xhigh, high, medium, low".
  it("caps Grok Build at xhigh for every model", () => {
    for (const model of PROVIDER_MODELS.grok) {
      expect(reasoningEffortsForModel("grok", model.modelId)).toEqual([
        "low",
        "medium",
        "high",
        "xhigh",
      ]);
    }
  });

  it("offers Extra High for Cursor Grok 4.7", () => {
    expect(reasoningEffortsForModel("cursor", "grok-4.7-medium")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
  });

  it("caps Cursor Grok 4.6/4.5 and Gemini 4 Carbon/Argon at High, Neon and Hydrogen at Extra High", () => {
    expect(reasoningEffortsForModel("cursor", "cursor-grok-4.6-medium")).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(reasoningEffortsForModel("cursor", "cursor-grok-4.5-medium")).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(reasoningEffortsForModel("cursor", "gemini-4-carbon-medium")).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(reasoningEffortsForModel("cursor", "gemini-4-argon-medium")).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(reasoningEffortsForModel("cursor", "gemini-4-neon-medium")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(reasoningEffortsForModel("cursor", "gemini-4-hydrogen-medium")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
  });

  it("offers Max and Ultra for Codex Astra/Sol/Terra, Max only for Luna", () => {
    expect(reasoningEffortsForModel("codex", "gpt-6-astra")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
    ]);
    expect(reasoningEffortsForModel("codex", "gpt-6.1-sol")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
    ]);
    expect(reasoningEffortsForModel("codex", "gpt-5.6-terra")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
    ]);
    expect(reasoningEffortsForModel("codex", "gpt-6-luna")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });
});

describe("resolveModelId", () => {
  it("follows a retired id, a dated retired id, and only its own provider", () => {
    expect(resolveModelId("claude", "claude-sonnet-5")).toBe("claude-sonnet-5-5");
    expect(resolveModelId("claude", "claude-haiku-4-5-20251001")).toBe("claude-haiku-5-5");
    expect(resolveModelId("claude", "claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(resolveModelId("cursor", "gpt-6-sol")).toBe("gpt-6-sol");
  });

  it("gives a retired id its successor's effort ladder", () => {
    const retired = "openrouter/deepseek/deepseek-v4.1-flash";
    expect(reasoningEffortsForModel("opencode", retired)).toEqual(
      reasoningEffortsForModel("opencode", resolveModelId("opencode", retired)),
    );
  });
});

describe("normalizeModelId", () => {
  it("strips a trailing -YYYYMMDD date suffix", () => {
    expect(normalizeModelId("claude-sonnet-5-5-20250101")).toBe("claude-sonnet-5-5");
    expect(normalizeModelId("claude-haiku-4-5-20241022")).toBe("claude-haiku-4-5");
  });

  it("leaves bare ids untouched", () => {
    expect(normalizeModelId("claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(normalizeModelId("gpt-6.1-sol")).toBe("gpt-6.1-sol");
  });

  it("does not strip non-date trailing suffixes", () => {
    expect(normalizeModelId("gpt-5.6-sol-medium")).toBe("gpt-5.6-sol-medium");
  });
});

describe("costOf — golden fixtures", () => {
  beforeEach(() => __resetUnknownModelLog());

  it("prices Opus 5 across all four buckets", () => {
    const usage: UsageCounts = {
      input: 1_000_000,
      output: 1_000_000,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
    };
    // 5 + 25 + 0.5 + 6.25 = 36.75
    expect(costOf(usage, "claude-opus-5")).toBeCloseTo(36.75, 9);
  });

  it("prices Opus 5.5 across all four buckets", () => {
    const usage: UsageCounts = {
      input: 1_000_000,
      output: 1_000_000,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
    };
    // 4 + 20 + 0.2 + 5 = 29.2
    expect(costOf(usage, "claude-opus-5-5")).toBeCloseTo(29.2, 9);
  });

  it("prices stored Opus 4.8 sessions via aliases", () => {
    const usage: UsageCounts = {
      input: 1_000_000,
      output: 1_000_000,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
    };
    expect(MODEL_PRICING["claude-opus-4-8"]).toBeUndefined();
    expect(costOf(usage, "claude-opus-4-8")).toBeCloseTo(36.75, 9);
  });

  it("prices Sonnet 5.5 input-only at $2/M, and stored Sonnet 5 sessions via aliases", () => {
    expect(costOf(million, "claude-sonnet-5-5")).toBeCloseTo(2.0, 9);
    expect(MODEL_PRICING["claude-sonnet-5"]).toBeUndefined();
    expect(costOf(million, "claude-sonnet-5")).toBeCloseTo(2.0, 9);
  });

  it("prices GPT-6 Astra at its current list rates", () => {
    expect(
      costOf(
        { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 },
        "gpt-6-astra",
      ),
    ).toBeCloseTo(73.5, 9);
  });

  it("prices stored GPT-5.5 sessions via aliases", () => {
    expect(MODEL_PRICING["gpt-5.5"]).toBeUndefined();
    expect(costOf(million, "gpt-5.5")).toBeCloseTo(5.0, 9);
  });

  it("strips date suffixes before pricing lookup", () => {
    const suffixed = costOf(million, "claude-sonnet-5-5-20250101");
    const bare = costOf(million, "claude-sonnet-5-5");
    expect(suffixed).toBe(bare);
    expect(suffixed).toBeCloseTo(2.0, 9);
  });

  it("prices persisted model ids without restoring them to the model table", () => {
    expect(MODEL_PRICING["claude-sonnet-4-6"]).toBeUndefined();
    expect(MODEL_PRICING["gpt-5.4-codex"]).toBeUndefined();
    expect(MODEL_PRICING["o4-mini"]).toBeUndefined();
    expect(costOf(million, "claude-sonnet-4-6")).toBeCloseTo(3.0, 9);
    expect(costOf(million, "claude-sonnet-4-6-20250101")).toBeCloseTo(3.0, 9);
    expect(costOf(million, "gpt-5.4-codex")).toBeCloseTo(2.5, 9);
    expect(costOf(million, "o4-mini")).toBeCloseTo(1.1, 9);
  });
});

describe("costOf — unknown model", () => {
  beforeEach(() => {
    __resetUnknownModelLog();
  });

  it("returns 0 and does not throw", () => {
    expect(costOf(million, "gpt-99-ultra")).toBe(0);
  });

  it("logs the unknown model id exactly once", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    costOf(million, "gpt-99-ultra");
    costOf(million, "gpt-99-ultra");
    costOf({ input: 5, output: 5, cacheRead: 0, cacheWrite: 0 }, "gpt-99-ultra");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("pricing", "unknown model id", {
      modelId: "gpt-99-ultra",
      normalized: "gpt-99-ultra",
    });
  });
});

describe("MODEL_PRICING coverage", () => {
  // Drift tripwire: every picker model must have a matching pricing entry so
  // usage cannot silently show as $0 in the UI.
  it("covers every modelId in PROVIDER_MODELS", () => {
    for (const [provider, options] of Object.entries(PROVIDER_MODELS)) {
      for (const option of options) {
        const key = normalizeModelId(option.modelId);
        expect(MODEL_PRICING[key], `${provider}.${option.modelId}`).toBeDefined();
      }
    }
  });

  it("covers every modelId in PROVIDER_MODEL_DEFAULTS", () => {
    for (const [provider, fallback] of Object.entries(PROVIDER_MODEL_DEFAULTS)) {
      const key = normalizeModelId(fallback.modelId);
      expect(MODEL_PRICING[key], `${provider}.default.${fallback.modelId}`).toBeDefined();
    }
  });

  it("covers every provider title model id", () => {
    for (const [provider, modelId] of Object.entries(PROVIDER_TITLE_MODEL)) {
      const key = normalizeModelId(modelId);
      expect(MODEL_PRICING[key], `${provider}.title.${modelId}`).toBeDefined();
    }
  });

  it("never has negative rates", () => {
    for (const [model, price] of Object.entries(MODEL_PRICING)) {
      expect(price.input, model).toBeGreaterThanOrEqual(0);
      expect(price.output, model).toBeGreaterThanOrEqual(0);
      expect(price.cacheRead, model).toBeGreaterThanOrEqual(0);
      expect(price.cacheWrite, model).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("Grok Build pricing", () => {
  // Token mixes and costs are verbatim from ACP turns' `_meta.usage` (grok
  // 1.0.41, 2026-09-27), with `input` net of the cached reads Grok counts in it.
  // The table is only correct if it reproduces what Grok itself billed — Grok
  // Build charges its own `*-build` SKU rate, not xAI's published API price.
  it("reproduces the cost Grok reported, to the cent fraction", () => {
    const cases: Array<[string, UsageCounts, number]> = [
      ["grok-4.7", { input: 23_625, output: 24, cacheRead: 1_152, cacheWrite: 0 }, 0.0163098],
      ["grok-4.7", { input: 59_723, output: 6_033, cacheRead: 201_344, cacheWrite: 0 }, 0.08714744],
      ["grok-4.6", { input: 22_348, output: 146, cacheRead: 1_920, cacheWrite: 0 }, 0.01582088],
      ["grok-4.6", { input: 248, output: 19, cacheRead: 24_192, cacheWrite: 0 }, 0.00432004],
      ["grok-4.5", { input: 24_140, output: 28, cacheRead: 128, cacheWrite: 0 }, 0.016485376],
      ["grok-4.5", { input: 130, output: 16, cacheRead: 24_192, cacheWrite: 0 }, 0.002588624],
      [
        "grok-4.7-build-fast",
        { input: 25_303, output: 32, cacheRead: 0, cacheWrite: 0 },
        0.03454264,
      ],
      [
        "grok-4.7-build-fast",
        { input: 320, output: 19, cacheRead: 25_216, cacheWrite: 0 },
        0.00908616,
      ],
    ];
    for (const [modelId, usage, reported] of cases) {
      expect(costOf(usage, modelId), modelId).toBeCloseTo(reported, 9);
    }
  });

  // The picker, the default, and title calls stay on 4.7, billed at the 4.6 rate.
  it("keeps the default and title models on 4.7", () => {
    expect(PROVIDER_MODELS.grok.map((model) => model.modelId)).toEqual(["grok-4.7"]);
    expect(PROVIDER_MODEL_DEFAULTS.grok.modelId).toBe("grok-4.7");
    expect(PROVIDER_TITLE_MODEL.grok).toBe("grok-4.7");
    expect(MODEL_PRICING["grok-4.7"]).toEqual(MODEL_PRICING["grok-4.6"]);
  });

  it("prices Grok 4.7 Fast at twice the standard 4.7 SKU rate", () => {
    expect(MODEL_PRICING["grok-4.7-build-fast"].input).toBe(MODEL_PRICING["grok-4.7"].input * 2);
    expect(MODEL_PRICING["grok-4.7-build-fast"].output).toBe(MODEL_PRICING["grok-4.7"].output * 2);
    expect(MODEL_PRICING["grok-4.7-build-fast"].cacheRead).toBe(
      MODEL_PRICING["grok-4.7"].cacheRead * 2,
    );
  });

  it("offers Fast only where the provider has it", () => {
    const fast = (provider: keyof typeof PROVIDER_MODELS) =>
      PROVIDER_MODELS[provider]
        .filter((model) => model.supportsFastMode)
        .map((model) => model.modelId);
    expect(fast("grok")).toEqual(["grok-4.7"]);
    // Turning Fast on for any other Claude model switches the chat to Opus.
    expect(fast("claude")).toEqual(["claude-opus-5-5"]);
    // Cursor's ACP `fast` option: absent on Gemini 4, and Auto has none.
    // Composer always runs Fast, so it has no toggle either.
    expect(fast("cursor")).toEqual([
      "grok-4.7-medium",
      "gpt-6.3-astra-medium",
      "gpt-6.2-sol-medium",
      "gpt-6.1-terra-medium",
      "gpt-6-luna-medium",
      "gpt-5.6-sol-medium",
      "gpt-5.6-terra-medium",
      "gpt-5.6-luna-medium",
      "claude-opus-5-6-medium",
      "claude-opus-5-5-medium",
    ]);
  });
});

describe("effortForModel", () => {
  it("keeps the app-wide default effort when the model offers it", () => {
    expect(effortForModel("claude", "claude-opus-5", "ultra")).toBe("ultra");
    expect(effortForModel("codex", "gpt-6-luna", "max")).toBe("max");
  });

  it("falls back to Medium when the model's ladder stops lower", () => {
    // Grok Build's CLI rejects anything above xhigh, and Cursor's Gemini
    // stops at high — both land on Medium rather than the nearest ceiling.
    expect(effortForModel("grok", "grok-4.6", "ultra")).toBe("medium");
    expect(effortForModel("cursor", "gemini-4-carbon-medium", "max")).toBe("medium");
  });

  it("clamps onto discrete variant lists that have no Medium", () => {
    expect(effortForModel("opencode", "openrouter/z-ai/glm-5.3-flash", "ultra")).toBe("low");
    expect(effortForModel("opencode", "openrouter/qwen/qwen3.8-flash", "low")).toBe("high");
  });

  it("defaults to Medium when no preference is given", () => {
    expect(effortForModel("claude", "claude-opus-5")).toBe("medium");
  });
});

describe("contextWindowForModel", () => {
  it("reads a retired id's window from its successor", () => {
    expect(contextWindowForModel("claude-sonnet-5")).toBe(1_000_000);
  });
});
