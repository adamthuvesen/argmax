import {
  DEFAULT_REASONING_EFFORT,
  effortForModel,
  isPickerModel,
  latestPickerModelId,
  REASONING_EFFORTS,
  resolveModelId,
  type ReasoningEffort,
} from "../../shared/providerModels.js";
import type { ProviderId } from "../../shared/types.js";
import {
  allModelOptions,
  modelDefaultForProvider,
  autoTierKey,
  autoTierSelection,
  isAutoTier,
  providerModelKey,
  type ModelPickerSelection,
} from "./models.js";
import { readIdRecency, touchIdRecency } from "./recencyList.js";

/**
 * Persisted launcher default model (Settings → Agents → "Default model" and
 * the composer picker). App-global, not per project. Stored as provider +
 * modelId; the label is rebuilt from the catalog on read so a renamed model
 * never shows a stale label, and a model that left the catalog falls back to
 * the built-in default. An Auto pick also stores its tier, and restores as
 * that Auto row; whether routing is on is the caller's check.
 *
 * Reads tolerate missing/corrupt values by returning null.
 */
export const LAUNCH_MODEL_KEY = "argmax.launch.model";

/** Recently picked models, most recent first. Keys are `provider:modelId`. */
export const LAUNCH_MODEL_RECENCY_KEY = "argmax.launch.modelRecency";

/**
 * Persisted app-global default reasoning effort (Settings → Agents → "Default
 * effort"). Kept apart from the model so it survives a trip through a model
 * that can't offer it: picking Grok Build, whose ladder stops at Extra High,
 * shows Medium without overwriting a stored Max. See {@link effortForModel}.
 */
export const DEFAULT_EFFORT_KEY = "argmax.launch.effort";

export function readStoredDefaultEffort(): ReasoningEffort {
  if (typeof window === "undefined") return DEFAULT_REASONING_EFFORT;
  const raw = window.localStorage.getItem(DEFAULT_EFFORT_KEY);
  return REASONING_EFFORTS.includes(raw as ReasoningEffort)
    ? (raw as ReasoningEffort)
    : DEFAULT_REASONING_EFFORT;
}

export function persistDefaultEffort(effort: ReasoningEffort): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(DEFAULT_EFFORT_KEY, effort);
}

export function readStoredLaunchModel(): ModelPickerSelection | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(LAUNCH_MODEL_KEY);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { provider, modelId, autoTier } = parsed as Record<string, unknown>;
  if (isAutoTier(autoTier)) return autoTierSelection(autoTier);
  const resolvedId =
    typeof provider === "string" && typeof modelId === "string"
      ? latestPickerModelId(resolveModelId(provider as ProviderId, modelId))
      : modelId;
  const option = allModelOptions.find(
    (candidate) => candidate.provider === provider && candidate.modelId === resolvedId,
  );
  if (!option) return null;
  if (!isPickerModel(option)) {
    // A discontinued gateway choice must not redirect a prompt to a different CLI.
    return option.provider === "opencode"
      ? { provider: "opencode", ...modelDefaultForProvider("opencode", readStoredDefaultEffort()) }
      : null;
  }
  const selection: ModelPickerSelection = {
    provider: option.provider,
    label: option.label,
    modelId: option.modelId,
  };
  if (option.supportsReasoningEffort) {
    selection.reasoningEffort = effortForModel(
      option.provider,
      option.modelId,
      readStoredDefaultEffort(),
    );
  }
  return selection;
}

/** The stored pick for surfaces that launch without routing (arcs): an Auto
 *  pick reads as unset there, so they fall back to the normal default. */
export function readStoredManualLaunchModel(): ModelPickerSelection | null {
  const stored = readStoredLaunchModel();
  return stored?.autoTier ? null : stored;
}

export function persistLaunchModel(model: ModelPickerSelection): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(
    LAUNCH_MODEL_KEY,
    JSON.stringify({
      provider: model.provider,
      modelId: model.modelId,
      ...(model.autoTier ? { autoTier: model.autoTier } : {}),
    }),
  );
  persistLaunchModelRecency(model);
  // An Auto row's effort is the router's fallback, not a choice.
  if (model.autoTier) return;
  // An effort that isn't what this model resolves to under the current default
  // is an explicit choice, so it becomes the new app-wide default. An effort
  // that only differs because the model can't offer the stored one is a
  // fallback, and must not overwrite the preference.
  if (
    model.reasoningEffort &&
    model.reasoningEffort !==
      effortForModel(model.provider, model.modelId, readStoredDefaultEffort())
  ) {
    persistDefaultEffort(model.reasoningEffort);
  }
}

function persistLaunchModelRecency(
  model: Pick<ModelPickerSelection, "provider" | "modelId" | "autoTier">,
): void {
  touchIdRecency(
    LAUNCH_MODEL_RECENCY_KEY,
    model.autoTier ? autoTierKey(model.autoTier) : providerModelKey(model),
  );
}

export function readLaunchModelRecency(): string[] {
  return readIdRecency(LAUNCH_MODEL_RECENCY_KEY).map((key) => {
    const split = key.indexOf(":");
    return split === -1 ? key : key.slice(0, split + 1) + latestPickerModelId(key.slice(split + 1));
  });
}
