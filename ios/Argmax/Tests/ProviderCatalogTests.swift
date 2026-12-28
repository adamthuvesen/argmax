import XCTest
@testable import Argmax

/// The bundled model catalogue.
///
/// `Resources/providerModels.json` is written from
/// `src/shared/providerModels.ts` by `npm run export:provider-models`. These
/// tests are the reminder that it has to be re-run: a stale or missing file
/// fails here rather than shipping a phone that offers a model the CLI does
/// not have.
final class ProviderCatalogTests: XCTestCase {
    private let catalog = ProviderCatalog.bundled

    func testPickerHidesLegacyChoicesWithoutLosingSavedChats() throws {
        let claude = try XCTUnwrap(catalog.provider("claude"))
        XCTAssertFalse(claude.pickerModels.contains { $0.modelId == "claude-sonnet-5-5" })
        XCTAssertEqual(catalog.model(provider: "claude", modelId: "claude-sonnet-5-5")?.label, "Sonnet 5.5")
        XCTAssertTrue(claude.pickerModels.contains { $0.modelId == "claude-sonnet-5-6" })
        XCTAssertTrue(claude.pickerModels.contains { $0.modelId == "claude-fable-5-2" })
        let cursor = try XCTUnwrap(catalog.provider("cursor"))
        XCTAssertTrue(cursor.pickerModels.contains { $0.modelId == "gemini-helium-medium" })
        XCTAssertTrue(cursor.pickerModels.contains { $0.modelId == "grok-4.7-medium" })
        XCTAssertTrue(try XCTUnwrap(catalog.provider("grok")).pickerModels.isEmpty)
        XCTAssertNotNil(catalog.model(provider: "grok", modelId: "grok-4.7"))
        let astra = try XCTUnwrap(catalog.model(provider: "codex", modelId: "gpt-6.3-astra"))
        XCTAssertEqual(astra.reasoningEfforts.last?.rawValue, "ultra")
    }

    func testOpenCodePickerShowsOnlyCurrentModels() throws {
        let entry = try XCTUnwrap(catalog.provider("opencode"))
        XCTAssertEqual(entry.pickerModels.map(\.modelId), [
            "openrouter/deepseek/deepseek-v4.1-flash-1214",
            "openrouter/moonshotai/kimi-k3.1-pro",
            "openrouter/mistralai/mistral-5-flash",
            "openrouter/z-ai/glm-5.4",
            "openrouter/qwen/qwen4-35b-a3b",
            "openrouter/mistralai/mistral-5-nano",
        ])
        XCTAssertEqual(entry.defaultModel.modelId, entry.pickerModels.first?.modelId)
        XCTAssertNotNil(catalog.model(provider: "opencode", modelId: "openrouter/meta/muse-wonder"))
    }

    func testPreviousVersionsStayResolvableButLeaveThePicker() throws {
        for (provider, ids) in [
            ("claude", ["claude-fable-5-1", "claude-opus-5-5"]),
            ("codex", ["gpt-6-astra", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-5.6-terra"]),
            ("cursor", ["claude-opus-5-5-medium", "gpt-5.6-sol-medium", "gpt-5.6-terra-medium", "gpt-5.6-luna-medium"])
        ] {
            let entry = try XCTUnwrap(catalog.provider(provider))
            XCTAssertTrue(entry.pickerModels.contains { $0.modelId == entry.defaultModel.modelId })
            for id in ids {
                XCTAssertFalse(entry.pickerModels.contains { $0.modelId == id })
                XCTAssertEqual(catalog.model(provider: provider, modelId: id)?.modelId, id)
            }
        }
    }

    func testRouterTiersKeepSpeedAndAddCostWithItsOwnFallback() {
        XCTAssertEqual(AutoTier.allCases, [.intelligence, .balanced, .cost, .economy])
        XCTAssertEqual(AutoTier.cost.shortLabel, "Speed")
        XCTAssertEqual(AutoTier.cost.selection.provider, "claude")
        XCTAssertEqual(AutoTier.cost.selection.modelId, "claude-opus-5-5")
        XCTAssertEqual(AutoTier.economy.shortLabel, "Cost")
        XCTAssertEqual(AutoTier.economy.selection.provider, "codex")
        XCTAssertEqual(AutoTier.economy.selection.modelId, "gpt-6.1-sol")
        XCTAssertEqual(AutoTier.economy.selection.reasoningEffort, .medium)
        XCTAssertEqual(AutoTier(pickerValue: AutoTier.economy.pickerValue), .economy)
    }

    func testTheCatalogueIsBundledAndCoversEveryProvider() {
        XCTAssertEqual(catalog.providers.map(\.id), ["claude", "codex", "cursor", "opencode", "grok"])
        XCTAssertEqual(catalog.launchPriority, catalog.providers.map(\.id))
        XCTAssertTrue(catalog.providers.allSatisfy { !$0.models.isEmpty })
    }

    func testEveryDefaultNamesAModelItsProviderLists() throws {
        for provider in catalog.providers {
            XCTAssertNotNil(
                catalog.model(provider: provider.id, modelId: provider.defaultModel.modelId),
                "\(provider.id)'s default is not in its own list"
            )
            XCTAssertEqual(provider.defaultModel.provider, provider.id)
        }
        let factory = catalog.factoryModel
        XCTAssertNotNil(catalog.model(provider: factory.provider, modelId: factory.modelId))
        XCTAssertNotNil(catalog.model(provider: catalog.fallbackModel.provider, modelId: catalog.fallbackModel.modelId))
    }

    /// A chat stored on a retired model reads and relaunches as its successor.
    func testARetiredIdFollowsItsSuccessor() throws {
        let sonnet = try XCTUnwrap(catalog.model(provider: "claude", modelId: "claude-sonnet-5"))
        XCTAssertEqual(sonnet.modelId, "claude-sonnet-5-5")
        XCTAssertEqual(sonnet.label, "Sonnet 5.5")
    }

    /// The ladders are resolved at export time because they are functions of
    /// the model id in TypeScript. Grok Build's CLI rejects anything above
    /// Extra High, so the phone must not offer Max or Ultra.
    func testEffortLaddersAreThePerModelOnes() throws {
        let grok = try XCTUnwrap(catalog.model(provider: "grok", modelId: "grok-4.7"))
        XCTAssertEqual(grok.reasoningEfforts.map(\.rawValue), ["low", "medium", "high", "xhigh"])

        let opus = try XCTUnwrap(catalog.model(provider: "claude", modelId: "claude-opus-5-5"))
        XCTAssertEqual(opus.reasoningEfforts.map(\.rawValue), ["low", "medium", "high", "xhigh", "max", "ultra"])

        // A discrete ladder, not a prefix: the OpenCode variants expose only
        // the levels their CLI takes.
        let qwen = try XCTUnwrap(catalog.model(provider: "opencode", modelId: "openrouter/qwen/qwen3.8-flash"))
        XCTAssertEqual(qwen.reasoningEfforts.map(\.rawValue), ["high", "max"])
    }

    func testAFastModelHasNoEffortControl() throws {
        let haiku = try XCTUnwrap(catalog.model(provider: "claude", modelId: "claude-haiku-5-5"))
        XCTAssertFalse(haiku.supportsReasoningEffort)
        XCTAssertNil(haiku.defaultEffort)
        XCTAssertNil(catalog.resolveEffort(.high, for: haiku), "there is no rung to carry an effort onto")
    }

    /// Switching model carries the effort down, never up: a Medium selection
    /// moving to a low/high/max ladder becomes Low.
    func testAnEffortClampsDownOntoTheNewModelsLadder() throws {
        let glm = try XCTUnwrap(catalog.model(provider: "opencode", modelId: "openrouter/z-ai/glm-5.3"))
        XCTAssertEqual(glm.reasoningEfforts.map(\.rawValue), ["low", "high", "max"])
        XCTAssertEqual(catalog.resolveEffort(.medium, for: glm), .low)
        XCTAssertEqual(catalog.resolveEffort(.high, for: glm), .high)

        let grok = try XCTUnwrap(catalog.model(provider: "grok", modelId: "grok-4.7"))
        XCTAssertEqual(
            catalog.resolveEffort(ReasoningEffort(rawValue: "ultra"), for: grok),
            ReasoningEffort(rawValue: "xhigh"),
            "Ultra clamps to the ceiling the CLI accepts rather than being sent through"
        )
    }

    func testEffortsReadAsWords() {
        XCTAssertEqual(catalog.label(for: ReasoningEffort(rawValue: "xhigh")), "Extra High")
        XCTAssertEqual(catalog.label(for: .medium), "Medium")
        XCTAssertEqual(catalog.label(for: ReasoningEffort(rawValue: "brand-new")), "brand-new")
    }

    /// Mirrors `preferredLaunchProvider`: the highest-priority provider the
    /// Mac can actually run.
    func testThePreferredProviderFollowsTheLaunchPriority() {
        let discovered = [
            ProviderCapability(
                provider: "claude", displayName: "Claude Code", installed: false,
                authenticated: nil, setupGuidance: nil
            ),
            ProviderCapability(
                provider: "codex", displayName: "Codex", installed: true,
                authenticated: false, setupGuidance: nil
            ),
            ProviderCapability(
                provider: "cursor", displayName: "Cursor", installed: true,
                authenticated: nil, setupGuidance: nil
            ),
            ProviderCapability(
                provider: "grok", displayName: "Grok Build", installed: true,
                authenticated: true, setupGuidance: nil
            )
        ]
        XCTAssertEqual(catalog.preferredProvider(among: discovered), "cursor")
        XCTAssertNil(catalog.preferredProvider(among: discovered.filter { $0.provider == "grok" }))
        XCTAssertNil(catalog.preferredProvider(among: []))
    }

    /// Every provider can be forked: Cursor cannot resume one conversation from
    /// two sessions, so its fork starts fresh from the copied history. The
    /// row's Fork action reads this.
    func testForkCapabilityMatchesTheHostsGate() {
        XCTAssertEqual(
            catalog.providers.filter(\.forkCapable).map(\.id),
            ["claude", "codex", "cursor", "opencode", "grok"]
        )
    }

    /// The model picker's trailing column. The exporter has to carry
    /// `contextWindow`, or every row in the sheet loses the one number that
    /// tells two models with the same name apart.
    func testTheCatalogueCarriesContextWindows() throws {
        let opus = try XCTUnwrap(catalog.model(provider: "claude", modelId: "claude-opus-5-5"))
        XCTAssertEqual(opus.contextWindow, 1_000_000)
        let sonnet = try XCTUnwrap(catalog.model(provider: "claude", modelId: "claude-sonnet-5-5"))
        XCTAssertEqual(sonnet.contextWindow, 1_000_000)
        let withWindow = catalog.providers.flatMap(\.models).filter { $0.contextWindow != nil }
        XCTAssertGreaterThan(withWindow.count, 20, "the exporter dropped the field")
    }

    /// "1M", "200K", "272K", and nothing at all where the catalogue is
    /// silent — a blank column, never a "0K".
    func testContextWindowsReadAsTheDesktopsShorthand() {
        XCTAssertEqual(makeModel(contextWindow: 1_000_000).contextWindowLabel, "1M")
        XCTAssertEqual(makeModel(contextWindow: 1_048_576).contextWindowLabel, "1M")
        XCTAssertEqual(makeModel(contextWindow: 1_500_000).contextWindowLabel, "1.5M")
        XCTAssertEqual(makeModel(contextWindow: 272_000).contextWindowLabel, "272K")
        XCTAssertEqual(makeModel(contextWindow: 258_400).contextWindowLabel, "258K")
        XCTAssertEqual(makeModel(contextWindow: 262_144).contextWindowLabel, "262K")
        XCTAssertNil(makeModel(contextWindow: nil).contextWindowLabel)
    }

    /// A bundle written before the exporter grew the field still decodes:
    /// the sheet loses a column, not the catalogue.
    func testAModelWithNoContextWindowStillDecodes() throws {
        let json = Data(#"{"label":"A","modelId":"a","reasoningEfforts":[]}"#.utf8)
        let model = try JSONDecoder().decode(CatalogModel.self, from: json)
        XCTAssertNil(model.contextWindow)
        XCTAssertNil(model.contextWindowLabel)
    }

    private func makeModel(contextWindow: Int?) -> CatalogModel {
        CatalogModel(label: "A", modelId: "a", reasoningEfforts: [], contextWindow: contextWindow)
    }

    /// A title is a handful of tokens, so it rides a cheap model rather than
    /// the chat's own.
    func testEveryProviderNamesATitleModel() {
        for provider in catalog.providers {
            XCTAssertFalse(provider.titleModelId.isEmpty)
        }
        XCTAssertEqual(catalog.provider("claude")?.titleModelId, "claude-sonnet-5-5")
    }
}
