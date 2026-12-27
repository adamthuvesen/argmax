// CheckService runs workspace check commands under a wall-clock cap with
// output capture, sensitive-env filtering, per-workspace cancellation, and
// process-group SIGTERM/SIGKILL escalation.

use argmax_store::sync::LockOrRecover;
use std::{
    collections::{HashMap, VecDeque},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use regex::Regex;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::oneshot,
    time,
};
use uuid::Uuid;

use crate::approvals::dangerous_action_policy::{classify_command_risk, CommandRiskLevel};
use crate::git::ops::checkout_write_lock;
use crate::util::process_control::terminate_process_group_with_escalation;
use crate::workspaces::lifecycle::WorkspaceLifecycle;
use argmax_contracts::error::{ArgmaxError, ArgmaxResult};
use argmax_process::login_shell;
use argmax_store::checks::{
    persist_check, update_check, CheckRun, PersistCheckInput, UpdateCheckInput,
};
use argmax_store::database::Database;
use argmax_store::time::now_iso;
use argmax_store::workspaces::find_workspace_by_id;

/// Hard wall-clock cap. Matches `CHECK_DEFAULT_TIMEOUT_MS` in the TS.
pub const DEFAULT_TIMEOUT_MS: u64 = 5 * 60 * 1000;

/// Cap on accumulated stdout+stderr text. summarize_output only persists
/// the last 8 lines anyway; the tail drops oldest chunks once exceeded.
const OUTPUT_TAIL_BYTES: usize = 64 * 1024;

/// How long a finished command's output pipes may take to reach EOF.
const OUTPUT_DRAIN_GRACE: Duration = Duration::from_secs(2);

#[derive(Debug, Clone)]
pub struct RunWorkspaceCheckInput {
    pub workspace_id: String,
    pub command: String,
    pub timeout_ms: Option<u64>,
}

/// Callback shape that lets callers observe streaming check output.
pub type OutputSink = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Default)]
struct CancelRegistry {
    workspaces: HashMap<String, Vec<CancelEntry>>,
}

struct CancelEntry {
    check_id: String,
    sender: Option<oneshot::Sender<()>>,
}

impl CancelRegistry {
    fn register(&mut self, workspace_id: &str, check_id: &str, sender: oneshot::Sender<()>) {
        self.workspaces
            .entry(workspace_id.to_string())
            .or_default()
            .push(CancelEntry {
                check_id: check_id.to_string(),
                sender: Some(sender),
            });
    }

    fn unregister(&mut self, workspace_id: &str, check_id: &str) {
        let mut remove_bucket = false;
        if let Some(bucket) = self.workspaces.get_mut(workspace_id) {
            bucket.retain(|entry| entry.check_id != check_id);
            remove_bucket = bucket.is_empty();
        }
        if remove_bucket {
            self.workspaces.remove(workspace_id);
        }
    }

    fn cancel_all(&mut self, workspace_id: &str) {
        if let Some(bucket) = self.workspaces.get_mut(workspace_id) {
            for entry in bucket {
                if let Some(sender) = entry.sender.take() {
                    let _ = sender.send(());
                }
            }
        }
    }

    fn pending_count(&self, workspace_id: &str) -> usize {
        self.workspaces.get(workspace_id).map_or(0, Vec::len)
    }
}

pub struct CheckService {
    database: Arc<Database>,
    cancel_registry: Mutex<CancelRegistry>,
    lifecycle: Arc<WorkspaceLifecycle>,
}

impl CheckService {
    pub fn new(database: Arc<Database>) -> Arc<Self> {
        Self::with_lifecycle(database, WorkspaceLifecycle::new())
    }

    pub fn with_lifecycle(
        database: Arc<Database>,
        lifecycle: Arc<WorkspaceLifecycle>,
    ) -> Arc<Self> {
        Arc::new(Self {
            database,
            cancel_registry: Mutex::new(CancelRegistry::default()),
            lifecycle,
        })
    }

    pub fn cancel_workspace_checks(&self, workspace_id: &str) {
        let mut registry = self.cancel_registry.lock_or_recover("cancel registry");
        registry.cancel_all(workspace_id);
    }

    pub async fn cancel_workspace_checks_and_wait(
        &self,
        workspace_id: &str,
        bound: Duration,
    ) -> bool {
        self.cancel_workspace_checks(workspace_id);
        tokio::time::timeout(bound, async {
            loop {
                if self.pending_cancel_count(workspace_id) == 0 {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .is_ok()
    }

    fn pending_cancel_count(&self, workspace_id: &str) -> usize {
        self.cancel_registry
            .lock()
            .expect("cancel registry poisoned")
            .pending_count(workspace_id)
    }

    pub fn has_running_workspace_check(&self, workspace_id: &str) -> bool {
        self.pending_cancel_count(workspace_id) > 0
    }

    pub async fn run_workspace_check(
        self: &Arc<Self>,
        input: RunWorkspaceCheckInput,
        on_output: Option<OutputSink>,
    ) -> ArgmaxResult<CheckRun> {
        // Reject obviously-destructive shell shapes BEFORE persisting or
        // spawning. `sh -c` interprets the full command string, so
        // without this gate a check like `rm -rf $HOME` runs
        // unconditionally. `medium` risk (npm install, git push) is
        // legitimate in CI scripts.
        let risk = classify_command_risk(&input.command);
        if matches!(risk.risk_level, CommandRiskLevel::High) {
            return Err(ArgmaxError::service(
                "CHECK_COMMAND_REFUSED",
                format!("Check command refused: {}", risk.reason),
            ));
        }

        let workspace = {
            let conn = self.database.connection();
            find_workspace_by_id(&conn, &input.workspace_id)?
        };
        if matches!(
            workspace.state.as_str(),
            "archiving" | "archive-failed" | "archived"
        ) {
            return Err(ArgmaxError::service(
                "WORKSPACE_ARCHIVING",
                "Workspace archive is in progress; no new check can be started.",
            ));
        }
        let checkout_lock = checkout_write_lock(std::path::Path::new(&workspace.path)).await?;
        let checkout_guard = checkout_lock.lock().await;
        let admission = self.lifecycle.admit(&workspace.id)?;
        let check = {
            let conn = self.database.connection();
            persist_check(
                &conn,
                &PersistCheckInput {
                    id: Uuid::new_v4().to_string(),
                    workspace_id: workspace.id.clone(),
                    command: input.command.clone(),
                    status: "running".to_string(),
                    started_at: None,
                },
            )?
        };

        let timeout = Duration::from_millis(input.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS));

        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        {
            let mut registry = self.cancel_registry.lock_or_recover("cancel registry");
            registry.register(&workspace.id, &check.id, cancel_tx);
        }

        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg(&input.command)
            .current_dir(&workspace.path)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .stdin(Stdio::null())
            .env_clear();
        for (key, value) in filtered_env() {
            command.env(key, value);
        }
        // Setup commands and replayed git hooks call the tools the user's own
        // terminal finds; launched from Finder, Argmax's PATH is launchd's
        // stripped one. Same hydration git's children get.
        #[cfg(unix)]
        command.env("PATH", login_shell::path());
        // detach so we can SIGTERM/SIGKILL the entire process group;
        // tokio doesn't expose process-group control directly so we use
        // the std Command extension below.
        #[cfg(unix)]
        {
            command.process_group(0);
        }
        command.kill_on_drop(true);

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                self.cancel_registry
                    .lock_or_recover("cancel registry")
                    .unregister(&workspace.id, &check.id);
                return Err(ArgmaxError::service(
                    "CHECK_SPAWN_FAILED",
                    format!("failed to spawn check: {error}"),
                ));
            }
        };
        drop(checkout_guard);
        // The check is now registered with a live child. Archive can cancel
        // it through the registry without racing a late spawn.
        drop(admission);
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let output = Arc::new(Mutex::new(OutputTail::default()));

        let stdout_task = stdout.map(|stream| {
            tokio::spawn(read_stream(
                BufReader::new(stream),
                output.clone(),
                on_output.clone(),
            ))
        });
        let stderr_task = stderr.map(|stream| {
            tokio::spawn(read_stream(
                BufReader::new(stream),
                output.clone(),
                on_output.clone(),
            ))
        });

        let mut timed_out = false;
        let mut aborted = false;
        let exit_code: i32;

        tokio::select! {
            wait = child.wait() => {
                exit_code = wait
                    .ok()
                    .and_then(|status| status.code())
                    .unwrap_or(1);
            }
            _ = time::sleep(timeout) => {
                timed_out = true;
                let _ = terminate_process_group_with_escalation(&mut child).await;
                exit_code = child.wait().await.ok().and_then(|status| status.code()).unwrap_or(1);
            }
            _ = cancel_rx => {
                aborted = true;
                let _ = terminate_process_group_with_escalation(&mut child).await;
                exit_code = child.wait().await.ok().and_then(|status| status.code()).unwrap_or(1);
            }
        }

        {
            let mut registry = self.cancel_registry.lock_or_recover("cancel registry");
            registry.unregister(&workspace.id, &check.id);
        }

        // The command is done, but a process it left running still holds the
        // pipes, so EOF may never come. Take what is already written, then
        // settle; the readers keep draining so that process can go on writing.
        let _ = time::timeout(OUTPUT_DRAIN_GRACE, async {
            for task in [stdout_task, stderr_task].into_iter().flatten() {
                let _ = task.await;
            }
        })
        .await;

        let (status, summary_prefix) = if timed_out {
            ("cancelled", "[timed-out] ")
        } else if aborted {
            ("cancelled", "[cancelled] ")
        } else if exit_code == 0 {
            ("passed", "")
        } else {
            ("failed", "")
        };

        let tail = output.lock_or_recover("output").take();
        let summary = format!("{summary_prefix}{}", summarize_output(&tail));

        let conn = self.database.connection();
        update_check(
            &conn,
            &check.id,
            &UpdateCheckInput {
                status: status.to_string(),
                exit_code: Some(exit_code as i64),
                summary: Some(summary),
                completed_at: Some(now_iso()),
            },
        )
    }
}

#[derive(Default)]
struct OutputTail {
    chunks: VecDeque<String>,
    bytes: usize,
}

impl OutputTail {
    fn push(&mut self, chunk: String) {
        self.bytes += chunk.len();
        self.chunks.push_back(chunk);
        while self.bytes > OUTPUT_TAIL_BYTES && self.chunks.len() > 1 {
            let dropped = self.chunks.pop_front().expect("tail chunk exists");
            self.bytes -= dropped.len();
        }
        if self.bytes > OUTPUT_TAIL_BYTES && self.chunks.len() == 1 {
            let only = self.chunks.pop_front().expect("tail chunk exists");
            let start = only.len().saturating_sub(OUTPUT_TAIL_BYTES);
            // Slice on a char boundary so we never split a multibyte
            // sequence. Walk forward until we land on one.
            let mut byte_idx = start;
            while !only.is_char_boundary(byte_idx) && byte_idx < only.len() {
                byte_idx += 1;
            }
            let tail = only[byte_idx..].to_string();
            self.bytes = tail.len();
            self.chunks.push_back(tail);
        }
    }

    fn take(&mut self) -> String {
        let combined = std::mem::take(&mut self.chunks)
            .into_iter()
            .collect::<String>();
        self.bytes = 0;
        combined
    }
}

async fn read_stream<R>(
    mut reader: BufReader<R>,
    tail: Arc<Mutex<OutputTail>>,
    sink: Option<OutputSink>,
) where
    R: tokio::io::AsyncRead + Unpin,
{
    // Bytes, not `read_line`: that errors on output that is not UTF-8, and
    // returning here closes the pipe under a command that is still writing.
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer).await {
            Ok(0) => return,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buffer).into_owned();
                if let Some(sink) = sink.as_ref() {
                    sink(&line);
                }
                let mut guard = tail.lock_or_recover("output");
                guard.push(line);
            }
            Err(error) => {
                // A read error is not EOF: log it so a broken pipe / unreadable
                // stream isn't mistaken for clean check completion.
                tracing::warn!(?error, "check output stream read error; stopping capture");
                return;
            }
        }
    }
}

fn summarize_output(output: &str) -> String {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return "No output.".to_string();
    }
    let lines: Vec<&str> = trimmed
        .split(['\n', '\r'])
        .filter(|line| !line.is_empty())
        .collect();
    let start = lines.len().saturating_sub(8);
    lines[start..].join("\n")
}

/// Default-deny sensitive env vars by name pattern, not allowlist — check
/// commands legitimately need access to PYTHONPATH, GOPATH, npm_config_*, etc.
/// Spawned check commands are user-authored, so this only guards against an
/// accidental credential leak into a command's environment, not a hostile one.
fn filtered_env() -> Vec<(String, String)> {
    let patterns: Vec<Regex> = vec![
        Regex::new(r"(?i)(^|_)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|APIKEY)$").unwrap(),
        Regex::new(r"(?i)^AWS_").unwrap(),
        Regex::new(r"(?i)^AZURE_").unwrap(),
        Regex::new(r"(?i)^GOOGLE_").unwrap(),
        Regex::new(r"(?i)^GCP_").unwrap(),
        Regex::new(r"(?i)^OPENAI_").unwrap(),
        Regex::new(r"(?i)^ANTHROPIC_").unwrap(),
        // Connection strings embed credentials (user:pass@host). Anchor the
        // suffix like the KEY/TOKEN pattern so plain words (e.g. CURL) aren't
        // over-matched: DATABASE_URL, SUPABASE_URL, POSTGRES_URL, *_URI,
        // *_DSN, *_CONNECTION_STRING all drop.
        Regex::new(r"(?i)(^|_)(URL|URI|DSN|CONNECTION_STRING)$").unwrap(),
    ];
    std::env::vars()
        .filter(|(key, _)| !patterns.iter().any(|p| p.is_match(key)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use argmax_store::projects::{persist_project, PersistProjectInput, ProjectSettings};
    use argmax_store::workspaces::{persist_workspace, PersistWorkspaceInput};
    use tempfile::TempDir;

    fn setup() -> (Arc<Database>, String, TempDir, TempDir) {
        let db_dir = TempDir::new().unwrap();
        let cwd_dir = TempDir::new().unwrap();
        let database = Arc::new(Database::open(db_dir.path().join("argmax.sqlite")).unwrap());
        {
            let conn = database.connection();
            persist_project(
                &conn,
                &PersistProjectInput {
                    id: "p1".to_string(),
                    name: "fixture".to_string(),
                    repo_path: cwd_dir.path().to_string_lossy().into_owned(),
                    default_branch: Some("main".to_string()),
                    current_branch: "main".to_string(),
                    settings: ProjectSettings {
                        merge_cleanup: Default::default(),
                        worktree_location: cwd_dir
                            .path()
                            .join(".worktrees")
                            .to_string_lossy()
                            .into_owned(),
                        setup_command: String::new(),
                        check_commands: Vec::new(),
                    },
                },
            )
            .unwrap();
            persist_workspace(
                &conn,
                &PersistWorkspaceInput {
                    id: "w1".to_string(),
                    project_id: "p1".to_string(),
                    task_label: "checks-test".to_string(),
                    branch: "main".to_string(),
                    base_ref: "main".to_string(),
                    path: cwd_dir.path().to_string_lossy().into_owned(),
                    state: "created".to_string(),
                    shared_workspace: true,
                    kind: "git".to_string(),
                    dirty: false,
                    changed_files: 0,
                },
            )
            .unwrap();
        }
        (database, "w1".to_string(), db_dir, cwd_dir)
    }

    #[tokio::test]
    async fn passing_command_records_passed() {
        let (database, workspace_id, _db, _cwd) = setup();
        let svc = CheckService::new(database);
        let result = svc
            .run_workspace_check(
                RunWorkspaceCheckInput {
                    workspace_id,
                    command: "echo ok".to_string(),
                    timeout_ms: Some(5_000),
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "passed");
        assert_eq!(result.exit_code, Some(0));
        assert!(result.completed_at.is_some());
        assert_eq!(svc.pending_cancel_count("w1"), 0);
    }

    /// A setup command or replayed git hook calls `yarn`, `lefthook` and
    /// friends; under launchd's stripped PATH it would exit 127.
    #[cfg(unix)]
    #[tokio::test]
    async fn checks_run_with_the_hydrated_path() {
        let (database, workspace_id, _db, cwd) = setup();
        let svc = CheckService::new(database);
        svc.run_workspace_check(
            RunWorkspaceCheckInput {
                workspace_id,
                command: "printf '%s' \"$PATH\" > check-path.txt".to_string(),
                timeout_ms: Some(5_000),
            },
            None,
        )
        .await
        .unwrap();
        let check_path =
            std::fs::read_to_string(cwd.path().join("check-path.txt")).expect("recorded PATH");
        assert_eq!(check_path, login_shell::path());
    }

    #[tokio::test]
    async fn failing_command_records_failed_with_exit_code() {
        let (database, workspace_id, _db, _cwd) = setup();
        let svc = CheckService::new(database);
        let result = svc
            .run_workspace_check(
                RunWorkspaceCheckInput {
                    workspace_id,
                    command: "exit 7".to_string(),
                    timeout_ms: Some(5_000),
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "failed");
        assert_eq!(result.exit_code, Some(7));
    }

    #[tokio::test]
    async fn high_risk_command_refused_without_persisting() {
        let (database, workspace_id, _db, _cwd) = setup();
        let svc = CheckService::new(database.clone());
        let err = svc
            .run_workspace_check(
                RunWorkspaceCheckInput {
                    workspace_id,
                    command: "rm -rf /".to_string(),
                    timeout_ms: Some(5_000),
                },
                None,
            )
            .await
            .expect_err("expected refusal");
        assert!(err.to_string().contains("Check command refused"));
    }

    #[tokio::test]
    async fn timeout_records_cancelled_with_timeout_prefix() {
        let (database, workspace_id, _db, _cwd) = setup();
        let svc = CheckService::new(database);
        let result = svc
            .run_workspace_check(
                RunWorkspaceCheckInput {
                    workspace_id,
                    command: "sleep 10".to_string(),
                    timeout_ms: Some(200),
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "cancelled");
        assert!(result
            .summary
            .as_deref()
            .unwrap_or("")
            .starts_with("[timed-out] "));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn timeout_kills_check_process_group_descendants() {
        let (database, workspace_id, _db, cwd) = setup();
        let pid_path = cwd.path().join("child.pid");
        let command = format!(
            "sh -c 'trap \"\" TERM; echo $$ > \"{}\"; sleep 60' & wait",
            pid_path.display()
        );
        let svc = CheckService::new(database);
        let result = svc
            .run_workspace_check(
                RunWorkspaceCheckInput {
                    workspace_id,
                    command,
                    timeout_ms: Some(250),
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "cancelled");

        let pid = std::fs::read_to_string(&pid_path)
            .expect("child pid written")
            .trim()
            .to_string();
        for _ in 0..20 {
            if !pid_is_alive(&pid) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("check descendant process {pid} survived timeout cancellation");
    }

    /// The command must survive its own Latin-1 output: closing the pipe on the
    /// first undecodable byte kills it with SIGPIPE and fails a passing check.
    #[cfg(unix)]
    #[tokio::test]
    async fn output_that_is_not_utf8_does_not_fail_the_check() {
        let (database, workspace_id, _db, _cwd) = setup();
        let svc = CheckService::new(database);
        let result = svc
            .run_workspace_check(
                RunWorkspaceCheckInput {
                    workspace_id,
                    command: "printf 'caf\\351\\n'; sleep 0.3; /bin/echo done".to_string(),
                    timeout_ms: Some(5_000),
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "passed");
        assert_eq!(result.summary.as_deref(), Some("caf\u{fffd}\ndone"));
    }

    /// A process the command leaves behind inherits its stdout, so the pipe
    /// stays open long after the command itself has finished.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_background_process_holding_stdout_does_not_keep_the_check_running() {
        let (database, workspace_id, _db, cwd) = setup();
        let svc = CheckService::new(database);
        let run = svc.run_workspace_check(
            RunWorkspaceCheckInput {
                workspace_id,
                command: "sleep 20 & echo $! > server.pid; echo started".to_string(),
                timeout_ms: Some(1_000),
            },
            None,
        );
        let result = tokio::time::timeout(Duration::from_secs(8), run).await;
        let pid = std::fs::read_to_string(cwd.path().join("server.pid")).expect("server pid");
        let survived = pid_is_alive(pid.trim());
        let _ = std::process::Command::new("kill").arg(pid.trim()).status();

        let result = result.expect("check settled").expect("check ran");
        assert_eq!(result.status, "passed");
        assert_eq!(result.summary.as_deref(), Some("started"));
        assert!(survived, "the process the command started was killed");
    }

    #[tokio::test]
    async fn cancel_workspace_checks_aborts_in_flight_run() {
        let (database, workspace_id, _db, _cwd) = setup();
        let svc = CheckService::new(database);
        let svc_for_cancel = svc.clone();
        let workspace_clone = workspace_id.clone();
        let canceller = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            svc_for_cancel.cancel_workspace_checks(&workspace_clone);
        });
        let result = svc
            .run_workspace_check(
                RunWorkspaceCheckInput {
                    workspace_id,
                    command: "sleep 10".to_string(),
                    timeout_ms: Some(10_000),
                },
                None,
            )
            .await
            .unwrap();
        let _ = canceller.await;
        assert_eq!(result.status, "cancelled");
        assert!(result
            .summary
            .as_deref()
            .unwrap_or("")
            .starts_with("[cancelled] "));
        assert_eq!(svc.pending_cancel_count("w1"), 0);
    }

    #[test]
    fn summarize_output_returns_no_output_on_empty() {
        assert_eq!(summarize_output(""), "No output.");
        assert_eq!(summarize_output("   "), "No output.");
    }

    #[test]
    fn summarize_output_keeps_last_eight_lines() {
        let body = (1..=12)
            .map(|i| format!("line {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let summary = summarize_output(&body);
        let lines: Vec<&str> = summary.split('\n').collect();
        assert_eq!(lines.len(), 8);
        assert_eq!(lines.first().unwrap(), &"line 5");
        assert_eq!(lines.last().unwrap(), &"line 12");
    }

    #[test]
    fn output_tail_keeps_recent_chunks_under_byte_cap() {
        let mut tail = OutputTail::default();
        tail.push("old".repeat(40_000));
        tail.push("new".repeat(24_000));

        let output = tail.take();

        assert!(!output.contains("oldoldold"));
        assert!(output.contains("newnewnew"));
        assert!(output.len() <= OUTPUT_TAIL_BYTES);
    }

    #[test]
    fn filtered_env_drops_sensitive_keys() {
        std::env::set_var("ARGMAX_TEST_SECRET", "shh");
        std::env::set_var("ARGMAX_TEST_API_KEY", "x");
        // Connection strings embed user:pass@host — must be dropped.
        std::env::set_var("ARGMAX_TEST_POSTGRES_URL", "postgres://u:p@h/db");
        std::env::set_var("ARGMAX_TEST_SERVICE_URI", "mongodb://u:p@h");
        std::env::set_var("PATH_PASSTHROUGH", "/usr/bin");
        // The suffix anchor must not over-match plain words like CURL.
        std::env::set_var("ARGMAX_TEST_CURL", "ok");
        let env = filtered_env();
        let keys: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
        assert!(!keys.contains(&"ARGMAX_TEST_SECRET"));
        assert!(!keys.contains(&"ARGMAX_TEST_API_KEY"));
        assert!(!keys.contains(&"ARGMAX_TEST_POSTGRES_URL"));
        assert!(!keys.contains(&"ARGMAX_TEST_SERVICE_URI"));
        assert!(keys.contains(&"PATH_PASSTHROUGH"));
        assert!(keys.contains(&"ARGMAX_TEST_CURL"));
        std::env::remove_var("ARGMAX_TEST_SECRET");
        std::env::remove_var("ARGMAX_TEST_API_KEY");
        std::env::remove_var("ARGMAX_TEST_POSTGRES_URL");
        std::env::remove_var("ARGMAX_TEST_SERVICE_URI");
        std::env::remove_var("PATH_PASSTHROUGH");
        std::env::remove_var("ARGMAX_TEST_CURL");
    }

    #[cfg(unix)]
    fn pid_is_alive(pid: &str) -> bool {
        let Ok(raw_pid) = pid.parse::<i32>() else {
            return false;
        };
        nix::sys::signal::kill(nix::unistd::Pid::from_raw(raw_pid), None).is_ok()
    }
}
