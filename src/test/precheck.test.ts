import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "argmax-precheck # "));
  temporaryDirectories.push(directory);
  const repository = path.join(directory, "repo");
  const bin = path.join(directory, "bin");
  const log = path.join(directory, "checks.log");
  for (const name of ["scripts", "src", ".github/workflows"])
    mkdirSync(path.join(repository, name), { recursive: true });
  mkdirSync(bin);
  writeFileSync(log, "");
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    PRECHECK_TEST_LOG: log,
  };
  const stub = `#!/usr/bin/env node\nimport { appendFileSync } from "node:fs";\nappendFileSync(process.env.PRECHECK_TEST_LOG, process.argv.slice(1).join(" ") + "\\n");\n`;
  // Recording each CLI invocation needs no extra Node startup per command.
  const record = `#!/bin/sh\nprintf '%s %s\\n' "$0" "$*" >> "$PRECHECK_TEST_LOG"\n`;
  for (const command of ["npx", "cargo"])
    writeFileSync(path.join(bin, command), record, { mode: 0o755 });
  const files = ["src/café.ts", "vite.config.ts", ".github/workflows/ci.yml"];
  for (const name of files) writeFileSync(path.join(repository, name), "initial\n");
  for (const name of ["static-checks.mjs", "lint.mjs", "check-bundle.mjs", "ios-tests.mjs"]) {
    writeFileSync(path.join(repository, "scripts", name), stub);
  }
  writeFileSync(path.join(repository, ".gitignore"), "node_modules/\n");
  writeFileSync(
    path.join(repository, "scripts/precheck.mjs"),
    readFileSync(new URL("../../scripts/precheck.mjs", import.meta.url)),
  );
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", ".gitignore", "scripts", ...files],
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "fixture",
    ],
  ]) {
    const result = spawnSync("git", args, { cwd: repository, env, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  }
  return {
    git(...args: string[]) {
      const result = spawnSync("git", args, { cwd: repository, env, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
    },
    shallow(...tips: string[]) {
      writeFileSync(path.join(repository, ".git/shallow"), tips.join("\n") + "\n");
    },
    classify(base: string, head: string, event = "pull_request", forceFull = false) {
      // Exercise the checked-in shell step, including its failure handling.
      const script = workflow.match(/- id: filter[\s\S]*?run: \|\n((?: {10}.*\n|\n)+)/)?.[1];
      expect(script).toBeTruthy();
      const output = path.join(directory, "outputs");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", script!], {
        cwd: repository,
        env: {
          ...env,
          TMPDIR: directory,
          GITHUB_OUTPUT: output,
          GITHUB_EVENT_NAME: event,
          FORCE_FULL: String(forceFull),
          PR_BASE: base,
          PR_HEAD: head,
        },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return Object.fromEntries(
        readFileSync(output, "utf8")
          .trim()
          .split("\n")
          .map((line) => {
            const [key, value] = line.split("=");
            return [key, value] as const;
          }),
      );
    },
    change(name: string) {
      const target = path.join(repository, name);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "changed\n");
    },
    commit(message: string) {
      const result = spawnSync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-am",
          message,
          "--no-gpg-sign",
          "-q",
        ],
        { cwd: repository, env, encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      return spawnSync("git", ["rev-parse", "HEAD"], {
        cwd: repository,
        env,
        encoding: "utf8",
      }).stdout.trim();
    },
    head() {
      return spawnSync("git", ["rev-parse", "HEAD"], {
        cwd: repository,
        env,
        encoding: "utf8",
      }).stdout.trim();
    },
    run(base = "HEAD", ...flags: string[]) {
      writeFileSync(log, "");
      const result = spawnSync(
        process.execPath,
        ["scripts/precheck.mjs", "--base", base, ...flags],
        {
          cwd: repository,
          env,
          encoding: "utf8",
        },
      );
      return { ...result, checks: readFileSync(log, "utf8") };
    },
    runWithPush(input: string, remote = "origin") {
      const result = spawnSync(
        process.execPath,
        ["scripts/precheck.mjs", remote, "git@example.invalid:test/repo.git"],
        {
          cwd: repository,
          env,
          input,
          encoding: "utf8",
        },
      );
      return { ...result, checks: readFileSync(log, "utf8") };
    },
  };
}

describe("CI changed paths", () => {
  const all = { rust: "true", js: "true", ios: "true", docs: "true" };

  it.each([
    ["scripts/ci-reuse.mjs", true],
    ["scripts/verification/provider-fixture.mjs", false],
    ["scripts/check-browser-blocking.swift", false],
    ["src/shared/agentCodenames.json", false],
    ["src/shared/timelineSemanticFixtures.json", true],
    ["src/shared/bindings.d.ts", false],
    ["src/shared/ipcSchemas.ts", false],
    ["src/shared/assetProtocol.ts", false],
    ["assets/visualization-runtime.json", true],
  ] as const)("checks Rust consumers of %s locally and on PRs", (name, ios) => {
    const repo = fixture();
    const base = repo.head();
    repo.change(name);
    repo.git("add", name);
    const head = repo.commit("shared input");
    const result = repo.run(base);
    expect(result.status, result.stderr).toBe(0);
    expect(result.checks).toContain("cargo test");
    expect(result.checks).toContain("cargo clippy");
    expect(result.checks.includes("ios-tests.mjs")).toBe(ios);
    expect(repo.classify(base, head)).toEqual({
      rust: "true",
      js: "true",
      ios: String(ios),
      docs: "false",
    });
  });

  it("runs every lane for unknown paths even alongside a recognized change", () => {
    const repo = fixture();
    const base = repo.head();
    repo.change("src/café.ts");
    repo.change(".agents/skills/verify-argmax/verify.mjs");
    repo.git("add", ".agents/skills/verify-argmax/verify.mjs");
    repo.change("unknown\ninput");
    repo.git("add", "unknown\ninput");
    const head = repo.commit("mixed inputs");
    expect(repo.classify(base, head)).toEqual(all);
    for (const result of [
      repo.run(base),
      repo.runWithPush(`refs/heads/work ${head} refs/heads/work ${base}\n`),
    ]) {
      expect(result.status, result.stderr).toBe(0);
      expect(result.checks).toContain("cargo test");
      expect(result.checks).toContain("ios-tests.mjs");
      expect(result.checks).not.toContain("--changed");
    }
  });

  it("forces all lanes on a renderer change and falls back on an empty diff", () => {
    const repo = fixture();
    const base = repo.head();
    repo.change("src/café.ts");
    const head = repo.commit("renderer");
    expect(repo.classify(base, head, "pull_request", true)).toEqual(all);
    expect(repo.classify(head, head)).toEqual(all);
    for (const result of [repo.run(base, "--all"), repo.run(head)]) {
      expect(result.status, result.stderr).toBe(0);
      expect(result.checks).toContain("cargo test");
      expect(result.checks).toContain("ios-tests.mjs");
      expect(result.checks).not.toContain("--changed");
    }
  });

  it("does not let a valid ref mask a missing push diff", () => {
    const repo = fixture();
    const base = repo.head();
    repo.change("src/café.ts");
    const head = repo.commit("renderer");
    const result = repo.runWithPush(
      `refs/heads/a ${head} refs/heads/a ${base}\n` +
        `refs/heads/b ${head} refs/heads/b ${"1".repeat(40)}\n`,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.checks).toContain("cargo test");
    expect(result.checks).toContain("ios-tests.mjs");
    expect(result.checks).not.toContain("--changed");
  });

  it("retains both native consumers when a shared input moves into docs", () => {
    const repo = fixture();
    repo.change("src/shared/timelineSemanticFixtures.json");
    repo.git("add", "src/shared/timelineSemanticFixtures.json");
    const base = repo.commit("shared fixture");
    repo.git("mv", "src/shared/timelineSemanticFixtures.json", "old.md");
    const head = repo.commit("move");
    expect(repo.classify(base, head)).toEqual(all);
    const result = repo.run(base);
    expect(result.status, result.stderr).toBe(0);
    expect(result.checks).toContain("cargo test");
    expect(result.checks).toContain("ios-tests.mjs");
  });

  it("keeps a renderer PR scoped when a shallow origin/main advances after the event", () => {
    const repo = fixture();
    const base = repo.head();
    repo.change("src/café.ts");
    const head = repo.commit("renderer");
    repo.git("checkout", "--detach", base);
    repo.change(".github/workflows/ci.yml");
    const moved = repo.commit("concurrent workflow change");
    repo.git("update-ref", "refs/remotes/origin/main", moved);
    repo.git("checkout", "--detach", head);
    repo.shallow(moved);
    expect(repo.classify(base, head)).toEqual({
      rust: "false",
      js: "true",
      ios: "false",
      docs: "false",
    });
    expect(repo.classify(moved, head)).toEqual(all);
    expect(repo.classify(base, "0".repeat(40))).toEqual(all);
    expect(repo.classify(base, head, "push")).toEqual(all);
  });

  it("keeps docs scoped and counts both sides of a move out of the workflow directory", () => {
    const repo = fixture();
    repo.change("docs/note.md");
    repo.git("add", "docs/note.md");
    const base = repo.head();
    const docs = repo.commit("docs");
    expect(repo.classify(base, docs)).toEqual({
      rust: "false",
      js: "false",
      ios: "false",
      docs: "true",
    });
    repo.git("mv", ".github/workflows/ci.yml", "docs/old.yml");
    expect(repo.classify(docs, repo.commit("move"))).toEqual(all);
  });
});

it("requires the selected native jobs and the dependency audit before a green verdict", () => {
  const script = workflow.match(
    /- name: Verify required jobs passed[\s\S]*?run: \|\n((?: {10}.*\n|\n)+)/,
  )?.[1];
  expect(script).toBeTruthy();
  const verdict = (overrides: Record<string, string>) =>
    spawnSync("bash", ["-eo", "pipefail", "-c", script!], {
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: "pull_request",
        VERIFIED_RUN: "",
        CHANGES_RESULT: "success",
        STATIC_RESULT: "success",
        JS_SELECTED: "true",
        JS_RESULT: "success",
        VERIFY_RESULT: "success",
        RESULTS: "success skipped",
        RUST_SELECTED: "true",
        RUST_RESULT: "success",
        IOS_SELECTED: "false",
        IOS_RESULT: "skipped",
        AUDIT_RESULT: "success",
        ...overrides,
      },
    }).status;
  expect(verdict({})).toBe(0);
  const reused = {
    GITHUB_EVENT_NAME: "push",
    VERIFIED_RUN: "123",
    STATIC_RESULT: "skipped",
    RUST_SELECTED: "",
    JS_SELECTED: "",
  };
  expect(verdict(reused)).toBe(0);
  expect(verdict({ ...reused, VERIFIED_RUN: "" })).toBe(1);
  expect(verdict({ ...reused, VERIFIED_RUN: "invalid" })).toBe(1);
  expect(verdict({ ...reused, GITHUB_EVENT_NAME: "pull_request" })).toBe(1);
  expect(verdict({ ...reused, AUDIT_RESULT: "skipped" })).toBe(1);
  expect(verdict({ ...reused, CHANGES_RESULT: "failure" })).toBe(1);
  expect(verdict({ STATIC_RESULT: "skipped" })).toBe(1);
  expect(verdict({ JS_RESULT: "skipped" })).toBe(1);
  expect(verdict({ VERIFY_RESULT: "skipped" })).toBe(1);
  expect(verdict({ IOS_SELECTED: "true", IOS_RESULT: "success" })).toBe(0);
  expect(verdict({ RUST_RESULT: "skipped" })).toBe(1);
  expect(verdict({ IOS_SELECTED: "true" })).toBe(1);
  expect(verdict({ RUST_SELECTED: "" })).toBe(1);
  expect(verdict({ AUDIT_RESULT: "skipped" })).toBe(1);
  expect(verdict({ RESULTS: "failure success" })).toBe(1);
});

describe("precheck CLI", () => {
  it.each([
    ".github/workflows/ci.yml",
    ".agents/skills/verify-argmax/verify",
    ".agents/skills/verify-argmax/verify.mjs",
    ".agents/skills/verify-argmax/SKILL.md",
  ])("keeps fast branch checks and runs both native suites in PR CI for %s", (path) => {
    const repo = fixture();
    const base = repo.head();
    repo.change(path);
    repo.git("add", path);
    const head = repo.commit("workflow");
    const result = repo.runWithPush(`refs/heads/work ${head} refs/heads/work ${base}\n`);
    expect(result.status, result.stderr).toBe(0);
    for (const command of [
      "static-checks.mjs",
      "cargo fmt",
      "lint.mjs",
      "vitest run --changed",
      "check-bundle.mjs",
    ])
      expect(result.checks).toContain(command);
    expect(result.checks).not.toMatch(/cargo test|cargo clippy|ios-tests\.mjs/);
    expect(result.stdout).toContain("PR CI");
    expect(repo.classify(base, head)).toMatchObject({ rust: "true", ios: "true" });
  });

  it.each(["refs/heads/main", "refs/tags/v1"])("keeps native verification for %s", (ref) => {
    const repo = fixture();
    const base = repo.head();
    repo.change(".github/workflows/ci.yml");
    const head = repo.commit("workflow");
    const result = repo.runWithPush(`${ref} ${head} ${ref} ${base}\n`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.checks).toContain("cargo test");
    expect(result.checks).toContain("cargo clippy");
    expect(result.checks).toContain("ios-tests.mjs");
  });

  it.each([
    ["src/café.ts", ["lint.mjs", "oxfmt --check", "vite build", "check-bundle.mjs"]],
    [".github/workflows/ci.yml", ["lint.mjs", "cargo test", "check-bundle.mjs", "ios-tests.mjs"]],
    ["vite.config.ts", ["vite build", "check-bundle.mjs"]],
    ["src-tauri/src/lib.rs", ["lint.mjs", "cargo test", "check-bundle.mjs"]],
    [
      "ios/Argmax/Sources/App.swift",
      ["lint.mjs", "static-checks.mjs", "check-bundle.mjs", "ios-tests.mjs"],
    ],
    ["fixtures/parity/inline-math.json", ["lint.mjs", "vitest run --changed", "ios-tests.mjs"]],
    ["assets/browser-blocking/light.txt", ["lint.mjs", "cargo test", "check-bundle.mjs"]],
    ["index.html", ["lint.mjs", "vite build", "check-bundle.mjs"]],
    ["Dockerfile", ["lint.mjs", "cargo test", "check-bundle.mjs"]],
  ])("selects checks for %s in a checkout with spaces and #", (name, checks) => {
    const repo = fixture();
    repo.change(name);
    const result = repo.run();
    expect(result.status, result.stderr).toBe(0);
    for (const check of checks) expect(result.checks).toContain(check);
  });

  // Xcode bundles resources from outside ios/. Each input alone must select
  // XCTest both before a push and when GitHub evaluates a pull request.
  const project = readFileSync(new URL("../../ios/Argmax/project.yml", import.meta.url), "utf8");
  const resources = Array.from(project.matchAll(/- path: \.\.\/\.\.\/(\S+)/g), (match) => match[1]);

  it("finds the Xcode resources shared with the desktop", () => {
    expect(resources).toContain("assets/visualization-runtime.json");
  });

  it.each(resources)("runs XCTest for the bundled resource %s", (name) => {
    const repo = fixture();
    repo.change(name);
    const result = repo.run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.checks).toContain("ios-tests.mjs");
    const pattern = workflow.match(/ios_pattern='([^']+)'/)?.[1];
    expect(pattern).toBeTruthy();
    expect(name).toMatch(new RegExp(pattern!));
  });

  it("runs only the static checks for documentation-only changes", () => {
    const repo = fixture();
    repo.change("docs/testing.md");
    const result = repo.run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("docs only");
    expect(
      result.checks
        .trim()
        .split("\n")
        .map((line) => line.split("/").pop()),
    ).toEqual(["static-checks.mjs"]);
  });

  it("rejects an invalid explicit base before running checks", () => {
    const repo = fixture();
    const result = repo.run("does-not-exist");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("cannot find a merge base");
    expect(result.checks).toBe("");
  });

  it("skips checks when deleting a remote branch via git push stdin", () => {
    const repo = fixture();
    repo.change(".github/workflows/ci.yml");
    const result = repo.runWithPush(
      "(delete) 0000000000000000000000000000000000000000 refs/heads/feature-old 1111111111111111111111111111111111111111\n",
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("deleting remote ref, skipping checks");
    expect(result.checks).toBe("");
  });

  it("scopes checks to the pushed commits when git push stdin is provided, ignoring unrelated working-tree edits", () => {
    const repo = fixture();
    const initialSha = repo.head();

    // Commit only a JS change
    repo.change("src/café.ts");
    const commitSha = repo.commit("update café");

    // Dirty an unrelated workflow file in the working tree without committing
    repo.change(".github/workflows/ci.yml");

    // Push stdin indicates pushing only initialSha..commitSha
    const result = repo.runWithPush(`refs/heads/main ${commitSha} refs/heads/main ${initialSha}\n`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.checks).toContain("lint.mjs");
    expect(result.checks).toContain("vite build");
    // cargo test must NOT be triggered because the pushed commit only changed JS,
    // even though .github/workflows/ci.yml is dirty in the working tree.
    expect(result.checks).not.toContain("cargo test");
  });

  it("skips checks when git push hook receives no refs to push (e.g. non-fast-forward rejection)", () => {
    const repo = fixture();
    repo.change(".github/workflows/ci.yml");
    const result = repo.runWithPush("");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("no refs to push, skipping checks");
    expect(result.checks).toBe("");
  });
});
