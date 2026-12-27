import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runChecked } from "./common.mjs";
import { VERIFICATION_BARRIERS, VERIFICATION_SCENARIOS } from "./provider-fixture.mjs";

export async function verifyHost({
  bridge,
  repoPath,
  profile,
  controlDir,
  timeoutMs,
  timeline,
  restartBackend,
  waitForFile,
  collectUntilTerminal,
  verifyUi,
}) {
  // Use a new CLI process for every request, just as separate SSH calls would.
  async function call(command, input) {
    const result = await runChecked(
      process.execPath,
      ["scripts/host.mjs", command, profile, ...(command === "target" ? [repoPath] : [])],
      {
        input: input ? JSON.stringify(input) : undefined,
        timeoutMs,
      },
    );
    return JSON.parse(result.stdout);
  }
  async function head(cwd) {
    return (await runChecked("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
  }
  await bridge.call("projects:register", { repoPath });
  const target = await call("target");
  assert.ok(target.providers.some((entry) => entry.provider === "claude" && entry.installed));
  const { prompt, visibleText } = VERIFICATION_SCENARIOS.detachedHost;
  const request = { ...target, provider: "claude", prompt, commit: await head(repoPath) };
  await assert.rejects(call("start", { ...request, host: "wrong-host.invalid" }), /Wrong host/);
  await assert.rejects(call("start", { ...request, commit: "main" }), /commit SHA/);
  await assert.rejects(
    call("start", { ...request, projectFolderId: randomUUID() }),
    /primary folder changed/,
  );
  await writeFile(path.join(repoPath, "README.md"), "uncommitted host change");
  const receipt = await call("start", request);
  const { workspaceId, sessionId } = receipt;
  timeline.push({ at: new Date().toISOString(), type: "session-launched", workspaceId, sessionId });
  assert.ok(!JSON.stringify(receipt).includes(prompt));
  const { workspaces } = await bridge.call("workspace:status", { workspaceIds: [workspaceId] });
  const workspace = workspaces.find((item) => item.id === workspaceId);
  assert.equal(workspace.sharedWorkspace, false);
  assert.equal(await head(workspace.path), request.commit);
  assert.equal(
    await readFile(path.join(workspace.path, "README.md"), "utf8"),
    "# Argmax verification fixture\n",
  );

  const barrier = path.join(controlDir, VERIFICATION_BARRIERS.detachedHost);
  await waitForFile(barrier + ".ready", timeoutMs);
  assert.equal((await call("status", receipt)).state, "running");
  await writeFile(barrier + ".continue", "continue\n");
  const result = await collectUntilTerminal(bridge, sessionId, timeoutMs);
  assert.equal(result.session.state, "complete");
  assert.equal(await readFile(path.join(workspace.path, "host-result.txt"), "utf8"), visibleText);
  await assert.rejects(readFile(path.join(repoPath, "host-result.txt")), { code: "ENOENT" });
  assert.equal(result.session.permissionMode, "ask-each-time");
  const resumed = await restartBackend();
  assert.deepEqual(await call("start", request), receipt);
  await assert.rejects(
    call("start", { ...request, prompt: "Different task" }),
    /REMOTE_OPERATION_MISMATCH/,
  );
  await assert.rejects(
    call("status", { ...receipt, sessionId: randomUUID() }),
    /no longer matches/,
  );
  const status = await call("status", receipt);
  assert.equal(status.state, "complete");
  assert.ok(status.messages.some((event) => event.message.includes(visibleText)));
  assert.ok(!JSON.stringify(status).includes(prompt));
  const review = await call("review", receipt);
  assert.equal(review.checkout.headSha, request.commit);
  assert.equal(review.commitsExcluded, false);
  assert.match(review.workingTreeDiff, /host-result\.txt/);
  assert.ok(review.workingTreeDiff.includes(visibleText));
  await writeFile(path.join(workspace.path, "host-result.txt"), "later edit");
  const changed = await call("review", receipt);
  assert.notEqual(changed.checkout.worktreeTree, review.checkout.worktreeTree);
  assert.ok(changed.workingTreeDiff.includes("later edit"));
  const dashboard = await resumed.call("dashboard:list");
  assert.deepEqual(
    dashboard.sessions.map((session) => session.id),
    [sessionId],
  );
  assert.deepEqual(
    dashboard.workspaces.map((item) => item.id),
    [workspaceId],
  );
  if (verifyUi)
    await verifyUi({
      name: "detached-host",
      titleIncludes: workspace.taskLabel,
      expectedTexts: [visibleText],
      expectIdle: true,
    });

  const failure = await call("start", {
    ...request,
    requestId: randomUUID(),
    prompt: VERIFICATION_SCENARIOS.providerError.prompt,
  });
  await collectUntilTerminal(resumed, failure.sessionId, timeoutMs);
  const failed = await call("status", failure);
  assert.equal(failed.state, "failed");
  assert.ok(failed.messages.some((event) => event.type === "error"));
  return {
    bridge: resumed,
    workspace,
    session: result.session,
    records: result.records,
    assertions: [
      { name: "host-isolated-revision", ok: true, value: request.commit },
      { name: "host-file-written-after-disconnect", ok: true, value: "host-result.txt" },
      { name: "host-replay-after-restart", ok: true, value: sessionId },
      { name: "host-review-detects-edit", ok: true, value: review.checkout.headSha },
      { name: "host-provider-failure", ok: true, value: failure.sessionId },
    ],
  };
}
