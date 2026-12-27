//! Claude has no documented lookup by client request ID. Commit an uncertain
//! receipt before spawning, then replace only that entry with the session ID.
use super::*;
use argmax_store::remote_operations::{admit_launch, latest_launch, save_outcome};
use rusqlite::Connection;
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeReceipt {
    repository: String,
    branch: String,
    commit: String,
    url: Option<String>,
}

fn invalid() -> ArgmaxError {
    ArgmaxError::service(
        "CLOUD_RECEIPT_INVALID",
        "Cannot verify the saved Claude task. Check claude.ai/code before starting another task.",
    )
}

pub(super) fn changed() -> ArgmaxError {
    ArgmaxError::service(
        "CLOUD_RECEIPT_CHANGED",
        "The Claude account, checkout or last task changed. Reopen this dialog to check it.",
    )
}

fn digest(bytes: &[u8]) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    URL_SAFE_NO_PAD.encode(Sha256::digest(bytes))
}

fn scope(status: &str, source: &CloudSource, path: &std::path::Path) -> ArgmaxResult<String> {
    let auth: serde_json::Value = serde_json::from_str(status).unwrap_or_default();
    let identity = auth["email"]
        .as_str()
        .zip(auth["orgId"].as_str())
        .filter(|(email, org)| {
            auth["loggedIn"] == true
                && auth["authMethod"] == "claude.ai"
                && auth["apiProvider"] == "firstParty"
                && !email.trim().is_empty()
                && !org.trim().is_empty()
        })
        .ok_or_else(|| {
            ArgmaxError::service(
                "CLOUD_ACCOUNT_UNAVAILABLE",
                "Sign in to Claude Code with the account used for this task, then try again.",
            )
        })?;
    let checkout = path.canonicalize().map_err(|_| changed())?;
    let key = serde_json::json!([
        identity,
        source.launch_key(),
        digest(checkout.as_os_str().as_encoded_bytes())
    ]);
    Ok(format!("claude:{}", digest(key.to_string().as_bytes())))
}

pub(super) async fn client(
    binary: &str,
    source: &CloudSource,
    path: &std::path::Path,
) -> ArgmaxResult<String> {
    let status = claude_cloud::account_status(binary).await;
    scope(&status, source, path)
}

pub(super) struct Latest {
    pub guard: String,
    pub receipt: Option<ClaudeReceipt>,
    next: String,
}

pub(super) fn latest(db: &Connection, client: &str) -> ArgmaxResult<Latest> {
    let (number, run, receipt) = match latest_launch(db, client)? {
        None => (0, String::new(), None),
        Some((operation, run, json)) => {
            let value: ClaudeReceipt = serde_json::from_str(&json).map_err(|_| invalid())?;
            if value.url.as_deref().is_some_and(|url| {
                !url.strip_prefix("https://claude.ai/code/")
                    .is_some_and(claude_cloud::valid_cloud_session_id)
            }) {
                return Err(invalid());
            }
            (
                operation.parse::<u64>().map_err(|_| invalid())?,
                run,
                Some(value),
            )
        }
    };
    let next = number.checked_add(1).ok_or_else(invalid)?;
    // Learning the session link also invalidates a preview opened while
    // delivery was uncertain, even when the sequence number did not change.
    let complete = receipt.as_ref().is_some_and(|r| r.url.is_some());
    Ok(Latest {
        guard: digest(format!("{client}:{next}:{run}:{complete}").as_bytes()),
        receipt,
        next: format!("{next:020}"),
    })
}

pub(super) struct Claim {
    client: String,
    operation: String,
    receipt: ClaudeReceipt,
}

impl Claim {
    pub fn admit(db: &Connection, client: String, input: &CloudLaunchInput) -> ArgmaxResult<Self> {
        let current = latest(db, &client)?;
        if Some(&current.guard) != input.claude_guard.as_ref() {
            return Err(changed());
        }
        let receipt = ClaudeReceipt {
            repository: input.repository.clone(),
            branch: input.branch.clone(),
            commit: input.commit.clone(),
            url: None,
        };
        let request = digest(&serde_json::to_vec(input).map_err(|_| invalid())?);
        if !admit_launch(
            db,
            &client,
            &current.next,
            &request,
            &Uuid::new_v4().to_string(),
            &serde_json::to_string(&receipt).map_err(|_| invalid())?,
        )? {
            return Err(changed());
        }
        Ok(Self {
            client,
            operation: current.next,
            receipt,
        })
    }

    pub fn complete(mut self, db: &Connection, url: &str) -> ArgmaxResult<()> {
        self.receipt.url = Some(url.to_string());
        save_outcome(
            db,
            &self.client,
            &self.operation,
            &serde_json::to_string(&self.receipt).map_err(|_| invalid())?,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use argmax_store::database::Database;

    #[test]
    fn offline_recovery_is_scoped_and_stale_windows_cannot_start_again() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("profile.db");
        let account = r#"{"loggedIn":true,"email":"test@example.com","orgId":"one","apiProvider":"firstParty","authMethod":"claude.ai"}"#;
        let source = CloudSource::Project("p".into());
        let client = scope(account, &source, dir.path()).unwrap();
        let db = Database::open(&db_path).unwrap();
        let mut input = super::super::tests::input();
        input.session_id = None;
        input.project_id = Some("p".into());
        input.claude_guard = Some(latest(&db.connection(), &client).unwrap().guard);
        let claim = Claim::admit(&db.connection(), client.clone(), &input).unwrap();
        drop(db);
        let db = Database::open(&db_path).unwrap();
        let pending = latest(&db.read_connection(), &client).unwrap();
        let receipt = pending.receipt.unwrap();
        assert_eq!(receipt.commit, input.commit);
        assert!(receipt.url.is_none());
        assert!(Claim::admit(&db.connection(), client.clone(), &input).is_err());
        let other = tempfile::tempdir().unwrap();
        assert!(scope("{}", &source, dir.path()).is_err());
        for key in [
            scope(&account.replace("one", "two"), &source, dir.path()).unwrap(),
            scope(&account.replace("test@", "another@"), &source, dir.path()).unwrap(),
            scope(account, &CloudSource::Session("p".into()), dir.path()).unwrap(),
            scope(account, &source, other.path()).unwrap(),
        ] {
            assert!(latest(&db.read_connection(), &key)
                .unwrap()
                .receipt
                .is_none());
            assert!(Claim::admit(&db.connection(), key, &input).is_err());
        }
        let url = "https://claude.ai/code/session_complete";
        claim.complete(&db.connection(), url).unwrap();
        drop(db);
        let db = Database::open(&db_path).unwrap();
        let saved = latest(&db.read_connection(), &client).unwrap();
        assert_eq!(saved.receipt.unwrap().url.as_deref(), Some(url));
        assert!(Claim::admit(&db.connection(), client.clone(), &input).is_err());
        input.claude_guard = Some(pending.guard);
        assert!(Claim::admit(&db.connection(), client.clone(), &input).is_err());
        input.claude_guard = Some(saved.guard);
        Claim::admit(&db.connection(), client.clone(), &input).unwrap();
        assert!(latest(&db.connection(), &client)
            .unwrap()
            .receipt
            .unwrap()
            .url
            .is_none());
    }
}
