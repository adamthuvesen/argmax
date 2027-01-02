import assert from "node:assert/strict";
import test from "node:test";
import { verifiedRun } from "./ci-reuse.mjs";

const [base, head, tree, tested] = ["a", "b", "c", "d"].map((s) => s.repeat(40));
const repository = "owner/project";
function fixture() {
  const push = { before: base, tree, parents: [base, head], repository };
  const prior = {
    event: "push",
    head_branch: "main",
    head_sha: base,
    path: ".github/workflows/ci.yml",
    status: "completed",
    conclusion: "success",
  };
  const pr = {
    ...prior,
    event: "pull_request",
    head_sha: head,
    head_branch: "topic",
    head_repository: { full_name: repository },
    created_at: new Date().toISOString(),
    id: 42,
    run_attempt: 1,
  };
  const marker = { name: `Verify required jobs passed [main ${tested}]`, conclusion: "success" };
  const jobs = [
    { name: "dependency audit", conclusion: "success" },
    { name: "lint · typecheck · test", conclusion: "success", steps: [marker] },
    { name: "ios tests", conclusion: "skipped" },
  ];
  const merge = { sha: tested, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] };
  const api = new Map([
    [
      `actions/workflows/ci.yml/runs?event=push&head_sha=${base}&branch=main&per_page=1`,
      { workflow_runs: [prior] },
    ],
    [
      `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`,
      { workflow_runs: [pr] },
    ],
    ["actions/runs/42/jobs?per_page=100", { jobs, total_count: jobs.length }],
    [`git/commits/${tested}`, merge],
  ]);
  return {
    push,
    prior,
    pr,
    jobs,
    marker,
    merge,
    verify: () =>
      verifiedRun(push, async (path) => {
        assert.ok(api.has(path));
        return api.get(path);
      }),
  };
}

test("a scoped green PR covers the same merge on verified main", async () => {
  assert.equal(await fixture().verify(), 42);
});

for (const [name, change] of Object.entries({
  squash: ({ push }) => push.parents.pop(),
  "multi-commit push": ({ push }) => (push.before = head),
  "unverified base": ({ prior }) => (prior.conclusion = "cancelled"),
  "failed PR": ({ pr }) => (pr.conclusion = "failure"),
  rerun: ({ pr }) => pr.run_attempt++,
  fork: ({ pr }) => (pr.head_repository.full_name = "fork/project"),
  "expired evidence": ({ pr }) => (pr.created_at = "2000-01-01"),
  "missing job": ({ jobs }) => jobs.pop(),
  "skipped audit": ({ jobs }) => (jobs[0].conclusion = "skipped"),
  "failed lane": ({ jobs }) => (jobs[2].conclusion = "failure"),
  "missing marker": ({ marker }) => (marker.name = "Verify required jobs passed"),
  "different target": ({ marker }) => (marker.name = `Verify required jobs passed [dev ${tested}]`),
  "different tree": ({ merge }) => (merge.tree.sha = head),
  "stale base even with matching tree": ({ merge }) => (merge.parents[0].sha = tree),
  "different PR head": ({ merge }) => (merge.parents[1].sha = tree),
})) {
  test(`requires a full run for ${name}`, async () => {
    const data = fixture();
    change(data);
    assert.equal(await data.verify(), undefined);
  });
}
