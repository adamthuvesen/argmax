//! One managed Cloud Agents v1 run per private directory. A lost create
//! response is recovered by reading the client-assigned agent, never by
//! starting a replacement. The desktop adapter and CLI share this receipt.
use std::{
    ffi::OsString,
    fs::{self, File},
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::Path,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{create_request, response_json, RunApi, StatusCode};
use crate::providers::cloud;

pub(crate) mod desktop;
mod review;
mod stream;

pub(super) type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const USAGE: &str = "argmax cursor-cloud start DIR CHECKOUT OWNER/REPO SHA < brief.txt\nargmax cursor-cloud lookup|status|watch|cancel DIR\nargmax cursor-cloud review DIR CHECKOUT BRANCH\nargmax cursor-cloud return DIR CHECKOUT [--create-branch PUSHED_HEAD]";
const UNKNOWN: &str =
    "Creation uncertain. Keep this directory and use status to recover. Do not send another task.";

pub fn try_cli(mut args: impl Iterator<Item = OsString>) -> Option<i32> {
    if args.nth(1)?.to_str()? != "cursor-cloud" {
        return None;
    }
    let args: Vec<_> = args.collect();
    if args.as_slice() == ["--help"] {
        println!("{USAGE}\nStart may incur usage charges and push a new branch. Use a private directory for each run.");
        return Some(0);
    }
    let result = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(Into::into)
        .and_then(|runtime| runtime.block_on(execute(&args)));
    Some(match result {
        Ok(value) => {
            println!("{value}");
            0
        }
        Err(error) => {
            eprintln!("{error}");
            1
        }
    })
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    agent_id: String,
    user_id: u64,
    repository: String,
    commit: String,
    brief_digest: [u8; 32],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    desktop_request: Option<[u8; 32]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    desktop_checkout: Option<desktop::Checkout>,
    run_id: Option<String>,
    last_status: Option<HostedStatus>,
    cursor: Option<String>,
    stream_gap: bool,
    review: Option<review::Pin>,
}

struct Job<'a> {
    directory: &'a Path,
    lock: File,
    receipt: Receipt,
}

impl Job<'_> {
    fn save(&self) -> Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(self.directory)?;
        serde_json::to_writer(&mut temp, &self.receipt)?;
        temp.flush()?;
        temp.as_file().sync_all()?;
        temp.persist(self.directory.join("cursor-run.json"))?;
        self.lock.sync_all()?;
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    agent_id: String,
    status: HostedStatus,
    result: Option<String>,
    git: Option<Value>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HostedStatus {
    Creating,
    Running,
    WaitingForBackgroundWork,
    Finished,
    Error,
    Cancelled,
    Expired,
}

impl HostedStatus {
    fn active(self) -> bool {
        matches!(
            self,
            Self::Creating | Self::Running | Self::WaitingForBackgroundWork
        )
    }
}

fn checked_id<'a>(id: &'a str, prefix: &str) -> Result<&'a str> {
    if !id.starts_with(prefix)
        || id.len() > 128
        || id.len() == prefix.len()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid cloud identifier.".into());
    }
    Ok(id)
}

fn open_receipt(directory: &Path) -> Result<(File, Option<Receipt>)> {
    let metadata = fs::symlink_metadata(directory)?;
    if !metadata.is_dir() || metadata.mode() & 0o077 != 0 {
        return Err("Use a private directory created with mktemp -d.".into());
    }
    let lock = File::open(directory)?;
    lock.try_lock()
        .map_err(|_| "Another command is using this receipt. Stop watching first.")?;
    let path = directory.join("cursor-run.json");
    let saved: Option<Receipt> = if path.try_exists()? {
        let meta = fs::symlink_metadata(&path)?;
        if !meta.is_file() || meta.mode() & 0o077 != 0 || meta.len() > 65536 {
            return Err("Expected a private, regular run receipt.".into());
        }
        Some(serde_json::from_reader(File::open(path)?)?)
    } else {
        None
    };
    Ok((lock, saved))
}

impl RunApi {
    async fn user_id(&self) -> Result<u64> {
        let me: Value = self.read("me").await?;
        me["userId"]
            .as_u64()
            .ok_or_else(|| "A user-scoped Cloud Agents key is required.".into())
    }
}

async fn execute(args: &[OsString]) -> Result<Value> {
    let [command, directory, rest @ ..] = args else {
        return Err(USAGE.into());
    };
    let command = command.to_str().ok_or(USAGE)?;
    let directory = Path::new(directory);
    let local_return = command == "return"
        && (rest.len() == 1 || (rest.len() == 3 && rest[1] == "--create-branch"));
    if !local_return
        && !matches!(
            (command, rest.len()),
            ("start", 3) | ("lookup" | "status" | "watch" | "cancel", 0) | ("review", 2)
        )
    {
        return Err(USAGE.into());
    }
    let (lock, saved) = open_receipt(directory)?;
    if saved.is_none() && command != "start" {
        return Err("No run receipt in this directory.".into());
    }
    if command == "lookup" {
        let receipt = saved.ok_or("No run receipt in this directory.")?;
        checked_id(&receipt.agent_id, "bc-")?;
        if let Some(id) = &receipt.run_id {
            checked_id(id, "run-")?;
        }
        // Only expose the stored identity and state, never a prompt digest,
        // local path digest, stream cursor or purported live observation.
        let pin = receipt.review.as_ref();
        return Ok(json!({
            "provider":"cursor-cloud", "source":"localReceipt", "userId":receipt.user_id,
            "agentId":receipt.agent_id, "runId":receipt.run_id, "repository":receipt.repository,
            "commit":receipt.commit, "status":receipt.last_status, "streamGap":receipt.stream_gap,
            "reviewedBranch":pin.map(|p| &p.branch), "reviewedHead":pin.map(|p| &p.head),
        }));
    }
    // A reviewed Git commit can be recovered even after account access expires.
    // This path never builds an API client or updates the provider receipt.
    if local_return {
        let receipt = saved.ok_or("No reviewed run.")?;
        return Ok(receipt
            .return_local(Path::new(&rest[0]), rest.get(2))
            .await?
            .cli(&receipt, true));
    }

    let api = RunApi::connect()?;
    let user_id = api.user_id().await?;
    let existing = saved.is_some();
    let receipt = match saved {
        Some(receipt) => receipt,
        None => Receipt::prepare(user_id, rest).await?,
    };
    let mut job = Job {
        directory,
        lock,
        receipt,
    };
    if job.receipt.user_id != user_id {
        return Err("This receipt belongs to another user.".into());
    }
    let agent = format!("agents/{}", checked_id(&job.receipt.agent_id, "bc-")?);
    if command == "start" {
        job.start(&api, rest, existing).await?;
    }
    let (latest, id, path) = job.resolve(&api, &agent).await?;
    let stream = if command == "watch" {
        Some(job.watch(&api, &path, &id).await?)
    } else {
        None
    };
    let mut run = job.run(&api, &path, &id).await?;
    if command == "cancel" {
        run = job.cancel(&api, &path, &id, run).await?;
    }
    if command == "review" {
        return Ok(job
            .review(
                &api,
                &agent,
                &run,
                &latest,
                Path::new(&rest[0]),
                rest[1].to_str().ok_or(USAGE)?,
            )
            .await?
            .cli(&job.receipt, false));
    }
    Ok(json!({
        "provider":"cursor-cloud", "userId":user_id, "agentId":job.receipt.agent_id, "runId":id,
        "repository":job.receipt.repository, "commit":job.receipt.commit, "status":run.status,
        "agentUrl":format!("https://cursor.com/agents/{}",job.receipt.agent_id),
        "result":run.result, "stream":stream, "streamGap":job.receipt.stream_gap, "latestRunId":latest,
        "agentBranches":review::branches(&run,&job.receipt.repository),
    }))
}

impl Receipt {
    async fn prepare(user_id: u64, rest: &[OsString]) -> Result<Self> {
        let snapshot = cloud::validate_checkout(rest[0].clone().into()).await?;
        if rest[1] != snapshot.repository.as_str() || rest[2] != snapshot.commit.as_str() {
            return Err("The checkout must match the requested repository and pushed HEAD.".into());
        }
        Ok(Self::new(user_id, snapshot))
    }

    fn new(user_id: u64, snapshot: cloud::CheckoutSnapshot) -> Self {
        Self {
            agent_id: format!("bc-{}", Uuid::new_v4()),
            user_id,
            repository: snapshot.repository,
            commit: snapshot.commit,
            brief_digest: [0; 32],
            desktop_request: None,
            desktop_checkout: None,
            run_id: None,
            last_status: None,
            cursor: None,
            stream_gap: false,
            review: None,
        }
    }
}

impl Job<'_> {
    async fn start(&mut self, api: &RunApi, rest: &[OsString], existing: bool) -> Result<()> {
        let mut brief = String::new();
        std::io::stdin().take(262145).read_to_string(&mut brief)?;

        if brief.trim().is_empty() || brief.len() > 262144 || brief.contains('\0') {
            return Err("Supply a nonempty UTF-8 brief of at most 256 KiB.".into());
        }
        if existing {
            let digest: [u8; 32] = Sha256::digest(brief.as_bytes()).into();
            if digest != self.receipt.brief_digest
                || rest[1] != self.receipt.repository.as_str()
                || rest[2] != self.receipt.commit.as_str()
            {
                return Err("The receipt is already bound to another request.".into());
            }
            return Ok(());
        }

        self.create(api, &brief).await
    }

    async fn create(&mut self, api: &RunApi, brief: &str) -> Result<()> {
        self.receipt.brief_digest = Sha256::digest(brief.as_bytes()).into();
        self.save()?;
        let url = format!("https://github.com/{}", self.receipt.repository);
        let body = create_request(
            &url,
            &self.receipt.commit,
            brief,
            Some(&self.receipt.agent_id),
        );
        let response = api
            .post("agents")?
            .json(&body)
            .send()
            .await
            .map_err(|_| UNKNOWN)?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}. {UNKNOWN}", response.status()).into());
        }
        #[derive(Deserialize)]
        struct Created {
            agent: Value,
            run: Run,
        }
        let created: Created =
            response_json(response, "CLOUD_LAUNCH_DELIVERY_UNKNOWN", UNKNOWN).await?;
        if created.agent["id"] != self.receipt.agent_id
            || created.run.agent_id != self.receipt.agent_id
        {
            return Err(UNKNOWN.into());
        }
        self.receipt.run_id = Some(checked_id(&created.run.id, "run-")?.into());
        self.save()?;
        Ok(())
    }

    async fn cancel(&mut self, api: &RunApi, path: &str, id: &str, run: Run) -> Result<Run> {
        if !run.status.active() {
            return Ok(run);
        }
        let response = api.post(&format!("{path}/cancel"))?.send().await;
        if let Ok(response) = response {
            if !response.status().is_success() && response.status() != StatusCode::CONFLICT {
                return Err(format!(
                    "Cancellation returned HTTP {}. Check status.",
                    response.status()
                )
                .into());
            }
        }
        let run = self.run(api, path, id).await?;
        if run.status.active() {
            return Err("Cancellation unconfirmed. Check status.".into());
        }
        Ok(run)
    }

    async fn resolve(&mut self, api: &RunApi, agent: &str) -> Result<(String, String, String)> {
        let latest = self.agent(api, agent).await?;
        let id = self.run_id(api, agent, &latest).await?;
        let path = format!("{agent}/runs/{id}");
        Ok((latest, id, path))
    }

    async fn run_id(&mut self, api: &RunApi, agent: &str, latest: &str) -> Result<String> {
        if self.receipt.run_id.is_none() {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Runs {
                items: Vec<Run>,
                next_cursor: Option<String>,
            }
            let runs: Runs = api.read(&format!("{agent}/runs?limit=2")).await?;
            let [only] = runs.items.as_slice() else {
                return Err("Cannot identify the initial run unambiguously.".into());
            };
            if runs.next_cursor.is_some()
                || only.id != latest
                || only.agent_id != self.receipt.agent_id
            {
                return Err("Cannot verify the initial run.".into());
            }
            self.receipt.run_id = Some(latest.to_owned());
            self.save()?;
        }

        Ok(checked_id(self.receipt.run_id.as_deref().ok_or(UNKNOWN)?, "run-")?.to_owned())
    }

    async fn agent(&self, api: &RunApi, path: &str) -> Result<String> {
        let agent: Value = api.read(path).await?;
        let repo = &agent["repos"][0];
        if agent["id"] != self.receipt.agent_id
            || agent["env"]["type"] != "cloud"
            || agent["repos"].as_array().map(Vec::len) != Some(1)
            || repo["url"] != format!("https://github.com/{}", self.receipt.repository)
            || repo["startingRef"] != self.receipt.commit
            || !repo["prUrl"].is_null()
            || agent["workOnCurrentBranch"] != false
            || agent["autoCreatePR"] != false
        {
            return Err("Agent identity, environment or requested revision mismatch.".into());
        }
        Ok(checked_id(agent["latestRunId"].as_str().ok_or(UNKNOWN)?, "run-")?.to_owned())
    }

    async fn run(&mut self, api: &RunApi, path: &str, id: &str) -> Result<Run> {
        let run: Run = api.read(path).await?;
        if run.agent_id != self.receipt.agent_id || run.id != id {
            return Err("Run identity mismatch.".into());
        }
        if self.receipt.last_status != Some(run.status) {
            self.receipt.last_status = Some(run.status);
            self.save()?;
        }
        Ok(run)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        http_client,
        tests::{fake_server, response},
        LAUNCH_TIMEOUT,
    };
    use super::*;

    #[tokio::test]
    async fn recovery_pins_one_run_and_resumes_only_complete_events() {
        let listing = r#"{"items":[{"id":"run-one","agentId":"bc-one","status":"RUNNING"}]}"#;
        let stream = "event: status\ndata: {\"runId\":\"run-one\",\"status\":\"RUNNING\"}\n\nid: opaque:7\nevent: tool_call\ndata: {\"args\":\"private\"}\n\nid: partial\n";
        let (base, requests, server) = fake_server(vec![
            response("200 OK", listing),
            response("200 OK", stream).replace("application/json", "text/event-stream"),
            response("410 Gone", "{}"),
        ])
        .await;
        let api = RunApi {
            client: http_client(LAUNCH_TIMEOUT).unwrap(),
            base,
            key: "fixture".into(),
        };
        let dir = tempfile::tempdir().unwrap();
        let open = |receipt| Job {
            directory: dir.path(),
            lock: File::open(dir.path()).unwrap(),
            receipt,
        };
        let mut job = open(Receipt {
            agent_id: "bc-one".into(),
            user_id: 42,
            repository: "fixture/hosted".into(),
            commit: "a".repeat(40),
            brief_digest: [0; 32],
            desktop_request: None,
            desktop_checkout: None,
            run_id: None,
            cursor: None,
            last_status: None,
            stream_gap: false,
            review: None,
        });
        let path = "agents/bc-one/runs/run-one";
        job.run_id(&api, "agents/bc-one", "run-one").await.unwrap();
        job.watch(&api, path, "run-one").await.unwrap();
        drop(job);
        let data = fs::read_to_string(dir.path().join("cursor-run.json")).unwrap();
        assert!(!data.contains("private"));
        let mut resumed = open(serde_json::from_str(&data).unwrap());
        assert_eq!(
            resumed
                .run_id(&api, "agents/bc-one", "run-two")
                .await
                .unwrap(),
            "run-one"
        );
        resumed.watch(&api, path, "run-one").await.unwrap();
        assert!(resumed.receipt.stream_gap);
        server.await.unwrap();
        let requests = requests.lock().await;
        assert!(requests
            .iter()
            .all(|request| request.request_line.starts_with("GET ")));
        assert_eq!(requests[2].headers["last-event-id"], "opaque:7");
    }
}
