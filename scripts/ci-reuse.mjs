// A PR run's head_sha is the branch tip. Its default checkout is a different,
// temporary merge. Only the latter proves what would land on main.
import { pathToFileURL } from "node:url";

const sha = /^[0-9a-f]{40}$/;

export async function verifiedRun({ before, tree, parents, repository }, get) {
  const [base, head] = parents;
  if (parents.length !== 2 || before !== base || ![base, head, tree].every((s) => sha.test(s)))
    return;

  async function latest(event, commit) {
    const branch = event === "push" ? "&branch=main" : "";
    const {
      workflow_runs: [run],
    } = await get(
      `actions/workflows/ci.yml/runs?event=${event}&head_sha=${commit}${branch}&per_page=1`,
    );
    if (
      run?.event === event &&
      run.head_sha === commit &&
      run.path === ".github/workflows/ci.yml" &&
      run.status === "completed" &&
      run.conclusion === "success"
    )
      return run;
  }

  // A scoped PR builds on an already verified main. Never search backwards
  // past an in-progress, cancelled or failed run to find a green one.
  const [prior, pr] = await Promise.all([latest("push", base), latest("pull_request", head)]);
  if (
    prior?.head_branch !== "main" ||
    !pr ||
    pr.run_attempt !== 1 ||
    !Number.isSafeInteger(pr.id) ||
    pr.id <= 0 ||
    !repository ||
    pr.head_repository?.full_name !== repository ||
    !(Date.parse(pr.created_at) >= Date.now() - 86400000)
  )
    return;

  const { jobs, total_count } = await get(`actions/runs/${pr.id}/jobs?per_page=100`);
  if (
    jobs.length !== total_count ||
    !jobs.every((job) => ["success", "skipped"].includes(job.conclusion))
  )
    return;
  const passed = (name) => jobs.find((job) => job.name === name && job.conclusion === "success");
  if (!passed("dependency audit")) return;
  const gate = passed("lint · typecheck · test");
  const marker = /^Verify required jobs passed \[main ([0-9a-f]{40})\]$/;
  const step = gate?.steps.find((s) => s.conclusion === "success" && marker.test(s.name));
  if (!step) return;
  const [, tested] = marker.exec(step.name);
  const merge = await get(`git/commits/${tested}`);
  if (
    merge.sha === tested &&
    merge.tree.sha === tree &&
    merge.parents.length === 2 &&
    merge.parents[0].sha === base &&
    merge.parents[1].sha === head
  )
    return pr.id;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GH_TOKEN, BEFORE } = process.env;
  const [, , tree, ...parents] = process.argv;
  const id = await verifiedRun(
    { before: BEFORE, tree, parents, repository: GITHUB_REPOSITORY },
    async (path) => {
      const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
        headers: { authorization: `Bearer ${GH_TOKEN}` },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`CI evidence unavailable (HTTP ${response.status})`);
      return response.json();
    },
  );
  if (id) console.log(id);
}
