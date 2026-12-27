use super::{cloud, Job, Receipt, Result, Run, RunApi};
use argmax_process::git_exec::{
    run_git_text_with_allowed_exit_codes_and_options, run_git_text_with_options, GitExecOptions,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{ffi::OsString, path::Path};

#[derive(Serialize, Deserialize, PartialEq)]
pub(super) struct Pin {
    pub(super) branch: String,
    pub(super) head: String,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HostedReview {
    branch: String,
    pushed_head: String,
    diff: String,
    local_branch: Option<String>,
}

impl HostedReview {
    pub(super) fn cli(self, receipt: &Receipt, offline: bool) -> Value {
        let mut value = json!({"agentId":receipt.agent_id, "runId":receipt.run_id,
          "repository":receipt.repository, "commit":receipt.commit, "branch":self.branch,
          "pushedHead":self.pushed_head, "diff":self.diff});
        if offline {
            value["source"] = json!("localReview");
            value["localBranch"] = json!(self.local_branch);
        }
        value
    }
}

pub(super) fn branches<'a>(run: &'a Run, repository: &str) -> Vec<&'a str> {
    let expected = format!("github.com/{repository}");
    run.git
        .as_ref()
        .and_then(|git| git["branches"].as_array())
        .into_iter()
        .flatten()
        .filter(|entry| entry["repoUrl"] == expected)
        .filter_map(|entry| entry["branch"].as_str())
        .collect()
}

fn offline() -> GitExecOptions {
    GitExecOptions::default()
        .with_env("GIT_NO_REPLACE_OBJECTS", "1")
        .with_env("GIT_ALLOW_PROTOCOL", "")
        .with_env("GIT_NO_LAZY_FETCH", "1")
}

fn online() -> GitExecOptions {
    GitExecOptions::default()
        .remote_access()
        .with_env("GIT_NO_REPLACE_OBJECTS", "1")
}

async fn git(repo: &Path, args: &[&str]) -> Result<String> {
    git_with_options(repo, args, offline()).await
}

async fn git_with_options(repo: &Path, args: &[&str], options: GitExecOptions) -> Result<String> {
    run_git_text_with_options(repo, args, options)
        .await
        .map_err(|_| {
            "Cannot verify the Git result. Check origin, history, branch and diff size.".into()
        })
}

async fn remote_head(repo: &Path, origin: &str, reference: &str) -> Result<String> {
    let output =
        git_with_options(repo, &["ls-remote", "--refs", origin, reference], online()).await?;
    let (head, name) = output
        .trim_end()
        .split_once('\t')
        .ok_or("No pushed branch found.")?;
    if !cloud::is_sha(head) || name != reference {
        return Err("Unexpected branch identity.".into());
    }
    Ok(head.to_owned())
}

impl Job<'_> {
    pub(super) async fn review(
        &mut self,
        api: &RunApi,
        agent: &str,
        run: &Run,
        latest: &str,
        repo: &Path,
        branch: &str,
    ) -> Result<HostedReview> {
        // The API's git snapshot belongs to the entire agent. A later prompt
        // can replace its branch even when this particular run is terminal.
        if run.status != super::HostedStatus::Finished
            || latest != run.id
            || !branches(run, &self.receipt.repository).contains(&branch)
        {
            return Err(
                "Choose a pushed branch from the latest finished run in this repository.".into(),
            );
        }
        let origin = self.receipt.origin(repo, online()).await?;
        let origin = origin.as_str();
        let reference = format!("refs/heads/{branch}");
        git(repo, &["check-ref-format", &reference]).await?;
        let head = remote_head(repo, origin, &reference).await?;
        let pin = Pin {
            branch: branch.into(),
            head: head.clone(),
        };
        if self
            .receipt
            .review
            .as_ref()
            .is_some_and(|saved| saved != &pin)
        {
            return Err("The reviewed branch or HEAD changed. Inspect it manually.".into());
        }
        // Fetch only objects. No tracking ref, FETCH_HEAD or worktree update.
        git_with_options(
            repo,
            &[
                "fetch",
                "--no-write-fetch-head",
                "--no-tags",
                "--no-recurse-submodules",
                "--no-auto-maintenance",
                "--refmap=",
                origin,
                &head,
            ],
            online(),
        )
        .await?;
        // A partial clone may still need promised blobs even after the tip
        // was fetched. Allow those reads here, never during local return.
        let diff = self.receipt.diff_for_review(repo, &head, online()).await?;
        if remote_head(repo, origin, &reference).await? != head
            || self.agent(api, agent).await? != run.id
        {
            return Err("The branch or latest run changed during review.".into());
        }
        self.receipt.review = Some(pin);
        self.save()?;
        Ok(HostedReview {
            branch: branch.into(),
            pushed_head: head,
            diff,
            local_branch: None,
        })
    }
}

impl Receipt {
    async fn origin(&self, repo: &Path, options: GitExecOptions) -> Result<String> {
        let origin = git_with_options(repo, &["remote", "get-url", "origin"], options).await?;
        let origin = origin.trim_end();
        if cloud::parse_github_repository(origin).as_deref() != Some(&self.repository)
            || !cloud::is_sha(&self.commit)
        {
            return Err("The local repository does not match the receipt.".into());
        }
        Ok(origin.to_owned())
    }

    async fn diff_for_review(
        &self,
        repo: &Path,
        head: &str,
        options: GitExecOptions,
    ) -> Result<String> {
        let base = &self.commit;
        git_with_options(
            repo,
            &["merge-base", "--is-ancestor", base, head],
            options.clone(),
        )
        .await?;
        git_with_options(
            repo,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--binary",
                base,
                head,
                "--",
            ],
            options,
        )
        .await
    }

    pub(super) async fn return_local(
        &self,
        repo: &Path,
        expected: Option<&OsString>,
    ) -> Result<HostedReview> {
        let pin = self
            .review
            .as_ref()
            .ok_or("Review a finished run before returning it.")?;
        if self.last_status != Some(super::HostedStatus::Finished)
            || self.run_id.is_none()
            || !cloud::is_sha(&pin.head)
        {
            return Err("Invalid finished run receipt.".into());
        }
        if expected.is_some_and(|sha| sha != pin.head.as_str()) {
            return Err("Provide the full pushed HEAD from the reviewed diff.".into());
        }
        self.origin(repo, offline()).await?;
        let diff = self.diff_for_review(repo, &pin.head, offline()).await?;
        let branch = if expected.is_some() {
            Some(create_branch(repo, &pin.head).await?)
        } else {
            None
        };
        Ok(HostedReview {
            branch: pin.branch.clone(),
            pushed_head: pin.head.clone(),
            diff,
            local_branch: branch,
        })
    }
}

// The name and expected value come from the same reviewed object. A retry
// after a lost response can reuse that branch, but can never move it.
async fn create_branch(repo: &Path, head: &str) -> Result<String> {
    let branch = format!("argmax/hosted/{head}");
    let reference = format!("refs/heads/{branch}");
    let symbolic = run_git_text_with_allowed_exit_codes_and_options(
        repo,
        ["symbolic-ref", "-q", &reference],
        &[1],
        offline(),
    )
    .await?;
    if symbolic.exit_code == 0 {
        return Err("The return branch is a symbolic reference.".into());
    }
    let current = run_git_text_with_allowed_exit_codes_and_options(
        repo,
        ["show-ref", "--verify", "--quiet", &reference],
        &[1],
        offline(),
    )
    .await?;
    if current.exit_code == 0 {
        if git(repo, &["show-ref", "--verify", "--hash", &reference])
            .await?
            .trim_end()
            != head
        {
            return Err("The return branch has moved. Inspect it manually.".into());
        }
        return Ok(branch);
    }
    // Creating an unborn branch selected in a linked worktree changes its HEAD.
    let selected = format!("branch {reference}");
    if git(repo, &["worktree", "list", "--porcelain", "-z"])
        .await?
        .split('\0')
        .any(|field| field == selected)
    {
        return Err("A worktree already uses the return branch.".into());
    }
    // An empty old value requires a new ref, even if another writer raced us.
    git(repo, &["update-ref", "--no-deref", &reference, head, ""]).await?;
    Ok(branch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn return_replays_only_the_exact_commit_without_occupying_an_unborn_branch() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "-q", "-b", "main"]).await.unwrap();
        for message in ["base", "result"] {
            git(
                repo,
                &[
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@example.invalid",
                    "commit",
                    "-q",
                    "--allow-empty",
                    "-m",
                    message,
                ],
            )
            .await
            .unwrap();
        }
        let head = git(repo, &["rev-parse", "HEAD"]).await.unwrap();
        let head = head.trim_end();
        let reference = format!("refs/heads/argmax/hosted/{head}");
        git(repo, &["symbolic-ref", "HEAD", &reference])
            .await
            .unwrap();
        assert!(create_branch(repo, head).await.is_err());
        git(repo, &["symbolic-ref", "HEAD", "refs/heads/main"])
            .await
            .unwrap();
        let branch = create_branch(repo, head).await.unwrap();
        assert_eq!(create_branch(repo, head).await.unwrap(), branch);
        git(repo, &["update-ref", &reference, "HEAD~1", head])
            .await
            .unwrap();
        assert!(create_branch(repo, head).await.is_err());
        assert_eq!(
            git(repo, &["rev-parse", &reference]).await.unwrap(),
            git(repo, &["rev-parse", "HEAD~1"]).await.unwrap()
        );
    }
}
