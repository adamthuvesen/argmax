import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const sessionId = `agent-hooks-test-${process.pid}`;
const tempRoot = mkdtempSync(path.join(tmpdir(), "argmax-hook-test-"));

// Exercise the real tools and project rules without type-checking the whole
// app twice or exposing deliberately broken files to concurrent checks.
const fixture = path.join(tempRoot, "project");
mkdirSync(path.join(fixture, "src/renderer/lib"), { recursive: true });
symlinkSync(path.join(ROOT, "node_modules"), path.join(fixture, "node_modules"), "dir");
for (const file of [
  "scripts",
  "package.json",
  "tsconfig.json",
  ".oxlintrc.json",
  ".dependency-cruiser.cjs",
  ".dependency-cruiser-known-violations.json",
  "vitest.config.ts",
]) {
  cpSync(path.join(ROOT, file), path.join(fixture, file), { recursive: true });
}

function runHook(name: string, input: unknown, cwd = ROOT) {
  return spawnSync("node", [`scripts/agent-hooks/${name}.mjs`], {
    cwd,
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, TMPDIR: tempRoot },
  });
}

function runFixtureHook(name: string, input: unknown) {
  return runHook(name, input, fixture);
}

afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));

// Each case spawns the real hook scripts, which run related checks; a cold CI runner
// needs more than the 5 s default.
describe("agent hooks", { timeout: 30_000 }, () => {
  it.each([
    [
      "Claude Code",
      { tool_name: "Edit", tool_input: { file_path: path.join(ROOT, "src/shared/ipcSchemas.ts") } },
    ],
    [
      "Codex",
      {
        tool_name: "apply_patch",
        cwd: ROOT,
        tool_input: { command: "*** Begin Patch\n*** Update File: src/shared/ipcSchemas.ts\n" },
      },
    ],
  ])("refuses a generated file from %s and names the generator", (_client, input) => {
    const result = runHook("pre-tool-use", input);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("npm run generate:bindings");
  });

  it.each([
    "git add -A",
    "git add .",
    "git add -- .",
    "git add -u",
    "git commit -am wip",
    "git commit --all -m wip",
    "git stash",
    "git stash pop",
    "git checkout .",
    "git checkout -- src/a.ts",
    "git checkout HEAD -- src/a.ts",
    "git restore src/a.ts",
    "git -C . restore .",
    "git restore --staged --worktree .",
    "cd src && git add -A",
  ])("refuses %s", (command) => {
    expect(runHook("pre-tool-use", { tool_name: "Bash", tool_input: { command } }).status).toBe(2);
  });

  it.each([
    "git add src/a.ts",
    "git restore --staged src/a.ts",
    "git restore -S src/a.ts",
    "git status",
    "git stash list",
    "git checkout main",
    "git checkout -b feature",
    'git commit -m "docs: never run git add -A"',
  ])("allows %s", (command) => {
    expect(runHook("pre-tool-use", { tool_name: "Bash", tool_input: { command } }).status).toBe(0);
  });

  it("does not read a patch's text as a command", () => {
    const command = "*** Begin Patch\n*** Update File: docs/testing.md\n+Do not run git stash.\n";
    expect(
      runHook("pre-tool-use", { tool_name: "apply_patch", cwd: ROOT, tool_input: { command } })
        .status,
    ).toBe(0);
  });

  it("gives the subsystem rule once per session after an edit", () => {
    // Guidance matches the directory. A Rust source would also bootstrap
    // rustfmt and scan the real crate twice on this JS runner.
    const routing = path.join(fixture, "src-tauri/src/routing");
    mkdirSync(routing, { recursive: true });
    const file = path.join(routing, "README.md");
    writeFileSync(file, "# Routing\n");
    function edit(session: string) {
      const result = runFixtureHook("post-tool-use", {
        session_id: session,
        tool_name: "Edit",
        tool_input: { file_path: file },
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    }
    const first = edit(sessionId);
    expect(JSON.parse(first)).toHaveProperty(
      "hookSpecificOutput.additionalContext",
      expect.stringContaining("docs/routing.md"),
    );
    expect(edit(sessionId)).toBe("");
    expect(edit(`${sessionId}-other`)).toBe(first);
  });

  it("reports a lint failure at turn end", () => {
    const sourceName = `zzAgentHookLint${process.pid}.ts`;
    const source = path.join(fixture, "src/renderer/lib", sourceName);
    const stopSession = `${sessionId}-lint`;
    writeFileSync(source, "export const id = crypto.randomUUID();\n");
    try {
      runFixtureHook("post-tool-use", {
        session_id: stopSession,
        tool_name: "Write",
        tool_input: { file_path: source },
      });
      const blocked = JSON.parse(runFixtureHook("stop", { session_id: stopSession }).stdout) as {
        reason: string;
      };
      expect(blocked.reason).toContain("no-restricted-properties");
    } finally {
      if (existsSync(source)) rmSync(source);
    }
  }, 120_000);

  it("sends the agent back when a file it edited fails, and lets a second stop pass", () => {
    const sourceName = `zzAgentHookFixture${process.pid}.ts`;
    const source = path.join(fixture, "src/renderer/lib", sourceName);
    const stopSession = `${sessionId}-stop`;
    writeFileSync(source, "export const broken: number = 'text';\n");
    try {
      runFixtureHook("post-tool-use", {
        session_id: stopSession,
        tool_name: "Write",
        tool_input: { file_path: source },
      });
      const blocked = JSON.parse(runFixtureHook("stop", { session_id: stopSession }).stdout) as {
        decision: string;
        reason: string;
      };
      expect(blocked.decision).toBe("block");
      expect(blocked.reason).toContain(sourceName);
      expect(blocked.reason).toContain("TS2322");
      expect(
        runFixtureHook("stop", { session_id: stopSession, stop_hook_active: true }).stdout,
      ).toBe("");
      expect(runFixtureHook("stop", { session_id: stopSession }).stdout).toBe("");
    } finally {
      if (existsSync(source)) rmSync(source);
    }
  }, 120_000);
});
