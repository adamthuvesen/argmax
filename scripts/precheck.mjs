#!/usr/bin/env node
// Branch pushes run scoped local checks and leave native builds to PR CI.
// Run npm run push-gate explicitly to include affected native suites.
//
//   node scripts/precheck.mjs            # scope from the diff against main
//   node scripts/precheck.mjs --all      # every lane, whatever changed
//   node scripts/precheck.mjs --base X   # diff against ref X instead of main
//
// Scope is decided from every file that differs from the merge base with
// main, committed or not, plus untracked files. Foreign edits in a shared
// checkout can only widen the scope, never hide a change.
//
// Each step runs to completion; the first failure ends the run with a
// non-zero exit so the push is refused. Long commands write straight to the
// terminal — nothing here pipes a build through `tail`, which would hide its
// exit code.

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// `git push` exports GIT_DIR / GIT_INDEX_FILE into the hook, and `git -c`
// adds GIT_CONFIG_PARAMETERS. Every check runs as a child of this process, so
// tests that seed a temp repo would inherit them and write to this checkout
// instead. Drop every GIT_* once here; merge-base still uses cwd discovery.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key];
}

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CARGO_MANIFEST = "src-tauri/Cargo.toml";
const ZERO_SHA = "0000000000000000000000000000000000000000";

const args = process.argv.slice(2);
const runEverything = args.includes("--all");
const baseIndex = args.indexOf("--base");
const requestedBase = baseIndex >= 0 ? args[baseIndex + 1] : null;
if (baseIndex >= 0 && !requestedBase) {
  console.error("error: --base needs a ref");
  process.exit(2);
}

// When called from git's pre-push hook, positional args are [remote_name, remote_url].
const targetRemote = args[0] && !args[0].startsWith("-") ? args[0] : null;

function git(...gitArgs) {
  const run = spawnSync("git", gitArgs, { cwd: ROOT, encoding: "utf8" });
  return run.status === 0 ? run.stdout : null;
}

function parsePushStdin() {
  if (process.stdin.isTTY) return null;
  let input = "";
  try {
    input = readFileSync(0, "utf8");
  } catch {
    return null;
  }
  if (!input.trim()) {
    // If called with a target remote argument from git, git invoked the hook
    // with 0 refs (e.g. non-fast-forward rejected ref updates or empty push).
    return targetRemote ? [] : null;
  }
  const lines = input
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const entries = [];
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length >= 4) {
      entries.push({
        localRef: parts[0],
        localSha: parts[1],
        remoteRef: parts[2],
        remoteSha: parts[3],
      });
    }
  }
  return entries;
}

function mergeBase(headRef = "HEAD", remote = null) {
  const primaryRemote = remote || "origin";
  const candidates = requestedBase
    ? [requestedBase]
    : [`${primaryRemote}/main`, "origin/main", "main"];
  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const base = git("merge-base", headRef, candidate);
    if (base) return { ref: candidate, sha: base.trim() };
  }
  if (requestedBase) {
    console.error(`error: cannot find a merge base with ${requestedBase}`);
    process.exit(2);
  }
  return null;
}

function changedFiles(base) {
  const tracked = git("diff", "--name-only", "--no-renames", "-z", base.sha);
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  if (tracked === null || untracked === null) {
    console.error("error: cannot determine changed files");
    process.exit(1);
  }
  return new Set(`${tracked}${untracked}`.split("\0").filter(Boolean));
}

// These files define the renderer job. Like ci.yml they select every lane,
// with native work delegated only for an ordinary feature-branch push.
const VERIFY_DRIVER = /^\.agents\/skills\/verify-argmax\/(?:verify(?:\.mjs)?|SKILL\.md)$/;
const CI_REUSE = /^scripts\/ci-reuse(\.test)?\.mjs$/;
const IOS_PATHS = [
  CI_REUSE,
  /^package\.json$/,
  VERIFY_DRIVER,
  /^ios\//,
  /^fixtures\/parity\//,
  /^scripts\/ios-tests\.mjs$/,
  /^\.github\/workflows\/ci\.yml$/,
  /^src\/shared\/(remoteReadChannels|timelineSemanticFixtures)\.json$/,
  /^assets\/visualization-runtime\.json$/,
];
const RUST_PATHS = [
  CI_REUSE,
  /^scripts\/(verification\/provider-fixture\.mjs|check-browser-blocking\.swift)$/,
  VERIFY_DRIVER,
  /^src-tauri\/(?!target\/)/,
  /^assets\/browser-blocking\//,
  /^assets\/visualization-runtime\.json$/,
  /^src\/shared\/(agentCodenames|timelineSemanticFixtures)\.json$/,
  // The workspace asset protocol test reads every top-level shared .ts file.
  /^src\/shared\/[^/]+\.ts$/,
  /^\.cargo\//,
  /^rust-toolchain\.toml$/,
  /^\.github\/workflows\//,
];
const JS_PATHS = [
  VERIFY_DRIVER,
  /^src\//,
  /^src-tauri\/(?!target\/)/,
  /^ios\//,
  /^fixtures\/parity\//,
  /^assets\//,
  /^public\//,
  /^(index|mobile)\.html$/,
  /^package(-lock)?\.json$/,
  /^tsconfig\.json$/,
  /^vite(st)?(\.[\w-]+)?\.config\.ts$/,
  /^\.ox(lint|fmt)rc\.json$/,
  /^scripts\//,
  /^\.github\/workflows\//,
];
const INERT_PATHS = [
  /^docs\//,
  /^\.githooks\//,
  /^[^/]*\.md$/,
  /^LICENSE$/,
  /^\.gitignore$/,
  /^\.gitattributes$/,
];

function touches(files, patterns) {
  for (const file of files) {
    if (patterns.some((pattern) => pattern.test(file))) return true;
  }
  return false;
}

function allLanes(reason) {
  return { rust: true, js: true, bundle: true, ios: true, reason, vitestBase: null };
}

function scopeForFiles(files, reason, vitestBase, deferNative = false) {
  const hasUnclassifiedPath =
    files.size === 0 ||
    [...files].some(
      (file) => !touches([file], [...RUST_PATHS, ...JS_PATHS, ...IOS_PATHS, ...INERT_PATHS]),
    );
  if (hasUnclassifiedPath) return allLanes(`${reason}; empty diff or unclassified path`);
  const rust = touches(files, RUST_PATHS);
  const js = touches(files, JS_PATHS);
  return {
    rust,
    js,
    bundle: js,
    ios: touches(files, IOS_PATHS),
    deferNative,
    reason,
    vitestBase,
  };
}

function decideScope() {
  if (runEverything) return allLanes("--all");

  const pushEntries = parsePushStdin();
  if (pushEntries !== null) {
    if (pushEntries.length === 0) {
      console.log("precheck: no refs to push, skipping checks.");
      process.exit(0);
    }

    const isDelete = (entry) =>
      entry.localSha === ZERO_SHA || entry.localRef === "(delete)" || !entry.localRef;
    if (pushEntries.every(isDelete)) {
      console.log("precheck: deleting remote ref, skipping checks.");
      process.exit(0);
    }

    const activeEntries = pushEntries.filter((entry) => !isDelete(entry));
    const files = new Set();
    let vitestBase = null;

    for (const entry of activeEntries) {
      let baseSha = null;
      if (entry.remoteSha && entry.remoteSha !== ZERO_SHA) {
        const common = git("merge-base", entry.localSha, entry.remoteSha);
        baseSha = common?.trim();
      } else {
        const base = mergeBase(entry.localSha, targetRemote);
        baseSha = base?.sha ?? null;
      }

      if (!baseSha) return allLanes(`cannot find merge base for ${entry.localRef}`);
      if (!vitestBase) vitestBase = baseSha;
      const tracked = git("diff", "--name-only", "--no-renames", "-z", baseSha, entry.localSha);
      if (!tracked) return allLanes(`missing or empty diff for ${entry.localRef}`);
      for (const file of tracked.split("\0").filter(Boolean)) files.add(file);
    }

    // Only ordinary feature branches have a PR gate ahead of them. Preserve
    // local native checks for tags, main, mixed destinations and uncertain diffs.
    const branchPush = activeEntries.every(
      ({ remoteRef }) => remoteRef.startsWith("refs/heads/") && remoteRef !== "refs/heads/main",
    );
    return scopeForFiles(
      files,
      `${files.size} file(s) differ across ${activeEntries.length} push ref(s)`,
      vitestBase,
      branchPush,
    );
  }

  const base = mergeBase("HEAD", targetRemote);
  if (!base) return allLanes("no main to diff against");
  const files = changedFiles(base);
  return scopeForFiles(files, `${files.size} file(s) differ from ${base.ref}`, base.sha);
}

function step(label, command, commandArgs) {
  const started = Date.now();
  process.stdout.write(`\n▶ ${label}\n`);
  const run = spawnSync(command, commandArgs, {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (run.status !== 0) {
    console.error(
      `\nerror: ${label} failed after ${seconds}s (${command} ${commandArgs.join(" ")})`,
    );
    process.exit(run.status ?? 1);
  }
  process.stdout.write(`✓ ${label} (${seconds}s)\n`);
}

const scope = decideScope();
const lanes = [
  scope.js && "js",
  scope.rust && (scope.deferNative ? "rustfmt" : "rust"),
  scope.bundle && "bundle",
  scope.ios && !scope.deferNative && "ios",
].filter(Boolean);
console.log(`precheck: ${lanes.length ? lanes.join(" + ") : "docs only"} (${scope.reason})`);
if (scope.deferNative && (scope.rust || scope.ios)) {
  console.log("precheck: native tests and Clippy run in PR CI. Wait for green CI before merging.");
}
const vitestBase = scope.vitestBase;

// Sub-second to seconds, and they run on every push, docs-only included. CI
// runs the same list.
step("static checks", "node", ["scripts/static-checks.mjs"]);

// One second, and the likeliest check to fail on a push: run it before the
// minutes-long suites so a formatting slip does not cost a whole cycle.
if (scope.rust) {
  step("cargo fmt", "cargo", ["fmt", "--all", "--manifest-path", CARGO_MANIFEST, "--check"]);
}

if (scope.js) {
  // oxlint runs the TypeScript 7 type check too; see docs/testing.md.
  step("oxlint", "node", ["scripts/lint.mjs"]);
  step("oxfmt", "npx", ["oxfmt", "--check"]);
  // `--changed` runs only the test files whose import graph reaches a
  // changed file; a config or setup change widens it to the full suite.
  step(
    "vitest",
    "npx",
    vitestBase ? ["vitest", "run", "--changed", vitestBase] : ["vitest", "run"],
  );
  step("perf budgets", "npx", [
    "vitest",
    "run",
    "--config",
    "vitest.perf.config.ts",
    "--no-file-parallelism",
  ]);
}

if (scope.rust && !scope.deferNative) {
  step("cargo test", "cargo", [
    "test",
    "--manifest-path",
    CARGO_MANIFEST,
    "--workspace",
    "--no-fail-fast",
  ]);
  step("cargo clippy", "cargo", [
    "clippy",
    "--manifest-path",
    CARGO_MANIFEST,
    "--workspace",
    "--all-targets",
    "--",
    "-D",
    "warnings",
  ]);
}

if (scope.bundle) {
  step("renderer build", "npx", ["vite", "build"]);
  step("bundle budget", "node", ["scripts/check-bundle.mjs"]);
}

if (scope.ios && !scope.deferNative) {
  step("iOS tests", "node", ["scripts/ios-tests.mjs"]);
}

console.log("\nprecheck: local checks passed.");
