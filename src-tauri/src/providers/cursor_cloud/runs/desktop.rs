//! The caller persists an operation ID before dispatch. Only a newly claimed
//! directory may submit. Reopening an operation can only read the pinned run.
use argmax_contracts::error::{ArgmaxError, ArgmaxResult};
use serde::Serialize;
use std::{
    fs,
    io::ErrorKind,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::Path,
};
use uuid::Uuid;

use super::super::{cursor_api_key, CURSOR_ENVIRONMENT_ID};
use super::{
    checked_id, cloud::CheckoutSnapshot, open_receipt, review, HostedStatus, Job, Receipt, RunApi,
};

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HostedRun {
    operation_id: String,
    environment_id: String,
    user_id: String,
    repository: String,
    commit: String,
    agent_id: String,
    run_id: Option<String>,
    status: Option<HostedStatus>,
    /// Absent for an offline lookup. Branches belong to the agent and
    /// require a separate Git review even when this is the latest run.
    live: Option<HostedObservation>,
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
    let (start, online) = match operation {
        Operation::Start(input) => (Some(input), Some(account().await?)),
        Operation::Refresh => (None, Some(account().await?)),
        Operation::Lookup => (None, None),
    };
    if let Some(input) = &start {
        if !online
            .as_ref()
            .is_some_and(|(_, id)| id.to_string() == input.user_id)
        {
            return Err(account_error());
        }
    }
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
            let mut receipt = Receipt::new(*id, input.snapshot);
            receipt.desktop_request = Some(input.request);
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
    let agent = format!(
        "agents/{}",
        checked_id(&job.receipt.agent_id, "bc-").map_err(|_| unavailable())?
    );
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
        let run = job.run(&api, &path, &id).await.map_err(failed)?;
        Some(HostedObservation {
            latest_run_id,
            agent_branches: review::branches(&run, &job.receipt.repository)
                .into_iter()
                .map(String::from)
                .collect(),
            result: run.result,
        })
    } else {
        None
    };
    let receipt = job.receipt;
    Ok(HostedRun {
        operation_id,
        environment_id: CURSOR_ENVIRONMENT_ID.into(),
        user_id: receipt.user_id.to_string(),
        repository: receipt.repository,
        commit: receipt.commit,
        agent_id: receipt.agent_id,
        run_id: receipt.run_id,
        status: receipt.last_status,
        live,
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
