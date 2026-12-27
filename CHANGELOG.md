# Changelog

Notable changes to Argmax. Sections up to 0.3.0 predate tagging, so each lists
the changes made while `package.json` carried that version, with the date of
the commit that set it. From `v0.5.0` on, a section is a release and its text
is what goes in the GitHub Release notes — see
[docs/release.md](docs/release.md). "Unreleased" covers work on `main` that no
tag has shipped yet.

Argmax is pre-1.0 and every release is marked a pre-release on GitHub.

## Unreleased

### Changed

- Router coding, research, and questions launch on Sonnet 5.5. Balance standard coding and research use Sonnet 5.5 at high effort, and Balance standard and heavy mechanical work uses it at medium. Frontier light mechanical work uses Sonnet 5.5 at medium. Light mechanical work on Speed and Balance stays on Composer, and reviews stay on Opus. Grok is no longer a launch model. A Speed follow-up stays on Sonnet until the next task is a review. When routing fails, Speed falls back to Sonnet 5.5 at medium effort.

### Added

- Cursor can launch Gemini 4 Neon (`gemini-4-neon-medium`), with effort through Extra High and no Fast variant. Usage estimates price it at Cursor's $3/$15 rate.
- Cursor can launch Claude Sonnet 5.5 (`claude-sonnet-5-5-medium`), with effort through Max. The CLI has no Fast variant for it.
- Cursor can launch Gemini 4 Hydrogen (`gemini-4-hydrogen-medium`), with effort through Extra High, and Gemini 4 Carbon and Argon (`gemini-4-carbon-medium`, `gemini-4-argon-medium`), with effort through High. None has a Fast variant. Gemini 4 Hydrogen replaces Gemini 3.8 Flash in the picker, and saved Gemini 3.8 Flash chats continue on Hydrogen.

### Changed

- Claude's Sonnet row is Sonnet 5.5 (`claude-sonnet-5-5`) on the 1M window, at the same $2/$10 rate as Sonnet 5. Title calls use it. A stored Sonnet 5 pick or chat follows Sonnet 5.5, and old Sonnet 5 chats are labeled Sonnet 5.5.

### Fixed

- Revert to a turn works in checkouts with a large `node_modules` or `target`. Listing every ignored file overran git's output limit, so the revert was refused.
- Saving an edit in the file panel keeps the file's CRLF or mixed line endings instead of rewriting every line, and undo no longer brings the previous tab's text into the file you switched to.
- A setup command or check settles when its command exits, even if it left a server running, and output that is not UTF-8 no longer fails it.
- Forking a chat into its own worktree works when an uncommitted file is not UTF-8.

## 0.5.1 — 2026-09-22

### Added

- Claude and Cursor can launch Opus 5.5. Claude uses `claude-opus-5-5` on the
  1M window at $4/$20. Cursor uses `claude-opus-5-5-medium`, with effort through Max.

### Changed

- Mermaid diagrams use the space beside the workspace card.
- The launch composer follows the chat width setting, and stays at least as
  wide as level 3 so the project and branch pickers fit.

### Fixed

- Dragging a sidebar row no longer drag-selects the chat list.
- The universal release bundle no longer expects the helper binaries. v0.5.0
  failed while copying `export-bindings`, which that build does not produce.

## 0.5.0 — 2026-09-20

First tagged release, and the first installable one: a signed, notarized
universal DMG rather than a repository to clone.

### Added

- A tag-driven release: pushing `v*` builds a universal macOS DMG and opens a
  draft GitHub Release with it attached. Installing no longer means cloning
  the repo. A Homebrew cask is ready for a personal tap.

### Changed

- Provider catalog: Claude default is Opus 5; Codex offers GPT-6 Astra and GPT-5.6 Sol/Terra/Luna
  (default Sol · Medium); Cursor offers Grok 4.6, Gemini 3.7 Flash, the GPT-5.6
  family, and Opus 5 Thinking (replacing GPT-5.5 / Opus 4.8 / Gemini 3.5).
- Launcher and Settings default to GPT-5.6 Sol at Medium effort.

### Fixed

- Cursor usage is priced from the launched model instead of falling through
  to `cursor-unknown`.
- Startup watcher restore skips a missing checkout instead of first claiming
  recursive watches are unavailable.
- Follow-ups show the agent starting work right away instead of leaving the
  chat blank for the seconds a provider takes to resume: the chat treats a send
  from the composer or a card as the start of a turn rather than waiting for the
  session state flip, and a new turn no longer inherits the previous gap's
  Thinking delay.
- In dev and test builds, one session's panic no longer takes down parallel
  sessions: shared runtime mutexes recover from poisoning instead of
  cascading panics, with a containment test. Release builds compile with
  `panic = "abort"`, where any panic still ends the whole process.

## 0.3.0 — 2026-07-03

### Added

- Subagent activity: side pane and tabbed panes with codenames for agents a
  session spawns (#63, #64).
- Composer effort slider, context-window usage ring, and model picker polish
  (#60).
- Animated pixel field in the new-session composer.

### Changed

- Simplified runtime, IPC, and settings after the architecture refactor (#65).
- Stripped the reasoning-effort control out of the model picker; effort lives
  in the composer (#62).
- Settings and diagnostics pages polished; purple theme removed in favor of
  the accent tint.
- Routine dependency refresh across cargo and npm lockfiles (#61).

### Fixed

- Codex sessions load the user's Codex config (#66).
- Launcher context sizing is responsive.
- File tree preserves scroll position; tail thinking indicator no longer
  flashes early.

## 0.2.0 — 2026-05-29

### Added

- Ported the whole runtime from Electron/Node to Rust + Tauri: SQLite via
  `rusqlite`, PTYs via `portable-pty`, IPC via `tauri-specta` bindings (#3).
- Per-launch Worktree toggle: run in the current checkout or an isolated
  worktree (#12).
- Generated session titles (#52) and a flat date-grouped session view in the
  sidebar (#10).
- Sidebar status/PR markers and a session cap (#53).
- Configurable accent tint (#38).
- Provider setup detection and chat UI polish (#5).
- Gemini 3.5 Flash as a Cursor model; Codex default moved to GPT-5.5.
- CI hardening: job timeouts, bundle gate, dependency audit, coverage report
  (#19), parallelized required checks (#50).

### Changed

- Split provider and renderer responsibilities (#34) and the session
  conversation surface (#49).
- Friendlier out-of-box defaults for font, model, launcher, and chat detail
  (#15).
- Frontend toolchain upgraded to Vite 8 / Vitest 3 (#40).
- Launcher defaults to the live checked-out branch, default branch pinned
  atop the picker.

### Fixed

- Login-shell environment hydration for packaged-app launches.
- Chat scroll, streaming answer placement, thinking-state, and layout fixes
  across the transcript and sidebar (#11, #35, #45, #46, #51, #58).
- Env-secret filtering generalized for checks; `argmax-asset` scheme
  registered (#17).
- Refresh/send error handling made loud instead of silent (#18).

## 0.1.0 — 2026-05-08

### Added

- Initial local command center: provider sessions for Claude Code, Codex, and
  Cursor with persistent transcripts, review tools, checks, and approvals.
- Dashboard deltas streamed to the renderer over SQLite-backed cursors.
- Model picker, session switching, conversation resume, slash-command
  discovery for Claude and Codex.
- Tool-call timeline, project folder picker, launcher pickers, and the first
  Electron-based packaging (later replaced by Tauri in 0.2.0).
- Renamed the app from Maestro to Argmax.
