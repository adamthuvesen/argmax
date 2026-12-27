//! The caller persists an operation ID before dispatch. Only a newly claimed
//! directory may submit. Reopening an operation can only read the pinned run.
use argmax_contracts::error::{ArgmaxError, ArgmaxResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::ErrorKind,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
};
use uuid::Uuid;

use super::super::{cursor_api_key, CURSOR_ENVIRONMENT_ID};
use super::{
    checked_id, cloud::CheckoutSnapshot, open_receipt, review, HostedStatus, Job, Receipt, RunApi,
};

// The same repository may be registered at several locations. Never return
// into a replacement folder just because it has the same GitHub origin.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Checkout {
    path_digest: [u8; 32],
    branch: String,
}

fn checkout_id(path: &Path) -> ArgmaxResult<[u8; 32]> {
    let canonical = path.canonicalize().map_err(|_| unavailable())?;
    Ok(Sha256::digest(canonical.as_os_str().as_encoded_bytes()).into())
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HostedRun {
    operation_id: String,
    environment_id: String,
    user_id: String,
    repository: String,
    commit: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_branch: Option<String>,
    agent_id: String,
    run_id: Option<String>,
    status: Option<HostedStatus>,
    /// Absent for an offline lookup. Branches belong to the agent and
    /// require a separate Git review even when this is the latest run.
    live: Option<HostedObservation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reviewed_branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reviewed_head: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<review::HostedReview>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HostedObservation {
    latest_run_id: String,
    agent_branches: Vec<String>,
    result: Option<String>,
}

pub(crate) struct Start<'a> {
    pub user_id: &'a str,
    pub snapshot: CheckoutSnapshot,
    pub brief: &'a str,
    pub request: [u8; 32],
}

fn unavailable() -> ArgmaxError {
    ArgmaxError::service("CLOUD_RECEIPT_UNAVAILABLE", "Cannot open this private run receipt. Check the profile and stop any watcher before retrying.")
}

fn account_error() -> ArgmaxError {
    ArgmaxError::service(
        "CLOUD_CURSOR_ACCOUNT_REQUIRED",
        "Verify the selected Cloud Agents account and its user API key.",
    )
}

pub(crate) async fn user_id() -> ArgmaxResult<String> {
    Ok(account().await?.1.to_string())
}

async fn account() -> ArgmaxResult<(RunApi, u64)> {
    let api = RunApi::connect_with(|| Ok(cursor_api_key()?)).map_err(|_| account_error())?;
    let id = api.user_id().await.map_err(|_| account_error())?;
    Ok((api, id))
}

fn private_dir(path: &Path, create: bool) -> std::io::Result<bool> {
    if create {
        match fs::DirBuilder::new().mode(0o700).create(path) {
            Ok(()) => return Ok(true),
            Err(err) if err.kind() == ErrorKind::AlreadyExists => (),
            Err(err) => return Err(err),
        }
    }
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() || meta.mode() & 0o077 != 0 {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(false)
}

pub(crate) enum Operation<'a> {
    Start(Start<'a>),
    Refresh,
    Lookup,
    Cancel,
    Review {
        checkout: PathBuf,
        branch: String,
        restore_at: Option<String>,
    },
    Return {
        checkout: PathBuf,
        expected: Option<String>,
    },
}

pub(crate) async fn run(
    profile: &Path,
    operation_id: String,
    operation: Operation<'_>,
) -> ArgmaxResult<HostedRun> {
    if !Uuid::parse_str(&operation_id)
        .is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == operation_id)
    {
        return Err(ArgmaxError::service(
            "CLOUD_OPERATION_INVALID",
            "Use a canonical random UUID for the operation.",
        ));
    }
    let online = match &operation {
        Operation::Lookup | Operation::Return { .. } => None,
        _ => Some(account().await?),
    };
    let start = match &operation {
        Operation::Start(input) => {
            if !online
                .as_ref()
                .is_some_and(|(_, id)| id.to_string() == input.user_id)
            {
                return Err(account_error());
            }
            Some(input)
        }
        _ => None,
    };
    let parent = profile.join("cursor-runs");
    let directory = parent.join(&operation_id);
    private_dir(&parent, start.is_some()).map_err(|_| unavailable())?;
    let claimed = private_dir(&directory, start.is_some()).map_err(|_| unavailable())?;
    let (lock, saved) = open_receipt(&directory).map_err(|_| unavailable())?;
    let mut job = match (saved, start, &online) {
        (Some(receipt), input, _) if receipt.desktop_request.is_some() => {
            if input.is_some_and(|input| receipt.desktop_request != Some(input.request)) {
                return Err(ArgmaxError::service(
                    "CLOUD_REQUEST_CHANGED",
                    "This operation belongs to a different task. Look up the original receipt.",
                ));
            }
            Job {
                directory: &directory,
                lock,
                receipt,
            }
        }
        (None, Some(input), Some((api, id))) if claimed => {
            let mut receipt = Receipt::new(*id, input.snapshot.clone());
            receipt.desktop_request = Some(input.request);
            receipt.desktop_checkout = Some(Checkout {
                path_digest: checkout_id(&input.snapshot.path)?,
                branch: input.snapshot.branch.clone(),
            });
            let mut job = Job {
                directory: &directory,
                lock,
                receipt,
            };
            job.create(api, input.brief).await.map_err(|_| {
                ArgmaxError::service(
                    "CLOUD_LAUNCH_DELIVERY_UNKNOWN",
                    "Creation uncertain. Refresh this operation without submitting a new task.",
                )
            })?;
            job
        }
        _ => return Err(unavailable()),
    };
    if let Operation::Review { checkout, .. } | Operation::Return { checkout, .. } = &operation {
        let current = checkout_id(checkout)?;
        if !job
            .receipt
            .desktop_checkout
            .as_ref()
            .is_some_and(|source| source.path_digest == current)
        {
            return Err(ArgmaxError::service(
                "CLOUD_CHECKOUT_CHANGED",
                "Open the original checkout to review or return this task.",
            ));
        }
    }
    if let Operation::Review {
        branch,
        restore_at: Some(head),
        ..
    } = &operation
    {
        if !job
            .receipt
            .review
            .as_ref()
            .is_some_and(|pin| pin.head == *head && pin.branch == *branch)
        {
            return Err(ArgmaxError::service(
                "CLOUD_REVIEW_CHANGED",
                "The saved review changed. Reopen this task.",
            ));
        }
    }
    let agent = format!(
        "agents/{}",
        checked_id(&job.receipt.agent_id, "bc-").map_err(|_| unavailable())?
    );
    let mut review = None;
    let live = if let Some((api, id)) = online {
        if job.receipt.user_id != id {
            return Err(account_error());
        }
        let failed = |_| {
            ArgmaxError::service(
                "CLOUD_RUN_UNCONFIRMED",
                "Unable to verify this run. Keep the receipt and refresh the same operation.",
            )
        };
        let (latest_run_id, id, path) = job.resolve(&api, &agent).await.map_err(failed)?;
        let mut run = job.run(&api, &path, &id).await.map_err(failed)?;
        match operation {
            Operation::Cancel => {
                run = job.cancel(&api, &path, &id, run).await.map_err(|_| {
                    ArgmaxError::service(
                        "CLOUD_CANCEL_UNCONFIRMED",
                        "Cancellation unconfirmed. Refresh to check the run.",
                    )
                })?;
            }
            Operation::Review {
                checkout, branch, ..
            } => {
                let verified = job
                    .review(&api, &agent, &run, &latest_run_id, &checkout, &branch)
                    .await
                    .map_err(|_| {
                        ArgmaxError::service(
                        "CLOUD_REVIEW_UNVERIFIED",
                        "Cannot verify the pushed branch. Check the repository and branch history.",
                    )
                    })?;
                review = Some(verified);
            }
            _ => (),
        }
        Some(HostedObservation {
            latest_run_id,
            agent_branches: review::branches(&run, &job.receipt.repository)
                .into_iter()
                .map(String::from)
                .collect(),
            result: run.result,
        })
    } else {
        if let Operation::Return { checkout, expected } = operation {
            let local = job
                .receipt
                .return_local(&checkout, expected.map(Into::into).as_ref())
                .await
                .map_err(|_| {
                    ArgmaxError::service(
                        "CLOUD_RETURN_UNVERIFIED",
                        "Check the local repository, reviewed commit and return branch.",
                    )
                })?;
            review = Some(local);
        }
        None
    };
    let receipt = job.receipt;
    Ok(HostedRun {
        operation_id,
        environment_id: CURSOR_ENVIRONMENT_ID.into(),
        user_id: receipt.user_id.to_string(),
        repository: receipt.repository,
        commit: receipt.commit,
        source_branch: receipt.desktop_checkout.map(|source| source.branch),
        agent_id: receipt.agent_id,
        run_id: receipt.run_id,
        status: receipt.last_status,
        live,
        reviewed_branch: receipt.review.as_ref().map(|pin| pin.branch.clone()),
        reviewed_head: receipt.review.map(|pin| pin.head),
        review,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_claim_can_create_and_symlinks_fail_closed() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("cursor-runs");
        assert!(private_dir(&directory, false).is_err());
        assert!(private_dir(&directory, true).unwrap());
        assert!(!private_dir(&directory, true).unwrap());
        let link = root.path().join("alias");
        std::os::unix::fs::symlink(&directory, &link).unwrap();
        assert!(private_dir(&link, false).is_err());
        assert!(private_dir(&link, true).is_err());
    }

    #[tokio::test]
    async fn lookup_rejects_paths_and_leaves_the_profile_untouched() {
        let root = tempfile::tempdir().unwrap();
        for invalid in [
            "../outside",
            ".",
            "BC",
            "00000000-0000-0000-0000-000000000000",
        ] {
            assert!(matches!(
                run(root.path(),invalid.into(),Operation::Lookup).await,
                Err(ArgmaxError::ServiceError { sub_code, .. }) if sub_code == "CLOUD_OPERATION_INVALID"
            ));
        }
        assert!(
            run(root.path(), Uuid::new_v4().to_string(), Operation::Lookup)
                .await
                .is_err()
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
    }
}
