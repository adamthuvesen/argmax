// Run from the repo root after building the Argmax binary with verification.
// Every invocation is a fresh process. Only the receipt and provider survive.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runChecked, writeTripwires } from "./common.mjs";
import { startCloudFixture } from "./provider-fixture.mjs";

async function desktopBinary() {
  const { stdout } = await runChecked(
    "cargo",
    [
      "test",
      "--no-run",
      "--locked",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--features",
      "verification",
      "--test",
      "integration",
      "--message-format=json-render-diagnostics",
    ],
    { timeoutMs: 900000 },
  );
  const target = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((item) => item.target?.name === "integration" && item.executable);
  assert.ok(target);
  return target.executable;
}
const ui = process.argv.includes("--ui");
const brief = ui ? "Update the setup instructions in the README." : "brief-private";
const desktop = ui || process.argv.includes("--desktop") ? await desktopBinary() : null;
const operationId = "3136ec63-95da-4930-8e57-99f17dd6ae42";
const root = await mkdtemp(join(tmpdir(), "argmax-hosted-"));
const checkout = join(root, "checkout");
const source = join(root, "source");
const tools = join(root, "bin");
const binary = resolve("src-tauri/target/debug/argmax");
const repository = "fixture/hosted";
const url = "https://github.com/" + repository;
const branch = "cursor/result";
const env = {
  HOME: root,
  PATH: "/usr/bin:/bin",
  SHELL: "/usr/bin/false",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  GIT_TERMINAL_PROMPT: "0",
};
const git = async (cwd, ...args) =>
  (
    await runChecked(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
      { cwd, env },
    )
  ).stdout.trim();

let agent, run, base;
let creates = 0,
  cancels = 0,
  streams = 0,
  userId = 42,
  multiple = false;
const server = await startCloudFixture(async (req, res) => {
  const reply = (value, code = 200) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  assert.equal(req.headers.authorization, "Basic " + Buffer.from("fixture:").toString("base64"));
  const route = req.method + " " + req.url;
  if (route === "GET /v1/repositories") return reply({ items: [{ url }] });
  if (route === "GET /v1/me") return reply({ userId });
  if (route === "POST /v1/agents") {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    assert.match(body.agentId, /^bc-[0-9a-f-]{36}$/);
    assert.deepEqual(body, {
      agentId: body.agentId,
      prompt: { text: brief },
      repos: [{ url, startingRef: base }],
      workOnCurrentBranch: false,
      autoCreatePR: false,
    });
    creates++;
    agent = {
      id: body.agentId,
      env: { type: "cloud" },
      repos: body.repos,
      workOnCurrentBranch: false,
      autoCreatePR: false,
      latestRunId: "run-" + creates,
    };
    run = { id: agent.latestRunId, agentId: agent.id, status: "RUNNING" };
    if (creates === 1) return res.destroy(); // delivered, no response
    return reply({ agent, run });
  }
  const path = "/v1/agents/" + agent.id;
  const target = path + "/runs/" + run.id;
  if (route === "GET " + path) return reply(agent);
  if (route === "GET " + path + "/runs?limit=2")
    return reply({ items: multiple ? [run, { ...run, id: "run-other" }] : [run] });
  if (route === "GET " + target) return reply(run);
  if (route === "POST " + target + "/cancel") {
    cancels++;
    if (cancels === 1) return reply({ id: run.id }); // an acknowledgement alone is inconclusive
    run.status = "CANCELLED";
    return reply({ code: "run_not_cancellable" }, 409);
  }
  if (route === "GET " + target + "/stream") {
    streams++;
    const cursor = req.headers["last-event-id"];
    if (streams === 3) {
      assert.equal(cursor, "opaque:b");
      run.status = "FINISHED";
      run.result = "fixture complete";
      run.git = { branches: [{ repoUrl: "github.com/" + repository, branch }] };
      return reply({ code: "stream_expired" }, 410);
    }
    assert.equal(cursor, streams === 1 ? undefined : "opaque:a");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('event: status\r\ndata: {"runId":"run-1","status":"RUNNING"}\r\n\r\n');
    if (streams === 1)
      res.write('id: tool\nevent: tool_call\ndata: {"args":"secret-tool-data"}\n\n');
    res.write('id: opaque:a\nevent: assistant\ndata: {"text":"one"}\n\n');
    if (streams === 2) res.write('id: opaque:b\nevent: assistant\ndata: {"text":"two"}\n\n');
    return res.end('id: partial\nevent: assistant\ndata: {"te');
  }
  throw new Error("Unexpected cloud call " + route);
});
async function verify() {
  await git(root, "init", "-q", "-b", "main", source);
  await writeFile(join(source, "file.txt"), "base\n");
  await git(source, "add", "file.txt");
  await git(source, "commit", "-qm", "initial");
  base = await git(source, "rev-parse", "HEAD");
  await git(root, "clone", "-q", "--no-local", source, checkout);
  await git(checkout, "remote", "set-url", "origin", url);
  await writeFile(join(checkout, "file.txt"), "dirty local file\n");
  await git(source, "switch", "-qc", branch);
  await writeFile(join(source, "file.txt"), "returned change\n");
  await git(source, "commit", "-qam", "agent result");
  const head = await git(source, "rev-parse", "HEAD");
  const pruneReview = async () => {
    // Only this disposable clone. The reviewed tip has no ref or reflog.
    await git(checkout, "cat-file", "-e", head);
    await git(checkout, "-c", "gc.cruftPacks=false", "gc", "--prune=now");
    await assert.rejects(git(checkout, "cat-file", "-e", head));
  };
  const tripwire = join(root, "tripwire");
  await writeFile(tripwire, "");
  await writeTripwires(tools, tripwire, [
    "security",
    "op",
    "launchctl",
    "crontab",
    "defaults",
    "brew",
    "systemctl",
  ]);
  // Remote reads and lazy blob fetches can only reach the disposable source.
  // Keep the URL intact for origin identity checks.
  await writeFile(
    join(tools, "git"),
    `#!/bin/sh
case " $* " in
*" diff "*)
  exec /usr/bin/git -c protocol.allow=never -c protocol.file.allow=always -c "url.$HOME/source.insteadOf=${url}" "$@" ;;
*" ls-remote "*|*" fetch "*)
  if test -f "$HOME/offline"; then echo remote >> "$HOME/tripwire"; exit 1; fi
  exec /usr/bin/git -c protocol.allow=never -c protocol.file.allow=always -c "url.$HOME/source.insteadOf=${url}" "$@" ;;
*) exec /usr/bin/git -c protocol.allow=never "$@" ;;
esac
`,
    { mode: 0o700 },
  );
  const profile = desktop
    ? join(root, "cursor-runs", operationId)
    : await mkdtemp(join(root, "run-"));
  const receipt = join(profile, "cursor-run.json");
  const clientEnv = (offline) => ({
    ...env,
    PATH: tools + ":" + env.PATH,
    ARGMAX_VERIFICATION: "1",
    ARGMAX_VERIFICATION_HOME: root,
    ARGMAX_VERIFICATION_CURSOR_BINARY: resolve("scripts/verification/provider-fixture.mjs"),
    ...(offline ? {} : { ARGMAX_VERIFICATION_CURSOR_PORT: String(server.address().port) }),
  });
  const call = async (command, args = [], input, dir = profile) => {
    const { stdout } = await runChecked(binary, ["cursor-cloud", command, dir, ...args], {
      env: clientEnv(command === "return" || command === "lookup"),
      input,
    });
    assert.doesNotMatch(stdout, /brief-private|secret-tool-data/);
    return stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  };
  const invoke = async (input) => {
    const { stdout } = await runChecked(
      desktop,
      ["--ignored", "--exact", "hosted::desktop_receipt", "--nocapture"],
      {
        env: clientEnv(input.kind === "lookup" || input.kind === "return"),
        input: JSON.stringify(input),
      },
    );
    assert.doesNotMatch(stdout, /brief-private|briefDigest|desktopRequest|secret-tool-data/);
    const match = /^hosted=(.*)$/m.exec(stdout);
    assert.ok(match, stdout);
    return JSON.parse(match[1]);
  };
  if (ui) {
    const path = "/" + crypto.randomUUID();
    let refreshes = 0;
    const stage = process.argv.find((arg) => arg.startsWith("--stage="))?.slice(8) ?? "returned";
    const follow = stage === "following" || process.argv.includes("--follow");
    const prune = ["missing", "restored"].includes(stage) || process.argv.includes("--prune");
    let pruned = false;
    let restores = 0;
    assert.ok(
      [
        "preview",
        "recovery",
        "saved",
        "following",
        "review",
        "missing",
        "restored",
        "returned",
      ].includes(stage),
    );
    const bridge = await startCloudFixture(async (req, res) => {
      if (
        req.url !== path ||
        req.method !== "POST" ||
        req.headers.origin !== "http://localhost:5187"
      ) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", "http://localhost:5187");
      try {
        let body = "";
        for await (const chunk of req) body += chunk;
        const input = JSON.parse(body);
        if (input.kind === "refresh") {
          userId = ++refreshes === 1 ? 43 : 42;
          if (!follow || refreshes > 2) {
            run.status = "FINISHED";
            run.git = { branches: [{ repoUrl: "github.com/" + repository, branch }] };
          }
        }
        if (input.kind === "return") {
          if (prune && !pruned) {
            assert.equal(input.createBranchAt, undefined);
            await pruneReview();
            pruned = true;
          }
          await writeFile(join(root, "offline"), "");
        }
        if (input.kind === "review" && pruned) {
          assert.equal(input.restoreAt, head);
          assert.equal(input.branch, branch);
          await rm(join(root, "offline"));
          restores++;
        }
        res.end(JSON.stringify(await invoke(input)));
      } catch (error) {
        res.writeHead(500).end(JSON.stringify({ error: String(error) }));
      }
    });
    try {
      const endpoint = "http://127.0.0.1:" + bridge.address().port + path;
      const theme = process.argv.includes("--light") ? "light" : "dark";
      const narrow = process.argv.includes("--narrow");
      const name = ["hosted", theme, narrow ? "narrow" : "wide", stage].join("-");
      const { stdout } = await runChecked(
        process.execPath,
        [
          "scripts/ui-screenshot.mjs",
          "--theme",
          theme,
          ...(narrow ? ["--touch", "--width", "390", "--height", "844"] : []),
          "--out",
          "scratch/" + name + ".png",
          "--eval",
          'import("/scripts/verification/hosted-ui.jsx").then(m=>m.drive(...' +
            JSON.stringify([endpoint, head, stage, brief, follow, prune]) +
            "))",
        ],
        { timeoutMs: 120000 },
      );
      const captured = JSON.parse(stdout).eval;
      assert.equal(captured.stage, stage);
      if (narrow) assert.equal(captured.width, 390);
      assert.equal(creates, stage === "preview" ? 0 : 1);
      assert.equal(
        refreshes,
        ["preview", "recovery", "saved"].includes(stage)
          ? 0
          : follow && stage !== "following"
            ? 3
            : 2,
      );
      assert.equal(restores, prune && ["restored", "returned"].includes(stage) ? 1 : 0);
      if (stage === "returned")
        assert.equal(await git(checkout, "rev-parse", "refs/heads/argmax/hosted/" + head), head);
      else assert.equal(await git(checkout, "branch", "--list", "argmax/hosted/*"), "");
      assert.equal(await git(checkout, "rev-parse", "HEAD"), base);
      assert.equal(await readFile(join(checkout, "file.txt"), "utf8"), "dirty local file\n");
      assert.equal(await readFile(tripwire, "utf8"), "");
      console.log(
        JSON.stringify({ ok: true, theme, ...captured, creates, refreshes, restores, base, head }),
      );
    } finally {
      bridge.close();
    }
    return;
  }
  const start = {
    kind: "start",
    operationId,
    userId: "42",
    launch: {
      provider: "cursor",
      projectId: "project-1",
      repository,
      branch: "main",
      commit: base,
      environmentId: "cursor-cloud",
      brief: "brief-private",
    },
  };
  const local = { kind: "return", operationId, checkout: { projectId: "project-1" } };
  const inspect = { ...local, kind: "review", branch };
  const refresh = { kind: "refresh", operationId };
  const lookup = { kind: "lookup", operationId };
  const args = [checkout, repository, base];
  const checkLookup = async (reviewed) => {
    const saved = await readFile(receipt, "utf8");
    const [state] = await call("lookup");
    assert.deepEqual(state, {
      source: "localReceipt",
      provider: "cursor-cloud",
      userId: 42,
      agentId: agent.id,
      repository,
      commit: base,
      runId: reviewed ? run.id : null,
      status: reviewed ? "FINISHED" : null,
      streamGap: reviewed,
      reviewedBranch: reviewed ? branch : null,
      reviewedHead: reviewed ? head : null,
    });
    assert.equal(await readFile(receipt, "utf8"), saved);
    return state;
  };
  await assert.rejects(call("lookup", [], undefined, root), /No run receipt/);
  await assert.rejects(call("lookup", [branch]), /argmax cursor-cloud/);
  if (desktop) {
    const reject = async (input, code) => {
      const result = await invoke(input);
      assert.equal(result.error?.sub_code, code, JSON.stringify(result));
    };
    const preview = await invoke({ projectId: "project-1", provider: "cursor" });
    assert.equal(preview.commit, base, JSON.stringify(preview));
    assert.equal(preview.environmentId, "cursor-cloud");
    await reject({ ...lookup, operationId: "../checkout" }, "CLOUD_OPERATION_INVALID");
    await reject(lookup, "CLOUD_RECEIPT_UNAVAILABLE");
    assert.deepEqual(await invoke({ kind: "account" }), {
      kind: "account",
      userId: "42",
      environmentId: "cursor-cloud",
    });
    await reject({ ...start, userId: "99" }, "CLOUD_CURSOR_ACCOUNT_REQUIRED");
    const change = (fields) => ({ ...start, launch: { ...start.launch, ...fields } });
    await reject(change({ provider: "codex" }), "CLOUD_HOST_UNSUPPORTED");
    await reject(change({ commit: head }), "CLOUD_HANDOFF_CHANGED");
    assert.equal(creates, 0);
    await reject(start, "CLOUD_LAUNCH_DELIVERY_UNKNOWN");
    await checkLookup(false);
    const { run: pending } = await invoke(lookup);
    assert.deepEqual(pending, {
      operationId,
      userId: "42",
      environmentId: "cursor-cloud",
      agentId: agent.id,
      sourceBranch: "main",
      repository,
      commit: base,
      runId: null,
      status: null,
      live: null,
    });
    await reject(change({ brief: "changed" }), "CLOUD_REQUEST_CHANGED");
    userId++;
    await reject(refresh, "CLOUD_CURSOR_ACCOUNT_REQUIRED");
    userId--;
    agent.repos[0].startingRef = head;
    await reject(refresh, "CLOUD_RUN_UNCONFIRMED");
    agent.repos[0].startingRef = base;
    multiple = true;
    await reject(refresh, "CLOUD_RUN_UNCONFIRMED");
    multiple = false;
    const recovered = await invoke(refresh);
    assert.deepEqual(recovered, {
      kind: "run",
      run: {
        ...pending,
        runId: run.id,
        status: "RUNNING",
        live: { latestRunId: run.id, agentBranches: [], result: null },
      },
    });
    assert.deepEqual(await invoke(start), recovered);
    assert.equal(creates, 1);
    assert.doesNotMatch(await readFile(receipt, "utf8"), /brief-private|secret-tool-data/);
  } else {
    await assert.rejects(
      call("start", [checkout, repository, head], "brief-private"),
      /pushed HEAD/,
    );
    await assert.rejects(call("start", args, "brief-private"), /Creation uncertain/);
    await checkLookup(false);
    multiple = true;
    await assert.rejects(call("status"), /unambiguously/);
    multiple = false;
    assert.equal((await call("start", args, "brief-private"))[0].runId, "run-1");
  }
  assert.equal(JSON.parse(await readFile(receipt, "utf8")).agentId, agent.id);
  assert.equal((await stat(receipt)).mode & 0o777, 0o600);
  await assert.rejects(call("start", args, "other"), /another request/);
  assert.equal(creates, 1);
  userId++;
  await assert.rejects(call("cancel"), /another user/);
  userId--;
  agent.repos[0].startingRef = head;
  await assert.rejects(call("status"), /revision mismatch/);
  agent.repos[0].startingRef = base;
  for (const text of ["one", "two"]) {
    const [event, state, ...extra] = await call("watch");
    assert.equal(event.text, text);
    assert.equal(state.status, "RUNNING");
    assert.equal(state.stream, "interrupted");
    assert.equal(extra.length, 0);
  }
  const [result] = await call("watch");
  assert.equal(result.status, "FINISHED");
  assert.equal(result.result, "fixture complete");
  assert.equal(result.streamGap, true);
  assert.equal(result.stream, "expired");
  assert.equal(JSON.parse(await readFile(receipt, "utf8")).lastStatus, "FINISHED");
  await call("watch");
  assert.equal(streams, 3);
  agent.latestRunId = "run-other";
  if (desktop) {
    assert.equal((await invoke(inspect)).error.sub_code, "CLOUD_REVIEW_UNVERIFIED");
    const { run: finished } = await invoke(refresh);
    assert.equal(finished.runId, "run-1");
    assert.equal(finished.status, "FINISHED");
    assert.deepEqual(finished.live, {
      latestRunId: "run-other",
      agentBranches: [branch],
      result: "fixture complete",
    });
    assert.deepEqual((await invoke(lookup)).run, { ...finished, live: null });
  }
  await assert.rejects(call("review", [checkout, branch]), /latest finished/);
  agent.latestRunId = run.id;
  run.git.branches[0].repoUrl = "github.com/fixture/other";
  await assert.rejects(call("review", [checkout, branch]), /latest finished/);
  run.git.branches[0].repoUrl = "github.com/" + repository;
  const unrelated = await git(source, "commit-tree", "HEAD^{tree}", "-m", "unrelated history");
  await git(source, "branch", "cursor/unrelated", unrelated);
  run.git.branches.push({ repoUrl: "github.com/" + repository, branch: "cursor/unrelated" });
  await assert.rejects(
    call("review", [checkout, "cursor/unrelated"]),
    /Cannot verify the Git result/,
  );
  await assert.rejects(call("return", [checkout]), /Review a finished run/);
  const refs = await git(checkout, "show-ref");
  if (desktop) {
    assert.equal(
      (await invoke({ ...inspect, restoreAt: head })).error.sub_code,
      "CLOUD_REVIEW_CHANGED",
    );
    const { run: verified } = await invoke(inspect);
    assert.equal(verified.reviewedHead, head);
    assert.equal(verified.review.branch, branch);
    assert.match(verified.review.diff, /\+returned change/);
    assert.equal(
      (await invoke({ ...local, createBranchAt: base })).error.sub_code,
      "CLOUD_RETURN_UNVERIFIED",
    );
  }
  const [review] = await call("review", [checkout, branch]);
  assert.equal(await git(checkout, "show-ref"), refs);
  assert.equal(review.commit, base);
  assert.equal(review.pushedHead, head);
  assert.match(review.diff, /\+returned change/);
  assert.doesNotMatch(review.diff, /dirty local file/);
  assert.equal(await readFile(join(checkout, "file.txt"), "utf8"), "dirty local file\n");
  assert.equal(await git(checkout, "rev-parse", "HEAD"), base);
  await pruneReview();
  await assert.rejects(call("return", [checkout]), /Cannot verify the Git result/);
  const pin = await checkLookup(true);
  const restore = { ...inspect, branch: pin.reviewedBranch, restoreAt: pin.reviewedHead };
  if (desktop) {
    const { run: cached } = await invoke(lookup);
    assert.equal(cached.reviewedBranch, branch);
    assert.equal(cached.reviewedHead, head);
    assert.equal((await invoke(local)).error.sub_code, "CLOUD_RETURN_UNVERIFIED");
    assert.equal(
      (await invoke({ ...restore, restoreAt: base })).error.sub_code,
      "CLOUD_REVIEW_CHANGED",
    );
    assert.equal(
      (await invoke({ ...restore, branch: "cursor/unrelated" })).error.sub_code,
      "CLOUD_REVIEW_CHANGED",
    );
    userId++;
    assert.equal((await invoke(restore)).error.sub_code, "CLOUD_CURSOR_ACCOUNT_REQUIRED");
    userId--;
    agent.latestRunId = "run-other";
    assert.equal((await invoke(restore)).error.sub_code, "CLOUD_REVIEW_UNVERIFIED");
    agent.latestRunId = run.id;
    await assert.rejects(git(checkout, "cat-file", "-e", head));
    const { run: restored } = await invoke(restore);
    assert.equal(restored.review.diff, review.diff);
    assert.equal(restored.review.localBranch, null);
  } else {
    assert.deepEqual(await call("review", [checkout, pin.reviewedBranch]), [review]);
  }
  assert.equal(await git(checkout, "show-ref"), refs);
  assert.equal((await call("return", [checkout]))[0].diff, review.diff);
  // A partial clone can have both commits and neither blob. A fetch by
  // commit ID alone won't hydrate them. Only online review may do that.
  const partial = join(root, "partial");
  await git(source, "config", "uploadpack.allowFilter", "true");
  await git(
    root,
    "clone",
    "-q",
    "--no-local",
    "--filter=blob:none",
    "--no-checkout",
    source,
    partial,
  );
  await git(partial, "remote", "set-url", "origin", url);
  const missingBlobs = () => git(partial, "rev-list", "--objects", "--missing=print", head);
  assert.match(await missingBlobs(), /^\?/m);
  await assert.rejects(call("return", [partial]), /Cannot verify the Git result/);
  assert.match(await missingBlobs(), /^\?/m);
  assert.deepEqual(await call("review", [partial, branch]), [review]);
  assert.doesNotMatch(await missingBlobs(), /^\?/m);
  await git(source, "commit", "--allow-empty", "-qm", "later change");
  await assert.rejects(call("review", [checkout, branch]), /HEAD changed/);
  if (desktop) assert.equal((await invoke(restore)).error.sub_code, "CLOUD_REVIEW_UNVERIFIED");
  await checkLookup(true);
  assert.doesNotMatch(
    await readFile(receipt, "utf8"),
    /brief-private|secret-tool-data|fixture complete/,
  );
  const createsBeforeCancellationCase = creates;
  assert.equal(createsBeforeCancellationCase, 1);
  const cancelId = "1c0cc8cf-a073-43ec-9373-b8a788176849";
  const next = desktop ? join(root, "cursor-runs", cancelId) : await mkdtemp(join(root, "cancel-"));
  if (desktop) {
    const created = await invoke({ ...start, operationId: cancelId });
    assert.equal(created.run.runId, "run-2");
    assert.equal(created.run.agentId, agent.id);
    assert.equal(created.run.status, "RUNNING");
  } else {
    await call("start", args, "brief-private", next);
  }
  if (desktop) {
    const cancel = { kind: "cancel", operationId: cancelId };
    userId++;
    assert.equal((await invoke(cancel)).error.sub_code, "CLOUD_CURSOR_ACCOUNT_REQUIRED");
    userId--;
    assert.equal(cancels, 0);
    assert.equal((await invoke(cancel)).error.sub_code, "CLOUD_CANCEL_UNCONFIRMED");
    assert.equal((await invoke(cancel)).run.status, "CANCELLED");
  } else {
    await assert.rejects(call("cancel", [], undefined, next), /unconfirmed/);
  }
  assert.equal((await call("cancel", [], undefined, next))[0].status, "CANCELLED");
  await call("cancel", [], undefined, next);
  assert.deepEqual([creates, cancels], [2, 2]);

  // Reopen the review after the remote tip changed and credentials expired.
  // No API port, Git transport, provider state or fresh checkout is needed.
  await writeFile(join(root, "offline"), "");
  const saved = await readFile(receipt, "utf8");
  const [offline] = await call("return", [checkout]);
  assert.deepEqual(offline, { ...review, source: "localReview", localBranch: null });
  const localBranch = "argmax/hosted/" + head;
  const ref = "refs/heads/" + localBranch;
  const createBranch = (repo = checkout, expected = head) =>
    call("return", [repo, "--create-branch", expected]);
  await assert.rejects(createBranch(checkout, base), /full pushed HEAD/);
  await assert.rejects(createBranch(checkout, head.slice(0, 8)), /full pushed HEAD/);
  await git(source, "remote", "add", "origin", "https://github.com/fixture/other");
  await assert.rejects(createBranch(source), /does not match/);
  const missing = join(root, "missing");
  await git(root, "clone", "-q", "--no-local", "--single-branch", "-b", "main", source, missing);
  await git(missing, "remote", "set-url", "origin", url);
  const before = await git(missing, "show-ref");
  await assert.rejects(createBranch(missing), /Cannot verify the Git result/);
  assert.equal(await git(missing, "show-ref"), before);
  const other = join(root, "linked");
  await git(checkout, "worktree", "add", "--detach", other, base);
  await git(other, "symbolic-ref", "HEAD", ref);
  await assert.rejects(createBranch(), /worktree already uses/);
  await git(other, "symbolic-ref", "HEAD", "refs/heads/unborn");
  assert.equal(await git(checkout, "show-ref"), refs);
  if (desktop) {
    assert.equal((await invoke(local)).run.review.diff, review.diff);
    assert.equal(
      (await invoke({ ...local, createBranchAt: head })).run.review.localBranch,
      localBranch,
    );
  }
  const [created] = await createBranch();
  assert.deepEqual(created, { ...offline, localBranch });
  assert.equal(await git(checkout, "rev-parse", ref), head);
  assert.deepEqual(await createBranch(), [created]); // new client after a lost reply
  assert.equal(await git(checkout, "rev-parse", "HEAD"), base);
  assert.equal(await git(checkout, "diff", "--cached"), "");
  assert.equal(await readFile(join(checkout, "file.txt"), "utf8"), "dirty local file\n");
  await git(checkout, "update-ref", ref, base, head);
  await assert.rejects(createBranch(), /branch has moved/);
  assert.equal(await git(checkout, "rev-parse", ref), base);
  await git(checkout, "symbolic-ref", ref, "refs/heads/main");
  await assert.rejects(createBranch(), /symbolic reference/);
  assert.equal(await git(checkout, "rev-parse", "HEAD"), base);
  assert.equal(await readFile(receipt, "utf8"), saved);
  assert.equal(await readFile(tripwire, "utf8"), "");
  console.log(
    JSON.stringify({
      ok: true,
      desktop: Boolean(desktop),
      createsBeforeCancellationCase,
      base,
      head,
      creates,
      cancels,
      streams,
      localBranch,
    }),
  );
}
try {
  await verify();
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}
