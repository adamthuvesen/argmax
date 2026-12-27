#!/usr/bin/env node
// Run on the execution host over SSH. The bridge token stays here.
// See docs/remote.md for the request format and recovery rules.
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { connectBridge, readBridgeConfig } from "./bridge-client.mjs";
import { LAUNCH_MODEL_DEFAULTS } from "./bridge.mjs";

// Each request is its own client. Stable step IDs let a new process recover
// either response from the host's operation journal after a lost connection.
const CREATE_WORKSPACE = "f615942a-ec7d-449e-a84d-d666c4ee2b38";
const LAUNCH_SESSION = "e96906e4-871e-4cda-a1e8-7954cdaaa577";

async function target(bridge, repo) {
  if (typeof repo !== "string" || !path.isAbsolute(repo))
    throw new Error("Supply an absolute host checkout path.");
  const repoPath = realpathSync(repo);
  const matches = (await bridge.call("projects:list")).filter(
    (project) => project.repoPath === repoPath,
  );
  if (matches.length !== 1)
    throw new Error("Choose a registered primary checkout unique to one project.");
  const projectId = matches[0].id;
  const folders = await bridge.call("projects:get-folders", { projectId });
  const folder = folders.find(
    (item) => item.enabled && item.isPrimary && item.rootPath === repoPath,
  );
  if (!folder) throw new Error("Check the project's primary folder on the host.");
  const setup = matches[0].settings.setupCommand;
  return {
    projectId,
    projectFolderId: folder.id,
    repoPath,
    setupRevision: setup.trim() ? createHash("sha256").update(setup).digest("hex") : null,
  };
}

async function start(bridge, request) {
  const { projectId, projectFolderId, requestId, commit, prompt, provider } = request;
  if (
    typeof requestId !== "string" ||
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(requestId)
  )
    throw new Error("Use the requestId from target.");
  if (typeof commit !== "string" || !/^[\da-f]{40}$/.test(commit))
    throw new Error("Supply the full lowercase commit SHA already available on the host.");
  if (typeof prompt !== "string" || !prompt.trim() || prompt.includes("\0"))
    throw new Error("Supply a nonempty prompt without null bytes.");
  if (provider !== "claude" && provider !== "codex") throw new Error("Choose claude or codex.");
  const current = await target(bridge, request.repoPath);
  if (
    current.projectId !== projectId ||
    current.projectFolderId !== projectFolderId ||
    current.setupRevision !== request.setupRevision
  )
    throw new Error(
      "The host project, setup or primary folder changed. Inspect the host before retrying.",
    );

  // Bind the first durable operation to the whole launch. If the client
  // disappears between calls, a different prompt cannot claim this workspace.
  const launch = {
    provider,
    prompt,
    ...LAUNCH_MODEL_DEFAULTS[provider],
    permissionMode: "ask-each-time",
    cols: 120,
    rows: 32,
  };
  const intent = createHash("sha256")
    .update(JSON.stringify([requestId, request.host, request.profile, current, commit, launch]))
    .digest("hex")
    .slice(0, 32);
  const workspace = await bridge.call(
    "workspaces:create-isolated",
    {
      projectId,
      projectFolderId,
      baseRef: commit,
      taskLabel: "Remote task " + intent,
    },
    { clientId: requestId, operationId: CREATE_WORKSPACE },
  );
  const session = await bridge.call(
    "providers:launch",
    { workspaceId: workspace.id, ...launch },
    { clientId: requestId, operationId: LAUNCH_SESSION },
  );
  return {
    host: request.host,
    profile: request.profile,
    projectId,
    projectFolderId,
    commit,
    requestId,
    workspaceId: workspace.id,
    sessionId: session.id,
  };
}

async function inspect(bridge, receipt, command) {
  const { workspaceId, sessionId, projectId, projectFolderId, commit } = receipt;
  if (!workspaceId || !sessionId) throw new Error("Supply the receipt returned by start.");
  const snapshot = await bridge.call("workspace:status", { workspaceIds: [workspaceId] });
  const workspace = snapshot.workspaces.find((row) => row.id === workspaceId);
  const session = snapshot.sessions.find(
    (row) => row.id === sessionId && row.workspaceId === workspaceId,
  );
  if (
    !session ||
    !workspace ||
    workspace.projectId !== projectId ||
    workspace.projectFolderId !== projectFolderId ||
    workspace.baseRef !== commit
  )
    throw new Error("The receipt no longer matches this workspace and session. Inspect the host.");
  const identity = {
    host: receipt.host,
    commit,
    workspaceId,
    sessionId,
    branch: workspace.branch,
    changedFiles: workspace.changedFiles,
    provider: session.provider,
    modelId: session.modelId,
    state: session.state,
    attention: session.attention,
  };
  if (command === "status") return { ...identity, ...(await recentMessages(bridge, sessionId)) };

  // The branch comparison can fall back to a project default. Ask for
  // HEAD-to-disk explicitly and report any committed work outside that range.
  const checkpoints = await bridge.call("checkpoints:list", { workspaceId });
  const anchor = checkpoints.find((item) => item.sessionId === sessionId);
  if (!anchor)
    throw new Error("No session checkpoint available. Review this checkout on the host.");
  const fingerprint = async () =>
    (
      await bridge.call("checkpoints:preview-rewind", {
        workspaceId,
        checkpointId: anchor.id,
      })
    ).currentFingerprint;
  const checkout = await fingerprint();
  const diff = await bridge.call("review:load-diff", {
    kind: "workspace",
    id: workspaceId,
    comparison: "workingTree",
    filePath: null,
  });
  if (!isDeepStrictEqual(checkout, await fingerprint()))
    throw new Error("Checkout changed while reading the diff. Request a fresh review.");
  return {
    ...identity,
    checkout,
    commitsExcluded: checkout.headSha !== commit,
    workingTreeDiff: diff.content,
    unverifiedChecks: snapshot.checks
      .filter((check) => check.workspaceId === workspaceId)
      .map(({ id, status, exitCode, completedAt }) => ({ id, status, exitCode, completedAt })),
  };
}

// Skip raw output and follow the bridge's row cursors when a large transcript
// gets split. Keep status available even if the final page is out of budget.
async function recentMessages(bridge, sessionId) {
  let messages = [];
  let eventCursor = null;
  for (let page = 0; page < 16; page++) {
    const batch = await bridge.call("session:events-since", {
      sessionId,
      eventCursor,
      rawOutputCursor: Number.MAX_SAFE_INTEGER,
    });
    for (const { type, message, createdAt } of batch.events) {
      if (type === "message.completed" || type === "error")
        messages.push({ type, message, createdAt });
    }
    messages = messages.slice(-3);
    if (!batch.hasMore) return { messages, truncated: false };
    eventCursor = batch.eventCursor;
  }
  return { messages: [], truncated: true };
}

async function readRequest() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
    bytes += chunk.length;
    if (bytes > 256 * 1024) throw new Error("Keep the JSON request under 256 KiB.");
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Send one JSON object on stdin.");
  }
}

async function main() {
  const [command, directory, repo, ...extra] = process.argv.slice(2);
  if (
    !directory ||
    !path.isAbsolute(directory) ||
    extra.length ||
    (command === "target" ? !repo : repo || !["start", "status", "review"].includes(command))
  )
    throw new Error(
      "Usage: host.mjs target /profile /repo | host.mjs start|status|review /profile < input.json",
    );
  const profile = realpathSync(directory);
  const host = hostname();
  let request;
  if (command !== "target") {
    request = await readRequest();
    if (request?.host !== host || request?.profile !== profile)
      throw new Error("Wrong host or profile. Reconnect to the original target.");
  }
  const bridge = await connectBridge({ ...readBridgeConfig(profile), callTimeoutMs: 60_000 });
  try {
    if (!bridge.operationReplay)
      throw new Error("Update the host to an Argmax version with operation replay.");
    if (command === "target") {
      const destination = await target(bridge, repo);
      const providers = (await bridge.call("providers:discover"))
        .filter(({ provider }) => provider === "claude" || provider === "codex")
        .map(({ provider, installed, authenticated }) => ({
          provider,
          installed,
          authenticated,
          modelId: LAUNCH_MODEL_DEFAULTS[provider].modelId,
        }));
      return { host, profile, ...destination, providers, requestId: randomUUID() };
    }
    return command === "start"
      ? await start(bridge, request)
      : await inspect(bridge, request, command);
  } finally {
    bridge.close();
  }
}

main().then(
  (result) => console.log(JSON.stringify(result, null, 2)),
  (error) => {
    console.error(error.message);
    if (process.argv[2] === "start")
      console.error(
        "If delivery is uncertain, reuse the original request on the same host. Check the chat before starting another task.",
      );
    process.exitCode = 1;
  },
);
