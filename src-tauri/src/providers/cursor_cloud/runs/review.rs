use super::{cloud, Job, Result, Run, RunApi};
use argmax_process::git_exec::{run_git_text_with_options, GitExecOptions};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Serialize, Deserialize, PartialEq)]
pub(super) struct Pin {
    branch: String,
    head: String,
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

async fn git(repo: &Path, args: &[&str]) -> Result<String> {
    let options = GitExecOptions::default()
        .remote_access()
        .with_env("GIT_NO_REPLACE_OBJECTS", "1");
    run_git_text_with_options(repo, args, options)
        .await
        .map_err(|_| {
            "Cannot verify the Git result. Check origin, history, branch and diff size.".into()
        })
}

async fn remote_head(repo: &Path, origin: &str, reference: &str) -> Result<String> {
    let output = git(repo, &["ls-remote", "--refs", origin, reference]).await?;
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
    ) -> Result<Value> {
        // The API's git snapshot belongs to the entire agent. A later prompt
        // can replace its branch even when this particular run is terminal.
        if run.status != "FINISHED"
            || latest != run.id
            || !branches(run, &self.receipt.repository).contains(&branch)
        {
            return Err(
                "Choose a pushed branch from the latest finished run in this repository.".into(),
            );
        }
        let origin = git(repo, &["remote", "get-url", "origin"]).await?;
        let origin = origin.trim_end();
        if cloud::parse_github_repository(origin).as_deref() != Some(&self.receipt.repository)
            || !cloud::is_sha(&self.receipt.commit)
        {
            return Err("The local repository does not match the receipt.".into());
        }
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
        git(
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
        )
        .await?;
        let base = &self.receipt.commit;
        git(repo, &["merge-base", "--is-ancestor", base, &head]).await?;
        let diff = git(
            repo,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--binary",
                base,
                &head,
                "--",
            ],
        )
        .await?;
        if remote_head(repo, origin, &reference).await? != head
            || self.agent(api, agent).await? != run.id
        {
            return Err("The branch or latest run changed during review.".into());
        }
        self.receipt.review = Some(pin);
        self.save()?;
        Ok(
            json!({"agentId":run.agent_id,"runId":run.id,"repository":self.receipt.repository,
            "commit":self.receipt.commit,"branch":branch,"pushedHead":head,"diff":diff}),
        )
    }
}
