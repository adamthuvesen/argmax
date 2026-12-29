# Argmax

![License](https://img.shields.io/github/license/adamthuvesen/argmax) ![Rust](https://img.shields.io/badge/rust-1.100%2B-orange)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/icon-dark.png">
    <img src="assets/icon.png" alt="Argmax mascot" width="96" height="96">
  </picture>
</p>

A local desktop app for running Claude Code, Codex, Cursor Agent, OpenCode, and Grok Build in parallel, in isolated git worktrees or a shared checkout.

Argmax stores chats and app state locally and uses your installed provider CLIs and their authentication.

![Argmax New chat screen with the project sidebar, model picker, and worktree option](assets/screenshots/hero.png)

## Features

- Parallel chats, persistent transcripts, and subagent activity views.
- Diff review, file editing, local checks, and GitHub PR / CI tracking.
- Integrated terminal and browser, with MCP tools for agents to use the browser and coordinate sessions.
- Scheduled tasks, token usage and cost estimates, and project learnings.
- Side chats without choosing a project, and multitasks dispatched from an ongoing chat.
- Import and resume external Claude Code chats with [chat sync](docs/session-sync.md).
- Optional [mobile access over Tailscale](docs/remote.md).

## Install

macOS 11 or later. Download the latest DMG from [Releases](https://github.com/adamthuvesen/argmax/releases) and drag Argmax to Applications.

Argmax runs the coding agent CLIs you already have, so install and log into at least one first — it detects `claude`, `codex`, `cursor-agent`, `opencode`, and `grok` from your shell environment:

```bash
curl -fsSL https://claude.ai/install.sh | bash   # or any of the others
```

See [providers](docs/providers.md) for what each one supports. GitHub PR / CI tracking also wants an authenticated `gh` CLI.

Then add a local Git project, choose a provider and model, and send your first prompt. Turn on **Worktree** for an isolated checkout, or leave it off to work in the shared checkout. Configure project setup and check commands in Settings.

> Argmax is pre-1.0 and released as an alpha. Releases are signed and notarized, so they open without a Gatekeeper warning — but expect rough edges, and expect them to change. [Report anything you hit.](https://github.com/adamthuvesen/argmax/issues)

See [CHANGELOG.md](CHANGELOG.md) for release history.

## Build from Source

For local checks, use the Node.js version in [`.node-version`](.node-version), npm, Git, and Chrome or Chromium.

```bash
npm ci
npm run check
npm run verify -- launcher
```

The launcher drive uses demo data without a provider. Set `CHROME_PATH` if it cannot find your browser.

To run the native dev app, install Rust 1.100+, the Xcode Command Line Tools, and a supported provider CLI.
Run `npm run tauri:dev:isolated` to start it with a separate profile.

`npm run tauri:build` produces a DMG for your own architecture; `npm run tauri:build:universal` produces the Intel + Apple silicon bundle a release ships. See [release](docs/release.md) for signing and the tag-driven release flow.

### Static UI Demo

Run the renderer in a browser using mock data from [`src/renderer/demoSnapshot.ts`](src/renderer/demoSnapshot.ts):

```bash
npx vite --host 127.0.0.1
```

## Using Argmax

- [Review and workspaces](docs/workspaces.md): inspect diffs, edit files, and archive completed work. Agents in a shared checkout see each other's edits.
- [Agent tools](docs/agent-tools.md): providers receive the `argmax` MCP tools for browser interaction and session coordination.
- [Scheduled tasks](docs/scheduled-tasks.md): run saved prompts on a schedule while the app is running. Missed runs collapse into one run when it reopens.
- [Usage](docs/usage.md): inspect tokens and cost estimates. Coverage varies by provider, and list-price estimates can differ from subscription charges.
- [Mobile access](docs/remote.md): enable Remote access in Settings and pair a phone over Tailscale.
- [Approvals and checks](docs/approvals-checks.md): provider defaults apply to new installations. Native permission handling varies by provider.

## Stack

| Layer | Tooling |
|---|---|
| Runtime | Tauri 2 + Rust |
| Renderer | React 19 + Vite + plain CSS |
| Persistence | SQLite via `rusqlite` with FTS5 sidecars |
| PTY | `portable-pty` |
| IPC | `#[tauri::command]` + `tauri-specta` bindings |
| Tests | Vitest + Testing Library + Cargo tests |
| Packaging | Tauri bundler (`dmg`, `app`) and Tauri updater |

## Commands

Canonical command list: [AGENTS.md](AGENTS.md#quickstart). See
[testing](docs/testing.md) for checks, [verification](docs/verification.md)
for end-to-end scenarios, and [release](docs/release.md) for packaging.
Production bundles are written to `src-tauri/target/release/bundle/`.

## Layout

Canonical layout: [AGENTS.md](AGENTS.md#layout).

Runtime database state is stored in `argmax.sqlite` under the Tauri app data folder. `ARGMAX_DATA_DIR` overrides the app data folder for a separate local profile. See [data](docs/data.md) for persistence details.

Start with the [architecture guide](docs/architecture.md) for subsystem documentation and [AGENTS.md](AGENTS.md) for contributor conventions.
