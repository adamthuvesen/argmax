# Argmax

Local Tauri app for parallel coding agents in Git worktrees. Provider CLIs own authentication. Remote access uses Tailscale.

**Never quit, kill or replace the installed app from a chat it hosts.** Use `npm run tauri:dev:isolated` with throwaway chats (default profile `~/.argmax-dev`). Plain `tauri dev` hits the instance lock. Rust edits restart the [dev instance](docs/verification.md#the-dev-instance-next-to-the-installed-app) and kill its sessions. Leave [local replacement](docs/release.md#local-install) to Adam or a chat outside that app.

## Layout

- `src-tauri/` owns services, IPC, SQLite and PTYs. Keep `better-sqlite3`, `node-pty` and native rebuild scripts out.
- `src/renderer/` is React/Vite. `src/shared/` holds types and generated bindings. SwiftUI lives in `ios/Argmax/`. Both clients use `fixtures/parity/`.
- Lock worktree registry writes with `lock_worktree_registry`. Only person IPC handlers mint `PersonAttestation`. Keep provider resume IDs distinct from chat IDs.
- For [remote chats](docs/remote.md#run-a-chat-on-another-mac), verify the SSH host key, profile, project, checkout and commit. Keep the bridge on loopback and agent forwarding off. If disconnected before the receipt arrives, retry the same request. Inspect unknown outcomes on the host before acting.

## Quickstart

```sh
npm ci
npm run check            # lint, format and static gates
npm run fix              # apply lint and format fixes
npm run check:changed    # before finishing, even without agent hooks
npm run push-gate        # manual checks including affected native suites
npm test                 # Vitest, perf and Cargo
npm run slow             # perf and Cargo
npm run bench:latency    # native --compare or --check
npm run test:ios         # simulator
npm run install:ios      # physical iPhone
```

Feature branch pushes leave Cargo tests, Clippy and XCTest to PR CI. Wait for green CI on the latest head before merging.

Prove changes with [verify-argmax](.agents/skills/verify-argmax/SKILL.md). Run `npm run verify` for affected renderer drives, `npm run verify -- all` for larger changes and `npm run verify -- control` to observe the intended failure. Use `npm run verify:native` for backend claims and the native window for desktop UI claims. Finish edits before verification and keep host credentials inaccessible.

For visual design, show three mockups before coding the user's pick. Report light and dark screenshots for every visual change (`npm run verify -- launcher`, `launcher-light.png` and `launcher-dark.png` under `.verify/runs/`). [Icon builds](docs/release.md#app-icons) and the mascot share [one sprite](assets/fox-mascot.txt).

## Read The Docs First

Start with [architecture](docs/architecture.md) and read the relevant guide before editing. Fix stale docs alongside code. Update [terms](GLOSSARY.md) or [decisions](docs/adr) in the same commit when they change.

- Runtime — [services](docs/runtime.md), [IPC](docs/ipc.md), [data](docs/data.md), [debugging](docs/debugging.md), [latency](docs/performance.md)
- Providers — [model changes](docs/providers.md#adding-or-retiring-a-model), [routing](docs/routing.md), [approvals](docs/approvals-checks.md), [sync](docs/session-sync.md), [usage](docs/usage.md)
- Agents — [tools](docs/agent-tools.md), [multitask](docs/multitask.md), [arcs](docs/arcs.md), [goals](docs/goals.md), [schedules](docs/scheduled-tasks.md), [memory](docs/memory.md), [skills](docs/skills.md)
- Desktop — [workspaces](docs/workspaces.md), [GitHub](docs/gh.md), [terminal](docs/terminal.md), [browser](docs/browser.md), [windows](docs/window-snapshot.md), [activity](docs/activity.md), [cards](docs/chat-cards.md), [styling](docs/styling.md)
- Phone — [remote](docs/remote.md), [performance](docs/ios-performance.md)
- Delivery — [testing](docs/testing.md), [verification](docs/verification.md), [release](docs/release.md), [Homebrew](docs/homebrew.md)
- Historical [plans](docs/plan/README.md) and [designs](docs/design/README.md)

## Enforced Rules

See [rules and test locations](docs/testing.md#enforced-rules) for details.

| Rule | Enforced by |
|---|---|
| Never hand-edit generated files. No blanket staging, stash or restore in shared checkouts | `pre-tool-use.mjs`, `generated-files.json` |
| No secrets or AI commit attribution | `.githooks/commit-msg`, `gitHooks.test.ts::refuses an AI attribution trailer`, `.githooks/pre-commit::gitleaks` |
| Keep Rust imports downward. Only named owners start processes or open sockets | `src-tauri/Cargo.toml::members`, `check-rust-boundaries.mjs`, `check-process-imports.mjs` |
| SQL in `argmax-store`, Git via `git_exec`, IPC imports only in `ipc/` and `remote/` | `rust-boundaries-baseline.json::sql-outside-store`, `rust-boundaries-baseline.json::git-outside-exec`, `rust-boundaries-baseline.json::lower-layer-imports-ipc` |
| Protect person attestations and end turns via `commit_turn_end` | `rust-boundaries-baseline.json::person-attestation-outside-ipc`, `ipc/mod.rs::person_attestation_is_minted_only_by_the_person_handlers`, `rust-boundaries-baseline.json::turn-end-outside-owner` |
| Never edit applied migrations | `migrations.rs::verify_applied_checksum`, `migrations.rs::a_released_migration_body_is_never_edited` |
| Route only to detected providers and handle every provider | `discovery.rs::AvailableProvider`, `validation.rs::ProviderId` |
| Resolve model IDs from `src/shared/providerModels.ts` | `package.json::check:provider-models`, `model_catalogue.rs::ModelId`, `providerModels.ts::ResolvedModelId`, `.oxlintrc.json::argmax/no-raw-model-id` |
| Keep pricing and routing complete and retired IDs out of production code | `export-provider-models.mjs::RETIRED_ID_ROOTS`, `pricing.rs::every_catalogue_model_and_retired_id_has_a_price`, `table.rs::every_catalogue_model_has_a_routing_answer` |
| Components use `useBridgeQuery` and `bridgeActions.ts`, never `window.argmax`. Decode with `decodeTimelineEvent()` | `.oxlintrc.json::argmax/no-timeline-payload-access`, `.dependency-cruiser.cjs`, `.oxlintrc.json::no-restricted-properties` |
| Generate the appearance script. Mascot expressions change only the face | `build-appearance-bootstrap.mjs`, `static-checks.mjs::CHECKS`, `Mascot.tsx::withExpression` |
| Keep Rust, bridge and Swift contracts aligned | `export-swift-contracts.mjs`, `check-tauri-bridge.mjs`, `channels.txt` |
| Run XCTest for every phone-visible change and preserve desktop parity | `parityTables.test.ts`, `ParityTableTests.swift`, `precheck.mjs`, `ci.yml::ios`, `package.json::test:ios` |
| Use `TranscriptScrollModel` and typography roles | `TranscriptScrollModelTests.swift`, `check-ios-fonts.mjs` |
| Bound payloads by bytes and rows | `transcript_trim.rs::the_heaviest_first_page_stays_inside_the_trim_and_wire_budgets`, `argmax-store/src/dashboard.rs::a_full_dashboard_snapshot_stays_inside_its_byte_and_row_budgets`, `event_delivery.rs::a_burst_of_large_deltas_leaves_in_pushes_inside_the_conflation_cap` |
| Use fake clocks in Vitest. The verification control must observe FAIL | `.oxlintrc.json::no-restricted-globals`, `.oxlintrc.json::argmax/no-real-time`, `verify-argmax/verify.mjs::CONTROL` |
