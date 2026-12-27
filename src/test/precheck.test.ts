import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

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
  writeFileSync(path.join(bin, "package.json"), '{"type":"module"}');
  for (const command of ["npx", "cargo"])
    writeFileSync(path.join(bin, command), stub, { mode: 0o755 });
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
    run(base = "HEAD") {
      const result = spawnSync(process.execPath, ["scripts/precheck.mjs", "--base", base], {
        cwd: repository,
        env,
        encoding: "utf8",
      });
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

describe("precheck CLI", () => {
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
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");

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
