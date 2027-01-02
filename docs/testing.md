# Testing

Argmax has Vitest suites for the frontend, Cargo suites for the Rust backend, and XCTest suites for the iPhone app.

The suites are the first rung of the verification ladder; driving the real app
(scratch instance, bridge, screenshots) is covered in [verification.md](verification.md).

## Commands

```bash
npm run push-gate       # Run scoped checks including affected native suites
npm run push-gate -- --all  # Every lane regardless of what changed
npm test                # Run unit, perf, and Rust test suites
npm run test:unit       # Vitest unit and component tests
npm run test:perf       # Vitest performance benchmarks
npm run test:rust       # Cargo test suite for every crate in the src-tauri workspace (includes the bindings freshness test)
npm run test:ios        # XCTest suite on a simulator (see "iPhone Tests" below)
npm run lint:rust       # cargo clippy over every target, warnings are errors
npm run check          # The fast lane: oxlint with type check, oxfmt --check, and check:static in parallel; CI js-static runs this
npm run fix            # oxlint --fix, then oxfmt
npm run lint           # oxlint with type check and the argmax rules (part of check)
npm run fmt:check      # oxfmt --check (part of check)
npm run check:static   # Every static gate; push-gate runs this same list
npm run slow           # The perf budgets and the Cargo tests
npm run check:rust-boundaries # Rust layer rules, with a ratchet on existing violations
npm run doctor          # Check the local verification environment
npm run verify          # Drive the renderer in headless Chrome: launcher, chat, settings, editor
npm run verify:native   # Extra, slower lane: build and exercise a disposable app with scripted providers
```

`verify` and `verify:native` are local end-to-end loops described in [verification.md](verification.md).
`npm run verify -- ci` runs all drives and the deliberate launcher failure on
one Vite server and browser. The control opens a fresh context and writes
separate evidence under `control/`. Only its exact failure counts as success.
Other failures, checkout changes and machine-command attempts fail the job.
`verify:native` stays separate from CI and `push-gate`.

## Ratchets

The Rust layer rules record existing violations in
`scripts/rust-boundaries-baseline.json`. They fail only on new additions.
After you fix a violation, tighten the record:

```bash
node scripts/check-rust-boundaries.mjs --update
```

The latency bench keeps a record of the last accepted p50 per metric in `scripts/bench-latency/record.json`. It needs the native app, so it is not in CI. Run `npm run bench:latency -- --check` after a change that can affect latency, and `--update-record` after a win. See [performance.md](performance.md#latency-bench).

The `argmax` oxlint rules in `scripts/oxlint-plugin.mjs` have no record. Any hit fails `npm run lint`.

Do not add a new suppression. Use the fix that the error message names.

## The pre-push gate

`git push` runs [scripts/precheck.mjs](../scripts/precheck.mjs) through the
[project hook](../.githooks/pre-push). Feature branches run static checks
and, where affected, Rust formatting, JS type checks, lint, formatting,
related tests, performance checks and the renderer build and bundle budget.
PR CI owns Cargo tests, Clippy and simulator XCTest on macOS. A push without
a PR has no hosted verdict yet. Open a PR and wait for green CI on the latest
commit before merging.

To run the affected native suites locally too, use `npm run push-gate`.
This compares your checkout with the merge base of main. The hook instead
examines the refs being pushed and retains native checks for pushes to main,
tags and uncertain diffs. The table shows the manual command's scope.

| Touched | Runs |
|---|---|
| any path, docs included | `check:static` ([scripts/static-checks.mjs](../scripts/static-checks.mjs)) |
| `src/**`, `src-tauri/**`, `ios/**`, `fixtures/parity/**`, assets, HTML entrypoints, package or tool config, `scripts/**` | oxlint with type check, oxfmt --check, `vitest run --changed <merge-base>`, perf budgets |
| `src-tauri/**`, browser-blocking assets, `assets/visualization-runtime.json`, `src/shared/*.ts`, `src/shared/agentCodenames.json`, `src/shared/timelineSemanticFixtures.json`, the provider fixture or browser-blocking Swift check, Cargo or workflow config, CI reuse scripts | `cargo fmt --check`, `cargo test`, `cargo clippy -D warnings` |
| any JS lane change | `vite build` + the bundle budget |
| `ios/**`, `fixtures/parity/**`, `scripts/ios-tests.mjs`, `package.json`, `.github/workflows/ci.yml`, CI reuse scripts, `src/shared/remoteReadChannels.json`, `src/shared/timelineSemanticFixtures.json`, `assets/visualization-runtime.json` | `npm run test:ios` |

`oxlint --type-aware --type-check` (run by `npm run lint`) type-checks the
renderer with `oxlint-tsgolint` and TypeScript 7 (`typescript`, pinned exactly),
so `check` runs no separate `tsc` step. `npm run typecheck` still runs
`tsc --noEmit` for `check:changed`, which filters its diagnostics by file.

The renderer driver in `.agents/skills/verify-argmax/` (`verify`, `verify.mjs`
and `SKILL.md`) selects the same lanes as `ci.yml`. Other unrecognized
files there retain the full fallback. Paths are read from Git without quoting,
so spaces and non-ASCII filenames cannot hide a change. Documentation-only
changes run the static checks and skip the language lanes.

Rust reads shared JSON, checks generated IPC files and scans every top-level
`src/shared/*.ts` file for registered protocol schemes. A rename counts both
paths. An unclassified path or an empty diff runs every lane, including the
full Vitest suite and XCTest. Force all lanes locally with `npm run push-gate -- --all`.
For a PR, include `<!-- ci:full -->` in the description when opening it or
before the next push. Editing the description alone does not start a run.

CI compares the pull request event's base and head commits from their merge
base, so a concurrent push to the target branch cannot change the comparison.
A missing, ambiguous or empty diff runs every lane.
CI also runs `npm audit` and
`cargo audit`, because advisories change without a code change and need network.
Never bypass the hook with `--no-verify`; if a lane is wrong for the change,
fix the filters in `precheck.mjs` and `.github/workflows/ci.yml`.

### CI execution

The dependency audit starts alongside path detection. Path detection
releases all applicable jobs together. Static
checks share their install with the existing renderer build and bundle
budget on JS changes. Native work can start before a lint failure, so track
total runner time along with verdict time. The final job still waits for
all selected checks, including both dependency audits.

On a push to `main`, [ci-reuse.mjs](../scripts/ci-reuse.mjs) checks the
latest CI runs for both parents. The first must be the previous main tip
with green push CI. The second must have green first-attempt PR CI from this
repository within 24 hours. The required PR job records the temporary merge
SHA it tested. GitHub must report the same tree and both parents in order,
even if the final commit message and timestamp differ. Only then can main
reuse the selected PR checks. The changed paths job links the evidence in
its summary. The dependency audits and required verdict always run afresh.

Missing evidence, API errors, stale bases, squash merges, forced pushes and
native build dependency changes run every lane. The last case refreshes
shared build caches that PRs cannot publish to main. Use **Run workflow**
on CI or **Re-run all jobs** on the main push to force full verification.
Track reused merges separately from full native runs.

CI distributes the complete Vitest suite across eight shards. The first shard
also runs the performance budgets. The js-static job runs `npm run check`
with no lint cache.

Two macOS Rust lanes run library tests and integration checks. The integration
lane builds its test binary first, then runs tests, doctests, and Clippy in
parallel, waiting for every command and propagating failures. Both lanes must
succeed. Keep new integration tests in
the existing binary so this list remains complete. CI enables incremental
compilation for both tests and Clippy and
omits debug symbols through environment overrides. Local Cargo profiles retain
their existing debug information.

A fresh checkout makes even unchanged sources newer than a cached build.
Before compiling, each Rust lane compares tracked inputs with a manifest in
its restored target directory. Only identical paths, contents and modes get
their original timestamp. A changed path set or missing manifest keeps the
checkout times. Cargo still checks fingerprints and runs every test. Tauri
also watches the capabilities directory. Restore its timestamp only when
both snapshots contain exactly the same tracked regular files with matching
contents and modes in a flat directory. A missing directory record, new
entry, subdirectory or symlink leaves the checkout time intact. The unit
lane uses a tiny offline crate to check that a warm test runs without
recompilation, a changed test fails and a changed capability fails the build.

On [main #263](https://github.com/adamthuvesen/argmax/actions/runs/52131995561/job/161201168058)
the unit lane restored a build but recompiled all four workspace crates
in 39 s. A later push cancelled the run. To isolate checkout overhead on
Linux at 3e3cb12f, touch tracked files in a disposable checkout before
each warm `cargo test --locked -p argmax-store --lib --no-run` invocation.
Alternate unmodified checkout times with the restore step, including its
cost. After a warmup pair that overlapped the initial build, five pairs
on a shared four-CPU machine took 29.59 s median (27.03–36.48) and 3.41 s
(1.58–3.51), respectively. Three workspace crates rebuilt in each control
and zero in each restored run. These measure local build time only.
Compare elapsed time and summed job seconds on the same hosted gates.
[Full PR #262](https://github.com/adamthuvesen/argmax/actions/runs/52127430701)
took 487 s elapsed, 6 s before the first job, and 24.65 runner-minutes.

Each Rust lane caches dependencies, workspace artifacts, and incremental
state by platform, lane, dependency inputs and workspace contents. Main
restores the same workspace or the most recent build with matching manifests,
lockfile, toolchain and Cargo configuration. It saves a new cache only on
a miss or a workspace change. Renderer-only and docs-only merges can reuse
the exact cache without another upload.

A PR can also restore an older build for the same platform and lane after a
dependency change. Only a completely cold PR seeds its own scoped cache.
Main excludes this broader fallback to keep old dependency versions out of
successive shared caches. Cache hits never skip Cargo checks or tests.

The dependency audit runs on every pull request and every push to `main`.
Advisories can appear without a lockfile change, so limiting the PR audit to
dependency updates lets an unrelated merge discover a new advisory only after
it lands.

#### Native timing exception

Full native runs exceed the three-minute goal. Keep their times separate
from filtered PRs. On [PR #308](https://github.com/adamthuvesen/argmax/actions/runs/53271659847/job/164973519533)
the iOS job took 424 s with 70/70 compiler hits. Xcode spent 208.5 s
reaching the first suite after the test command began, then 73.8 s in
XCTest. Installation, launch and readiness accounted for 139.2 s of that
startup. The [cold](https://github.com/adamthuvesen/argmax/pull/267) and
[warm](https://github.com/adamthuvesen/argmax/pull/288) trials that booted
the simulator during compilation both increased total job time.

Revisit on a faster hosted image or an isolated, clean simulator at the
same cost. Compare workflow creation through the final verdict and total
runner time. Keep both simulator architectures, fresh app installation,
app-hosted WebKit and layout coverage, Cargo, Clippy and the audits.

#### CI timing baseline at 79fbba42

The 30 CI runs ending at [main #256](https://github.com/adamthuvesen/argmax/actions/runs/52123532228)
included 16 successes, four PR failures, one main failure and nine cancelled
main pushes (two with no jobs). Main uses cancel-in-progress per ref. Count
those outcomes separately so early exits cannot improve the success timings.

Seconds below are median / nearest-rank p90 / maximum. The first wait runs
from creation to the first job start. Execution spans that start through the
workflow update at completion, including inter-job waits. Total includes both.
Group successful jobs by gate set before comparing changes. The full group
combines three main pushes and one PR with the same gates. One docs PR took
115 seconds overall. The sample spans a Rust cache change and is too small to
estimate a stable tail.

| Gates | Runs | First wait | Execution | Total |
|---|---:|---:|---:|---:|
| All 17 | 4 | 27.5 / 219 / 219 | 591.5 / 635 / 635 | 632.5 / 812 / 812 |
| 16 without iOS | 5 | 8 / 9 / 9 | 742 / 895 / 895 | 748 / 903 / 903 |
| 14 without Rust or iOS | 6 | 8 / 10 / 10 | 305 / 701 / 701 | 314 / 709 / 709 |

In every full run iOS finished last before fan-in. In the latest one,
[520 XCTest cases](https://github.com/adamthuvesen/argmax/actions/runs/52123532228/job/161175420738)
took 34.5 s inside a 253 s test invocation after a 237 s build.
[Rust unit](https://github.com/adamthuvesen/argmax/actions/runs/52123532228/job/161175420959)
restored a cache but still took 432 s, including 172 s for app tests and
82 s for store tests. Integration took 221 s. In JS-only runs the last
job before fan-in was renderer verification. [One waited 546 s](https://github.com/adamthuvesen/argmax/actions/runs/52108457441)
after static checks before a 59 s renderer job. Always inspect job start
and end timestamps in addition to workflow duration.

**Store fixture experiment.** Five alternating runs per side on a shared
four-CPU Linux container at the revision above, test debug symbols disabled.
Run the compiled `argmax-store` library test binary with the filters below.
Time each invocation including initialization. No test selection changed
between paired runs. Local timings include CPU contention and cannot predict
hosted wall time.

| Filter | Median seconds before (range) | Median seconds after (range) |
|---|---:|---:|
| `dashboard::tests:: --test-threads=1` (12 tests) | 28.35 (27.12–31.29) | 4.09 (2.89–5.28) |
| `native_claude_agent_history_links_continuations_without_hiding_them` | 32.01 (18.54–49.49) | 5.64 (4.67–10.41) |

The first comparison isolates copying an empty migrated database instead
of applying all migrations for each in-memory fixture. The second holds
that change fixed and reuses the persisted followup identity for filler
events. The last row still exercises identity lookup after 2,000 inserts.
Dropping one slot from the history query failed the length assertion at
1,999 instead of 2,000. The full store suite passed 245 tests, including
the added isolation check. File-backed startup and migration tests still
build from scratch.

## TypeScript Tests

- **Framework:** Vitest with Testing Library. Config in [vitest.config.ts](../vitest.config.ts) and setup in [src/test/setup.ts](../src/test/setup.ts).
- **DOM vs Node Environment:** `.test.tsx` runs under jsdom; `.test.ts` runs under node for speed. `.test.ts` files that require DOM/browser globals (`window`, `document`, `localStorage`) use a `// @vitest-environment jsdom` docblock.
- **DOM Queries:** Query by role, accessible name, label, or title rather than CSS classes.
- **Mocks:** Browser preview and shell tests mock `window.argmax` using [src/test/appTestHarness.ts](../src/test/appTestHarness.ts).
- **The prompt editor:** jsdom has no layout, so the suite renders the composers' lazy `ComposerEditor` as the textarea it shows while the CodeMirror chunk loads (`ComposerFallbackField`, wired in [composerEditorMock.tsx](../src/test/composerEditorMock.tsx)), the way it already swaps the file editor. That mock proves the composers' own behavior and nothing about CodeMirror. The editor is covered against a real `EditorView` in [composerEditor/extensions.test.tsx](../src/renderer/components/composerEditor/extensions.test.tsx) and [ComposerEditorView.test.tsx](../src/renderer/components/ComposerEditorView.test.tsx) (chips, atomic Backspace, clipboard, IME guard, undo) and [ComposerEditor.test.tsx](../src/renderer/components/ComposerEditor.test.tsx) (the hand-over from the textarea), and in a real browser by `node scripts/verification/composer-editor.mjs`. A test that needs the real wrapper calls `vi.unmock("./ComposerEditor.js")`; one that needs the editor inside a composer remaps the module to the view (`vi.mock("./ComposerEditor.js", ...)` returning `ComposerEditorView`), as [SessionComposer.editor.test.tsx](../src/renderer/components/SessionComposer.editor.test.tsx) and [LaunchSurface.editor.test.tsx](../src/renderer/components/LaunchSurface.editor.test.tsx) do for undo, cut, submit and the draft switch. [jsdomCodeMirror.ts](../src/test/jsdomCodeMirror.ts) gives jsdom the zeroed layout CodeMirror measures.
- **Timers:** A test that waits on a `setInterval` or `setTimeout` in the component must fake it (`vi.useFakeTimers`, or `toFake: ["setInterval", "clearInterval"]` when `waitFor` still needs real `setTimeout`) and advance it with `vi.advanceTimersByTimeAsync`. Sleeping through a real interval is the suite's largest cost and its main flake source on shared CI runners. The same goes for work paced by `requestAnimationFrame`, such as the transcript's render-window fill: fake `requestAnimationFrame` with the timers and step it inside `act`, as [SessionConversation.window.test.tsx](../src/renderer/components/SessionConversation.window.test.tsx) does, rather than waiting on real frames with a long `findBy` timeout.
- **Performance Benchmarks:** Run through [vitest.perf.config.ts](../vitest.perf.config.ts) and [src/test/perf.test.ts](../src/test/perf.test.ts).

## iPhone Tests

`npm run test:ios` ([scripts/ios-tests.mjs](../scripts/ios-tests.mjs)) regenerates
the Xcode project, builds the `ArgmaxTests` target, and runs it on a simulator
named "Argmax Test Lane", which it creates when it is missing. The manual push gate runs it
for the paths in the table above. [precheck.test.ts](../src/test/precheck.test.ts)
checks the external resources in [project.yml](../ios/Argmax/project.yml) against both filters.
A rename counts as a deletion and an addition. CI runs the same command in
a path-filtered macOS job and on full `main` runs. The log goes to
`node_modules/.cache/ios-tests/last-run.log`, and a failed run also prints each
XCTest assertion line, so a CI log says what failed and not only which test.
`--only ParityTableTests` narrows a run to one class, or to `Class/testMethod`.

[VisualizationTestWindow](../ios/Argmax/Tests/VisualizationTestWindow.swift)
hosts WebKit on a foreground scene and restores the previous key window on exit.
Each phase waits for its own condition with a 30 s ceiling, including navigation
and the expected bridge messages. A cold WebContent process can take more than
5 s on a shared simulator.

CI enables Xcode’s content-addressed compiler cache with
`ARGMAX_IOS_COMPILER_CACHE=1`. Snapshots share a runner image, architecture,
Xcode build and simulator SDK. Xcode checks each compiler input on reuse.
The archive excludes DerivedData, package checkouts and test products.
Every run resolves packages, builds the generic simulator destination, links
and runs the suite. On a warm cache, target hits and misses appear in the log.

The log separates setup, compilation, the simulator check and the test command.
CI lists the ten slowest timed cases and five most expensive classes by
summed case time when XCTest emits individual timings. These sums exclude
setup outside the cases. Where Xcode’s diagnostics are available, CI also reports installation,
launch, first suite and teardown times. Timing never determines pass or fail.
XCTest elapsed time is part of that command. A failed simulator preflight may
retry once before any case starts. A missing or empty test count fails the run.

On 4 November 2026 the suite ran 494 tests on an already booted simulator in
81 s from empty DerivedData (59 s build, 22 s tests) and 21 s with nothing to
rebuild. Booting the simulator first raised the test step to 50–60 s.

UI tests and `NativePerformanceTests` stay out of this lane. See
[ios-performance.md](ios-performance.md#run-the-checks).

When `xcodebuild -checkFirstLaunchStatus` fails, xcodebuild lists no simulator.
The script then warns and injects the test bundle into the app through the
CoreSimulator `simctl`. This path selects XCTest classes from the test sources
because a file can declare multiple classes.
The fix is `sudo xcodebuild -runFirstLaunch`, which needs an administrator.

### Rules that exist on both platforms

A rule that the desktop and the phone both implement has one case table in
[fixtures/parity](../fixtures/parity):

| Table | Desktop | Phone |
|---|---|---|
| `chat-detail.json` | `sessionTurnView.ts`, `uiPreferences.ts` | `MobileChatDetail.swift`, `MobileTranscriptRows.swift` |
| `inline-math.json` | `normalizeMathDelimiters.ts`, read back through remark-math | `TranscriptMarkdownPreparation.swift` |
| `workspace-chat.json` | `workspaceChat.ts` | `ChatSections.swift` |

[parityTables.test.ts](../src/renderer/lib/parityTables.test.ts) and
[ParityTableTests.swift](../ios/Argmax/Tests/ParityTableTests.swift) run each table
against the real functions. To change a rule, change the table first, then both
functions. Where the platforms really differ, a case carries a `desktop` or
`phone` object with that platform's expected value and a `reason`. A new mirrored
rule gets a new table.

### Recorded scroll sequences

[TranscriptScrollModel](../ios/Argmax/Sources/Transcript/TranscriptScrollModel.swift)
holds every transcript scroll decision. The `scroll-*.json` files in
`ios/Argmax/Tests/Fixtures` are event sequences recorded from the real list in
hosted `NativeTranscriptListTests` runs. Each step holds the event, the props, and
the decisions the model made. A deliberate behavior change needs a new recording.
Sequences a hosted test cannot perform, such as a drag during layout, are written
out in [TranscriptScrollModelTests](../ios/Argmax/Tests/TranscriptScrollModelTests.swift).

## Rust Tests

Unit tests live inline in `src-tauri/src`. Integration tests are one binary,
[src-tauri/tests/integration](../src-tauri/tests/integration), with one module
per subsystem (IPC command parity and bindings freshness, workspace lifecycles,
provider sessions, session sync, multitask, git operations) and shared fixtures
under `support/`. One binary means one link of the crate per `cargo test`;
add a new module to `main.rs` rather than a new file under `tests/`.

Tests marked `#[ignore]` need a real provider CLI or the developer's own
transcript store and only run by hand.

### Running Specific Tests

Run a single test by name:

```bash
cargo test --manifest-path src-tauri/Cargo.toml <test_name>
```

Run only the integration binary, or only the unit tests:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test integration
cargo test --manifest-path src-tauri/Cargo.toml --workspace --lib
```

## Enforced rules

Use this table to find the source of a failed check. The [root guide](../AGENTS.md#enforced-rules)
groups related checks by task. [check-docs.mjs](../scripts/check-docs.mjs) validates the
file and symbol references in that guide. Keep both tables in sync.

[Agent hooks](../scripts/agent-hooks/) give feedback after edits and run
`check:changed` at the end of a turn. Add path guidance to
[feedback-rules.json](../scripts/agent-hooks/feedback-rules.json).
Clients without hooks still run `npm run check:changed` before finishing.
Without explicit paths it checks the working tree against the merge base with
local `main`'s fetched remote `main`, or `origin/main` when tracking is unset.
It uses local `main` if that remote ref is absent and includes untracked files.
It does not fetch. If Git cannot find a unique merge base, fetch the missing
history before retrying. Named checks and the push hook select files separately.
See [ratchets](#ratchets) before changing an enforcement baseline.

| Rule | Enforced by |
|---|---|
| Do not hand-edit generated files | [`scripts/agent-hooks/pre-tool-use.mjs`](../scripts/agent-hooks/pre-tool-use.mjs), list in [`scripts/generated-files.json`](../scripts/generated-files.json) |
| Do not use blanket staging, stash, or restore in a shared checkout | [`scripts/agent-hooks/pre-tool-use.mjs`](../scripts/agent-hooks/pre-tool-use.mjs) |
| No AI attribution in commit messages | [`.githooks/commit-msg`](../.githooks/commit-msg), [`src/test/gitHooks.test.ts::refuses an AI attribution trailer`](../src/test/gitHooks.test.ts) |
| Decode timeline semantics with `decodeTimelineEvent()` | [`.oxlintrc.json::overrides.rules.argmax/no-timeline-payload-access`](../.oxlintrc.json) |
| The store, process, and contracts crates cannot import upward | Crate graph in [`src-tauri/Cargo.toml::members`](../src-tauri/Cargo.toml), compile errors E0432 and E0433, [`scripts/check-rust-boundaries.mjs`](../scripts/check-rust-boundaries.mjs) |
| SQL lives in `argmax-store` | [`scripts/rust-boundaries-baseline.json::sql-outside-store`](../scripts/rust-boundaries-baseline.json) |
| Run git through `argmax_process::git_exec` | [`scripts/rust-boundaries-baseline.json::git-outside-exec`](../scripts/rust-boundaries-baseline.json) |
| Only `ipc/` and `remote/` import `crate::ipc` | [`scripts/rust-boundaries-baseline.json::lower-layer-imports-ipc`](../scripts/rust-boundaries-baseline.json) |
| Only a person IPC handler mints a `PersonAttestation` | [`scripts/rust-boundaries-baseline.json::person-attestation-outside-ipc`](../scripts/rust-boundaries-baseline.json), [`src-tauri/src/ipc/mod.rs::person_attestation_is_minted_only_by_the_person_handlers`](../src-tauri/src/ipc/mod.rs) |
| A route lands only on a provider the availability probe reported | [`src-tauri/src/providers/discovery.rs::AvailableProvider`](../src-tauri/src/providers/discovery.rs) |
| A turn ends only through `commit_turn_end` | [`scripts/rust-boundaries-baseline.json::turn-end-outside-owner`](../scripts/rust-boundaries-baseline.json) |
| Renderer layers from bottom to top are shared, lib and state, hooks, components. Import downward. | [`.dependency-cruiser.cjs`](../.dependency-cruiser.cjs) |
| No secrets in staged files. The hook warns and skips scanning if gitleaks is missing. | [`.githooks/pre-commit::gitleaks`](../.githooks/pre-commit) |
| Components read with `useBridgeQuery` and write through `data/bridgeActions.ts`, never `window.argmax` | [`.oxlintrc.json::overrides.rules.no-restricted-properties`](../.oxlintrc.json) |
| Do not hand-edit the appearance script in `index.html` | [`scripts/build-appearance-bootstrap.mjs`](../scripts/build-appearance-bootstrap.mjs), [`scripts/static-checks.mjs::CHECKS`](../scripts/static-checks.mjs) |
| Model facts live in `src/shared/providerModels.ts`. Rust and the phone read generated copies | [`package.json::scripts.check:provider-models`](../package.json), [`scripts/generated-files.json`](../scripts/generated-files.json) |
| Production code does not name a retired model id | [`scripts/export-provider-models.mjs::RETIRED_ID_ROOTS`](../scripts/export-provider-models.mjs) |
| Every catalogue model has a price and a routing answer | [`src-tauri/src/providers/pricing.rs::every_catalogue_model_and_retired_id_has_a_price`](../src-tauri/src/providers/pricing.rs), [`src-tauri/src/routing/table.rs::every_catalogue_model_has_a_routing_answer`](../src-tauri/src/routing/table.rs) |
| Use fake timers and dates in Vitest | [`.oxlintrc.json::overrides.rules.no-restricted-globals`](../.oxlintrc.json), [`.oxlintrc.json::overrides.rules.argmax/no-real-time`](../.oxlintrc.json) |
| A stored model id reaches a launch or a route only as a resolved id | [`src-tauri/src/providers/model_catalogue.rs::ModelId`](../src-tauri/src/providers/model_catalogue.rs), [`src/shared/providerModels.ts::ResolvedModelId`](../src/shared/providerModels.ts), [`.oxlintrc.json::overrides.rules.argmax/no-raw-model-id`](../.oxlintrc.json) |
| A dispatch on a provider names every provider | [`src-tauri/crates/argmax-contracts/src/validation.rs::ProviderId`](../src-tauri/crates/argmax-contracts/src/validation.rs) |
| Chat-detail levels, inline-math pairing, and the workspace's chat agree on desktop and phone | [`src/renderer/lib/parityTables.test.ts`](../src/renderer/lib/parityTables.test.ts), [`ios/Argmax/Tests/ParityTableTests.swift`](../ios/Argmax/Tests/ParityTableTests.swift) |
| The phone's chat-list and transcript responses come from the Rust bindings | [`scripts/export-swift-contracts.mjs`](../scripts/export-swift-contracts.mjs), [`scripts/static-checks.mjs::CHECKS`](../scripts/static-checks.mjs) |
| A change the phone's suite can see runs that suite | [`scripts/precheck.mjs`](../scripts/precheck.mjs), [`.github/workflows/ci.yml::ios`](../.github/workflows/ci.yml), [`package.json::scripts.test:ios`](../package.json) |
| Keep transcript scroll decisions in `TranscriptScrollModel` | [`ios/Argmax/Tests/TranscriptScrollModelTests.swift`](../ios/Argmax/Tests/TranscriptScrollModelTests.swift) |
| IPC channels match between Rust and the bridge | [`scripts/check-tauri-bridge.mjs`](../scripts/check-tauri-bridge.mjs), list in [`src-tauri/tests/fixtures/channels.txt`](../src-tauri/tests/fixtures/channels.txt) |
| iPhone type goes through the roles in `Typography.swift` | [`scripts/check-ios-fonts.mjs`](../scripts/check-ios-fonts.mjs) |
| Never edit an applied migration | [`src-tauri/crates/argmax-store/src/migrations.rs::verify_applied_checksum`](../src-tauri/crates/argmax-store/src/migrations.rs), [`src-tauri/crates/argmax-store/src/migrations.rs::a_released_migration_body_is_never_edited`](../src-tauri/crates/argmax-store/src/migrations.rs) |
| A mascot expression changes only its face | [`src/renderer/components/Mascot.tsx::withExpression`](../src/renderer/components/Mascot.tsx) |
| Pair `npm run verify` with `npm run verify -- control` and require the deliberate FAIL | [`.agents/skills/verify-argmax/verify.mjs::CONTROL`](../.agents/skills/verify-argmax/verify.mjs) |
| A new module cannot start a process or open a socket outside a named owner | [`scripts/check-process-imports.mjs`](../scripts/check-process-imports.mjs), [`scripts/check-rust-boundaries.mjs`](../scripts/check-rust-boundaries.mjs) |
| A payload that crosses to the renderer or the phone stays inside a byte and row budget (sizes only, never timing) | [`src-tauri/src/remote/transcript_trim.rs::the_heaviest_first_page_stays_inside_the_trim_and_wire_budgets`](../src-tauri/src/remote/transcript_trim.rs), [`src-tauri/crates/argmax-store/src/dashboard.rs::a_full_dashboard_snapshot_stays_inside_its_byte_and_row_budgets`](../src-tauri/crates/argmax-store/src/dashboard.rs), [`src-tauri/src/event_delivery.rs::a_burst_of_large_deltas_leaves_in_pushes_inside_the_conflation_cap`](../src-tauri/src/event_delivery.rs) |
