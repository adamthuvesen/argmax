use argmax_contracts::usage::UsageCounts;
use argmax_contracts::usage::UsageRecordTokens;
use argmax_store::sync::LockOrRecover;
use std::{
    collections::HashSet,
    sync::{Mutex, OnceLock},
};

use phf::phf_map;
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ModelPricing {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
}

pub static MODEL_PRICING: phf::Map<&'static str, ModelPricing> = phf_map! {
    "claude-fable-5-2" => ModelPricing { input: 8.0, output: 40.0, cache_read: 0.2, cache_write: 10.0 },
    "claude-opus-5-6" => ModelPricing { input: 4.0, output: 20.0, cache_read: 0.2, cache_write: 5.0 },
    "claude-sonnet-5-6" => ModelPricing { input: 2.0, output: 10.0, cache_read: 0.1, cache_write: 2.5 },
    "gpt-6.3-astra" => ModelPricing { input: 8.0, output: 40.0, cache_read: 0.4, cache_write: 10.0 },
    "gpt-6.2-astra" => ModelPricing { input: 8.0, output: 40.0, cache_read: 0.4, cache_write: 10.0 },
    "gpt-6.2-sol" => ModelPricing { input: 2.0, output: 10.0, cache_read: 0.1, cache_write: 2.5 },
    "gpt-6.1-terra" => ModelPricing { input: 1.0, output: 5.0, cache_read: 0.05, cache_write: 1.25 },
    // Fable 5.1 keeps Fable 5's per-token rates; cache reads are a quarter of Fable 5's.
    "claude-fable-5-1" => ModelPricing { input: 10.0, output: 50.0, cache_read: 0.25, cache_write: 12.5 },
    // Claude Code 2.1.280 catalog tier `tier_4_20_cache_read_0_20`.
    "claude-opus-5-5" => ModelPricing { input: 4.0, output: 20.0, cache_read: 0.2, cache_write: 5.0 },
    "claude-opus-5" => ModelPricing { input: 5.0, output: 25.0, cache_read: 0.5, cache_write: 6.25 },
    "claude-sonnet-5-5" => ModelPricing { input: 2.0, output: 10.0, cache_read: 0.2, cache_write: 2.5 },
    // Short-prompt rates (up to 100K). Above 100K Haiku 5.5 bills $0.50 / $2.50; not modeled.
    "claude-haiku-5-5" => ModelPricing { input: 0.1, output: 0.5, cache_read: 0.01, cache_write: 0.125 },
    "claude-haiku-4-5" => ModelPricing { input: 1.0, output: 5.0, cache_read: 0.1, cache_write: 1.25 },
    "gpt-6-astra" => ModelPricing { input: 10.0, output: 50.0, cache_read: 1.0, cache_write: 12.5 },
    "gpt-6.1-sol" => ModelPricing { input: 2.0, output: 10.0, cache_read: 0.2, cache_write: 2.5 },
    "gpt-6-sol" => ModelPricing { input: 2.0, output: 10.0, cache_read: 0.2, cache_write: 2.5 },
    "gpt-6-luna" => ModelPricing { input: 0.1, output: 0.5, cache_read: 0.01, cache_write: 0.125 },
    // Promotional rate, promised through at least 2026-11-21.
    "gpt-5.6-sol" => ModelPricing { input: 4.0, output: 20.0, cache_read: 0.4, cache_write: 5.0 },
    "gpt-5.6-terra" => ModelPricing { input: 2.0, output: 12.0, cache_read: 0.2, cache_write: 2.5 },
    "gpt-5.6-luna" => ModelPricing { input: 0.2, output: 1.2, cache_read: 0.02, cache_write: 0.25 },
    // Cursor billing is not estimated here. Auto uses the existing Cursor
    // zero placeholder, not a free rate: its routed model varies per request.
    "auto-smart[optimize_for=cost]" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "auto-smart[optimize_for=balanced]" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "auto-smart[optimize_for=intelligence]" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "composer-2.5" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-helium-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-6.3-astra-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-6.2-sol-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-6.1-terra-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-6-luna-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "claude-fable-5-2-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "claude-opus-5-6-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "claude-sonnet-5-6-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "grok-4.7-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "cursor-grok-4.6-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-4-neon-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-4-hydrogen-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-4-carbon-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-4-argon-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-5.6-luna-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-5.6-terra-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-5.6-sol-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "claude-opus-5-5-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "claude-sonnet-5-5-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "claude-opus-5-thinking-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    // OpenCode via OpenRouter: the model maker's own host rate on OpenRouter,
    // an estimate rather than the bill. See `opencode_cost_is_billed` and the
    // TS table for why. Cache writes bill as plain input.
    "openrouter/deepseek/deepseek-v4.1-flash-1214" => ModelPricing { input: 0.3, output: 1.2, cache_read: 0.006, cache_write: 0.3 },
    "openrouter/moonshotai/kimi-k3.1-pro" => ModelPricing { input: 2.0, output: 10.0, cache_read: 0.2, cache_write: 2.0 },
    "openrouter/mistralai/mistral-5-flash" => ModelPricing { input: 0.105, output: 0.3, cache_read: 0.0125, cache_write: 0.105 },
    "openrouter/z-ai/glm-5.4" => ModelPricing { input: 1.4, output: 4.4, cache_read: 0.26, cache_write: 1.4 },
    "openrouter/qwen/qwen4-35b-a3b" => ModelPricing { input: 0.06, output: 0.36, cache_read: 0.003, cache_write: 0.06 },
    "openrouter/mistralai/mistral-5-nano" => ModelPricing { input: 0.0525, output: 0.15, cache_read: 0.00625, cache_write: 0.0525 },
    "openrouter/z-ai/glm-5.3-flash" => ModelPricing { input: 0.15, output: 0.5, cache_read: 0.03, cache_write: 0.15 },
    "openrouter/z-ai/glm-5.3" => ModelPricing { input: 1.4, output: 4.4, cache_read: 0.26, cache_write: 1.4 },
    "openrouter/deepseek/deepseek-v4.1-flash-1017" => ModelPricing { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0.15 },
    "openrouter/deepseek/deepseek-v4-pro-0813" => ModelPricing { input: 0.66, output: 1.98, cache_read: 0.022, cache_write: 0.66 },
    "openrouter/moonshotai/kimi-k3" => ModelPricing { input: 3.0, output: 15.0, cache_read: 0.3, cache_write: 3.0 },
    "openrouter/qwen/qwen3.8-max-0902" => ModelPricing { input: 2.0, output: 6.0, cache_read: 0.25, cache_write: 2.5 },
    "openrouter/qwen/qwen3.8-flash" => ModelPricing { input: 0.15, output: 0.47, cache_read: 0.016, cache_write: 0.2 },
    "openrouter/meta/muse-spark-1.3-contributor" => ModelPricing { input: 0.1, output: 0.2, cache_read: 0.002, cache_write: 0.1 },
    "openrouter/meta/muse-wonder" => ModelPricing { input: 4.0, output: 20.0, cache_read: 0.2, cache_write: 4.0 },
    // Grok Build bills its own SKUs (`grok-4.7-build` / `grok-4.6-build` /
    // `grok-4.5-build` in the CLI's modelUsage map), not xAI's public API list
    // price (4.7 lists at $2 / $6; its SKU is 0.34x that). Every rate was solved
    // from the `costUsdTicks` Grok reported on 2026-09-27 (grok 1.0.41) and
    // reproduces it to the tick. 4.7 and 4.6 share a rate, doubled since
    // 2026-09-01; 4.5 matches them except on cache reads; 4.7 Fast is twice 4.7.
    // Cache writes are never billed separately (cache_creation_input_tokens is
    // always 0). Recorded turns carry Grok's own cost, so this table prices only
    // what arrives without one. Re-derive if xAI reprices.
    "grok-4.7" => ModelPricing { input: 0.68, output: 2.04, cache_read: 0.17, cache_write: 0.0 },
    "grok-4.6" => ModelPricing { input: 0.68, output: 2.04, cache_read: 0.17, cache_write: 0.0 },
    "grok-4.5" => ModelPricing { input: 0.68, output: 2.04, cache_read: 0.102, cache_write: 0.0 },
    // The same SKUs as the CLI's `modelUsage` map spells them in its session
    // logs, so the usage ledger can price cache savings for Grok turns.
    "grok-4.7-build" => ModelPricing { input: 0.68, output: 2.04, cache_read: 0.17, cache_write: 0.0 },
    "grok-4.7-build-fast" => ModelPricing { input: 1.36, output: 4.08, cache_read: 0.34, cache_write: 0.0 },
    "grok-4.6-build" => ModelPricing { input: 0.68, output: 2.04, cache_read: 0.17, cache_write: 0.0 },
    "grok-4.5-build" => ModelPricing { input: 0.68, output: 2.04, cache_read: 0.102, cache_write: 0.0 },
};

static STORED_MODEL_PRICING_ALIASES: phf::Map<&'static str, ModelPricing> = phf_map! {
    "openrouter/deepseek/deepseek-v4.1-flash" => ModelPricing { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0.15 },
    "claude-fable-5-2" => ModelPricing { input: 8.0, output: 40.0, cache_read: 0.2, cache_write: 10.0 },
    "claude-fable-5" => ModelPricing { input: 10.0, output: 50.0, cache_read: 1.0, cache_write: 12.5 },
    "claude-sonnet-5" => ModelPricing { input: 2.0, output: 10.0, cache_read: 0.2, cache_write: 2.5 },
    "claude-opus-4-8" => ModelPricing { input: 5.0, output: 25.0, cache_read: 0.5, cache_write: 6.25 },
    "claude-opus-4-7" => ModelPricing { input: 5.0, output: 25.0, cache_read: 0.5, cache_write: 6.25 },
    "claude-opus-4-6" => ModelPricing { input: 5.0, output: 25.0, cache_read: 0.5, cache_write: 6.25 },
    "claude-opus-4-5" => ModelPricing { input: 5.0, output: 25.0, cache_read: 0.5, cache_write: 6.25 },
    "claude-opus-4-1" => ModelPricing { input: 15.0, output: 75.0, cache_read: 1.5, cache_write: 18.75 },
    "claude-opus-4" => ModelPricing { input: 15.0, output: 75.0, cache_read: 1.5, cache_write: 18.75 },
    "claude-sonnet-4-6" => ModelPricing { input: 3.0, output: 15.0, cache_read: 0.3, cache_write: 3.75 },
    "claude-sonnet-4-5" => ModelPricing { input: 3.0, output: 15.0, cache_read: 0.3, cache_write: 3.75 },
    "claude-sonnet-4" => ModelPricing { input: 3.0, output: 15.0, cache_read: 0.3, cache_write: 3.75 },
    "claude-3-7-sonnet" => ModelPricing { input: 3.0, output: 15.0, cache_read: 0.3, cache_write: 3.75 },
    "claude-3-5-haiku" => ModelPricing { input: 0.8, output: 4.0, cache_read: 0.08, cache_write: 1.0 },
    "claude-3-opus" => ModelPricing { input: 15.0, output: 75.0, cache_read: 1.5, cache_write: 18.75 },
    "claude-3-haiku" => ModelPricing { input: 0.25, output: 1.25, cache_read: 0.03, cache_write: 0.3 },
    "gpt-5" => ModelPricing { input: 1.25, output: 10.0, cache_read: 0.125, cache_write: 0.0 },
    "gpt-5-codex" => ModelPricing { input: 1.25, output: 10.0, cache_read: 0.125, cache_write: 0.0 },
    "gpt-5-codex-mini" => ModelPricing { input: 0.25, output: 2.0, cache_read: 0.025, cache_write: 0.0 },
    "gpt-5.1" => ModelPricing { input: 1.75, output: 14.0, cache_read: 0.175, cache_write: 0.0 },
    "gpt-5.1-codex-max" => ModelPricing { input: 1.75, output: 14.0, cache_read: 0.175, cache_write: 0.0 },
    "gpt-5.1-codex-mini" => ModelPricing { input: 0.25, output: 2.0, cache_read: 0.025, cache_write: 0.0 },
    "gpt-5.2" => ModelPricing { input: 1.75, output: 14.0, cache_read: 0.175, cache_write: 0.0 },
    "gpt-5.2-codex" => ModelPricing { input: 1.75, output: 14.0, cache_read: 0.175, cache_write: 0.0 },
    "gpt-5.3" => ModelPricing { input: 1.75, output: 14.0, cache_read: 0.175, cache_write: 0.0 },
    "gpt-5.3-codex" => ModelPricing { input: 1.75, output: 14.0, cache_read: 0.175, cache_write: 0.0 },
    "gpt-5.3-chat-latest" => ModelPricing { input: 1.75, output: 14.0, cache_read: 0.175, cache_write: 0.0 },
    "gpt-5.4" => ModelPricing { input: 2.5, output: 15.0, cache_read: 0.25, cache_write: 0.0 },
    "gpt-5.4-codex" => ModelPricing { input: 2.5, output: 15.0, cache_read: 0.25, cache_write: 0.0 },
    "gpt-5.4-mini" => ModelPricing { input: 0.75, output: 4.5, cache_read: 0.075, cache_write: 0.0 },
    "gpt-5.4-nano" => ModelPricing { input: 0.2, output: 1.25, cache_read: 0.02, cache_write: 0.0 },
    "gpt-5.4-pro" => ModelPricing { input: 30.0, output: 180.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-5.5" => ModelPricing { input: 5.0, output: 30.0, cache_read: 0.5, cache_write: 0.0 },
    "gpt-5.5-pro" => ModelPricing { input: 30.0, output: 180.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-6.1-terra" => ModelPricing { input: 1.0, output: 5.0, cache_read: 0.05, cache_write: 1.25 },
    "o4-mini" => ModelPricing { input: 1.1, output: 4.4, cache_read: 0.275, cache_write: 0.0 },
    "claude-opus-4-8-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "claude-opus-4-7-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gpt-5.5-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-3.5-flash" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-3.6-flash-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-3.7-flash-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "gemini-3.8-flash-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
    "cursor-grok-4.5-medium" => ModelPricing { input: 0.0, output: 0.0, cache_read: 0.0, cache_write: 0.0 },
};

pub fn normalize_model_id(model_id: &str) -> String {
    let bytes = model_id.as_bytes();
    if bytes.len() > 9
        && bytes[bytes.len() - 9] == b'-'
        && bytes[bytes.len() - 8..].iter().all(u8::is_ascii_digit)
    {
        model_id[..model_id.len() - 9].to_string()
    } else {
        model_id.to_string()
    }
}

pub fn cost_of(usage: UsageCounts, model_id: &str) -> f64 {
    let key = normalize_model_id(model_id);
    let Some(price) = MODEL_PRICING
        .get(key.as_str())
        .or_else(|| STORED_MODEL_PRICING_ALIASES.get(key.as_str()))
    else {
        let logged = logged_unknown_models();
        if logged
            .lock_or_recover("unknown-model log")
            .insert(key.clone())
        {
            tracing::warn!(target: "pricing", model_id, normalized = key, "unknown model id");
        }
        return 0.0;
    };
    let million = 1_000_000.0;
    (usage.input as f64 * price.input) / million
        + (usage.output as f64 * price.output) / million
        + (usage.cache_read as f64 * price.cache_read) / million
        + (usage.cache_write as f64 * price.cache_write) / million
}

/// Whether OpenCode's own `cost` for a turn on this model is what the turn
/// billed. It is not for OpenRouter models: OpenCode prices them from the
/// OpenRouter catalog, which lists the cheapest rate per field across hosts,
/// a combination no host charges (two test turns reported $0.005 and billed
/// $0.097, 2026-10-04). Those turns are priced from the table instead, and an
/// OpenRouter model the table does not know shows as unpriced.
pub fn opencode_cost_is_billed(model_id: &str) -> bool {
    !model_id.starts_with("openrouter/")
}

/// The list price for a model, across both the picker table and the aliases
/// kept for ids only old sessions still carry. `None` is a model the table
/// does not know: the usage page counts its tokens and shows it as unpriced
/// rather than claiming a dollar figure it cannot stand behind.
pub fn list_price(model_id: &str) -> Option<ModelPricing> {
    let key = normalize_model_id(model_id);
    MODEL_PRICING
        .get(key.as_str())
        .or_else(|| STORED_MODEL_PRICING_ALIASES.get(key.as_str()))
        .copied()
}

/// Anthropic bills a 1 h cache write at 2x the input rate and a 5 m write at
/// 1.25x. `ModelPricing::cache_write` holds the 5 m rate, which is what every
/// existing caller means by a cache write. Only Claude transcripts report the
/// split (`cache_creation.ephemeral_1h_input_tokens`), so this rate applies to
/// Claude records alone.
pub fn cache_write_1h_rate(price: &ModelPricing) -> f64 {
    price.input * 2.0
}

/// List-price cost of one usage record, or `None` for a model the table does
/// not know.
pub fn price_record(tokens: &UsageRecordTokens, model_id: &str) -> Option<f64> {
    let price = list_price(model_id)?;
    let million = 1_000_000.0;
    Some(
        (tokens.input_uncached as f64 * price.input
            + tokens.cache_read as f64 * price.cache_read
            + tokens.cache_write_5m as f64 * price.cache_write
            + tokens.cache_write_1h as f64 * cache_write_1h_rate(&price)
            + tokens.output as f64 * price.output)
            / million,
    )
}

/// What the cache reads in this record would have cost at the uncached input
/// rate, minus what they did cost. Clamped at zero: a model priced with cache
/// reads dearer than fresh input saves nothing.
pub fn cache_savings(tokens: &UsageRecordTokens, price: &ModelPricing) -> f64 {
    ((tokens.cache_read as f64 * (price.input - price.cache_read)) / 1_000_000.0).max(0.0)
}

fn logged_unknown_models() -> &'static Mutex<HashSet<String>> {
    static LOGGED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    LOGGED.get_or_init(|| Mutex::new(HashSet::new()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::model_catalogue::{CATALOGUE_MODELS, SUCCESSOR_MODEL_IDS};

    #[test]
    fn every_catalogue_model_and_retired_id_has_a_price() {
        let catalogue = CATALOGUE_MODELS
            .iter()
            .flat_map(|model| std::iter::once(model.model_id).chain(model.fast_mode_model_id));
        let retired = SUCCESSOR_MODEL_IDS.iter().map(|(_, retired, _)| *retired);
        for model_id in catalogue.chain(retired) {
            assert!(
                list_price(model_id).is_some(),
                "{model_id} has no price. Add it to MODEL_PRICING in src-tauri/src/providers/pricing.rs, or to STORED_MODEL_PRICING_ALIASES for a retired id"
            );
        }
    }

    #[test]
    fn strips_date_suffix() {
        assert_eq!(normalize_model_id("gpt-5.5-20260524"), "gpt-5.5");
        assert_eq!(normalize_model_id("gpt-5.5-medium"), "gpt-5.5-medium");
    }

    #[test]
    fn computes_cost_from_million_token_rates() {
        let cost = cost_of(
            UsageCounts {
                input: 1_000_000,
                output: 500_000,
                cache_read: 100_000,
                cache_write: 10_000,
            },
            "gpt-5.5",
        );
        assert_eq!(cost, 20.05);
    }

    #[test]
    fn prices_persisted_model_ids_missing_from_the_picker_table() {
        assert!(MODEL_PRICING.get("claude-sonnet-4-6").is_none());
        assert!(MODEL_PRICING.get("gpt-5.4-codex").is_none());
        assert!(MODEL_PRICING.get("o4-mini").is_none());
        assert_eq!(
            cost_of(
                UsageCounts {
                    input: 1_000_000,
                    output: 0,
                    cache_read: 0,
                    cache_write: 0,
                },
                "claude-sonnet-4-6",
            ),
            3.0,
        );
        assert_eq!(
            cost_of(
                UsageCounts {
                    input: 1_000_000,
                    output: 0,
                    cache_read: 0,
                    cache_write: 0,
                },
                "claude-sonnet-4-6-20250101",
            ),
            3.0,
        );
        assert_eq!(
            cost_of(
                UsageCounts {
                    input: 1_000_000,
                    output: 0,
                    cache_read: 0,
                    cache_write: 0,
                },
                "gpt-5.4-codex",
            ),
            2.5,
        );
        assert_eq!(
            cost_of(
                UsageCounts {
                    input: 1_000_000,
                    output: 0,
                    cache_read: 0,
                    cache_write: 0,
                },
                "o4-mini",
            ),
            1.1,
        );
    }

    #[test]
    fn an_unknown_model_is_unpriced() {
        // A model no table knows must stay unpriced, so the usage page counts
        // its tokens and says "unpriced" instead of quietly billing them at $0.
        assert_eq!(normalize_model_id("gpt-7-preview"), "gpt-7-preview");
        assert!(list_price("gpt-7-preview").is_none());
        assert_eq!(
            price_record(
                &UsageRecordTokens {
                    input_uncached: 10_000,
                    cache_read: 500_000,
                    output: 4_000,
                    ..UsageRecordTokens::default()
                },
                "gpt-7-preview",
            ),
            None,
        );
    }

    #[test]
    fn one_hour_cache_writes_bill_at_twice_input() {
        let price = list_price("claude-fable-5-1").expect("known model");
        assert_eq!(cache_write_1h_rate(&price), 20.0);
        assert_eq!(price.cache_write, 12.5);
        assert_eq!(
            price_record(
                &UsageRecordTokens {
                    cache_write_1h: 1_000_000,
                    ..UsageRecordTokens::default()
                },
                "claude-fable-5-1",
            ),
            Some(20.0),
        );
        assert_eq!(
            price_record(
                &UsageRecordTokens {
                    cache_write_5m: 1_000_000,
                    ..UsageRecordTokens::default()
                },
                "claude-fable-5-1",
            ),
            Some(12.5),
        );
    }

    #[test]
    fn cache_savings_is_the_uncached_premium_never_negative() {
        let price = list_price("claude-opus-5").expect("known model");
        assert_eq!(
            cache_savings(
                &UsageRecordTokens {
                    cache_read: 1_000_000,
                    ..UsageRecordTokens::default()
                },
                &price,
            ),
            4.5,
        );
        // A host that charges cached input at the full input rate saves nothing.
        let undiscounted = ModelPricing {
            input: 0.6,
            output: 1.8,
            cache_read: 0.6,
            cache_write: 0.6,
        };
        assert_eq!(
            cache_savings(
                &UsageRecordTokens {
                    cache_read: 1_000_000,
                    ..UsageRecordTokens::default()
                },
                &undiscounted,
            ),
            0.0,
        );
    }

    #[test]
    fn unknown_models_cost_zero() {
        assert_eq!(
            cost_of(
                UsageCounts {
                    input: 1,
                    output: 1,
                    cache_read: 1,
                    cache_write: 1,
                },
                "mystery",
            ),
            0.0,
        );
    }
}
