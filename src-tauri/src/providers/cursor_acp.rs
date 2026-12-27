//! Warm-process Cursor launches over ACP (`cursor-agent acp`).
//!
//! One-shot `cursor-agent agent -p` pays ~5.5 s of client-side startup before
//! the API turn begins — on the first turn AND on every `--resume` follow-up.
//! This runtime keeps one `cursor-agent acp` process warm per workspace and
//! runs each Argmax turn as an ACP prompt on it: measured session creation on
//! a warm process is ~1.2–1.4 s, and follow-ups skip process boot entirely.
//!
//! The ACP update stream is translated into the same cursor stream-json lines
//! the normalizer already parses (`system/init`, cumulative `assistant` text,
//! `thinking` deltas, `tool_call` rows, `result/success`), so everything
//! downstream — flush queue, normalizer, chat cards, the
//! `complete_cursor_turn_after_result` turn lifecycle — is unchanged.
//!
//! Scope and trade-offs (see docs/providers.md):
//! - Every Cursor model routes here. A launch takes the one variant Cursor
//!   advertises for the requested model's family; a family it does not
//!   advertise is an error, never a silent switch to another model.
//! - Cursor's ACP stream never reports token usage, so ACP turns record no
//!   usage/cost row.
//! - The warm process is shared per workspace, so the per-session Argmax
//!   credential cannot ride in its environment. It rides in the `mcpServers`
//!   entry of `session/new` / `session/load` instead, which ACP scopes to the
//!   session being created or loaded.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex,
};
use std::time::Duration;

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::acp::{
    AcpClient, AcpPermissionDecision, AcpPermissionHandler, AcpPermissionRequest,
    AcpQuestionHandler, AcpQuestionRequest,
};
use super::adapters::cursor_fast_mode;
use super::model_catalogue::catalogue_model;
use super::normalizer::todo::is_todo_tool;
use super::normalizer::ProviderOutputStream;
use super::runtime::{
    BoxFuture, EventCallback, ProviderRuntimeEvent, ProviderRuntimeEventType, ProviderRuntimeHandle,
};
use super::subagent_trace::cursor_project_slug;
use super::unified_diff::{unified_diff, DEFAULT_CONTEXT};
use super::{mcp_injection, prompt_gate::PromptGate, ProviderLaunchInput};
use crate::approvals::service::ApprovalService;
use crate::questions::service::{typed_answer_text, QuestionService};
use crate::session_control::SessionLaunchProcessConfig;
#[cfg(test)]
use crate::session_control::SESSION_LAUNCH_TOKEN_ENV;
use argmax_contracts::error::{ArgmaxError, ArgmaxResult};
#[cfg(test)]
use argmax_contracts::validation::AgentMode;
use argmax_contracts::validation::{PermissionMode, ProviderId, ReasoningEffort};
use argmax_process::environment::build_provider_environment;
use argmax_store::sync::LockOrRecover;
use argmax_store::time::now_iso;

/// How long `terminate` waits for a cancelled prompt to resolve before giving
/// up. The warm process is never killed on turn termination.
const CANCEL_WAIT: Duration = Duration::from_secs(5);

/// One write's diff ceiling, the same one measured diffs use. A diff larger
/// than this is a file rewrite, where the payload cost is real and the row is
/// better off reporting the path alone than a number nobody reads.
const MAX_DIFF_BYTES: usize = 128 * 1024;

/// Cursor's ACP mode ids, as listed in `session/new`'s
/// `modes.availableModes`: `agent` (the `currentModeId` a new session starts
/// on), `plan`, and `ask`. Argmax always launches `agent`.
fn acp_mode_id() -> &'static str {
    "agent"
}

pub fn is_acp_eligible(input: &ProviderLaunchInput) -> bool {
    input.provider == ProviderId::Cursor && !input.resume_fork
}

#[derive(Default)]
pub struct CursorAcpSessions {
    workspaces: tokio::sync::Mutex<HashMap<(PathBuf, CursorProcessMode), Arc<WorkspaceSlot>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum CursorProcessMode {
    ProviderDefaults,
    AskEachTime,
    AutoApprove,
}

impl From<PermissionMode> for CursorProcessMode {
    fn from(mode: PermissionMode) -> Self {
        match mode {
            PermissionMode::ProviderDefaults => Self::ProviderDefaults,
            PermissionMode::AskEachTime => Self::AskEachTime,
            PermissionMode::AutoApprove => Self::AutoApprove,
        }
    }
}

/// The pool entry for one workspace. `boot` serializes spawn plus the
/// `initialize` handshake for this workspace alone, so a cold — or hung —
/// process boot in one worktree never blocks Cursor launches in another.
#[derive(Default)]
struct WorkspaceSlot {
    boot: tokio::sync::Mutex<()>,
    current: Mutex<Option<Arc<AcpWorkspace>>>,
    booting: Mutex<Option<Arc<AcpClient>>>,
    retired: Mutex<Vec<Arc<AcpWorkspace>>>,
}

struct AcpWorkspace {
    client: Arc<AcpClient>,
    /// ACP session ids created or loaded on this process during this app run.
    live_sessions: Mutex<HashSet<String>>,
    available_models: Mutex<Vec<Value>>,
    permission_contexts: PermissionContexts,
    /// The Cursor MCP configuration, and the grants for it, this process read
    /// at startup.
    mcp_fingerprint: [u8; 32],
    active_turns: AtomicUsize,
    retired: AtomicBool,
    /// A shell on this process has already returned output. The next shell
    /// that completes without one means the persistent cwd is dead.
    shell_succeeded: AtomicBool,
    /// Replace this process on the next launch. Its bash cwd is gone, and
    /// Cursor keeps using it until the process itself is replaced.
    shell_lost: AtomicBool,
}

struct AcpWorkspaceLease {
    workspace: Arc<AcpWorkspace>,
}

struct CursorMcpSetup {
    process_cwd: PathBuf,
    servers: Value,
}

fn cursor_data_dir_from_environment(environment: &[(String, String)], home: &Path) -> PathBuf {
    environment
        .iter()
        .find_map(|(name, value)| {
            (name == "CURSOR_DATA_DIR" && !value.trim().is_empty()).then(|| PathBuf::from(value))
        })
        .unwrap_or_else(|| home.join(".cursor"))
}

impl Drop for AcpWorkspaceLease {
    fn drop(&mut self) {
        let previous = self.workspace.active_turns.fetch_sub(1, Ordering::SeqCst);
        debug_assert!(previous > 0, "ACP workspace lease count underflow");
        if previous == 1 && self.workspace.retired.load(Ordering::SeqCst) {
            self.workspace.client.kill();
        }
    }
}

fn cursor_mcp_fingerprint_in(
    home: &Path,
    cursor_data_dir: &Path,
    workspace_path: &Path,
    authentication_scope: &Path,
) -> [u8; 32] {
    let mut digest = Sha256::new();
    for (path, remove_argmax_leases) in [
        (home.join(".cursor/mcp.json"), false),
        (workspace_path.join(".cursor/mcp.json"), true),
        (
            mcp_injection::cursor_project_mcp_approval_path_with_data_dir(
                cursor_data_dir,
                workspace_path,
            ),
            false,
        ),
    ] {
        match cursor_mcp_config_bytes(&path, remove_argmax_leases) {
            Ok(bytes) => {
                digest.update(b"present:");
                digest.update((bytes.len() as u64).to_le_bytes());
                digest.update(bytes);
            }
            Err(_) => digest.update(b"absent:"),
        }
    }
    for name in cursor_authenticated_mcp_servers(cursor_data_dir, authentication_scope) {
        digest.update(b"authenticated:");
        digest.update((name.len() as u64).to_le_bytes());
        digest.update(name.as_bytes());
    }
    digest.finalize().into()
}

fn cursor_mcp_setup(
    input: &ProviderLaunchInput,
    session_launch: Option<&SessionLaunchProcessConfig>,
    home: &Path,
    cursor_data_dir: &Path,
) -> CursorMcpSetup {
    let mut servers = mcp_injection::acp_mcp_servers(session_launch)
        .as_array()
        .cloned()
        .unwrap_or_default();
    if input.workspace_path == home {
        return CursorMcpSetup {
            process_cwd: home.to_path_buf(),
            servers: Value::Array(servers),
        };
    }
    match mcp_injection::cursor_acp_project_mcp_servers_with_data_dir(
        &input.workspace_path,
        cursor_data_dir,
    ) {
        Ok(project_servers) => {
            servers.extend(project_servers);
            CursorMcpSetup {
                process_cwd: home.to_path_buf(),
                servers: Value::Array(servers),
            }
        }
        Err(error) => {
            tracing::warn!(
                path = %input.workspace_path.display(),
                %error,
                "Cursor project MCP config cannot be represented over ACP; retaining per-checkout authentication"
            );
            CursorMcpSetup {
                process_cwd: input.workspace_path.clone(),
                servers: Value::Array(servers),
            }
        }
    }
}

/// The remote MCP servers Cursor holds an OAuth grant for at this workspace
/// path. `cursor-agent mcp login` writes the grant into a per-project
/// `mcp-auth.json`, and a process that started before it keeps serving the
/// servers it could authenticate at boot — the tools stay missing even though
/// `cursor-agent mcp list` calls the server ready. Only the names are hashed:
/// access and refresh tokens rotate, and hashing them would replace the warm
/// process on every refresh.
fn cursor_authenticated_mcp_servers(cursor_data_dir: &Path, workspace_path: &Path) -> Vec<String> {
    let Some(slug) = cursor_project_slug(&workspace_path.to_string_lossy()) else {
        return Vec::new();
    };
    let path = cursor_data_dir
        .join("projects")
        .join(slug)
        .join("mcp-auth.json");
    let Ok(bytes) = std::fs::read(path) else {
        return Vec::new();
    };
    let Ok(document) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let Some(entries) = document.as_object() else {
        return Vec::new();
    };
    let mut names = entries
        .iter()
        .filter(|(_, entry)| entry.get("tokens").is_some_and(|tokens| !tokens.is_null()))
        .map(|(name, _)| name.clone())
        .collect::<Vec<_>>();
    names.sort();
    names
}

fn cursor_mcp_config_bytes(path: &Path, remove_argmax_leases: bool) -> std::io::Result<Vec<u8>> {
    let bytes = std::fs::read(path)?;
    let Ok(mut document) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(bytes);
    };
    if remove_argmax_leases {
        if let Some(servers) = document
            .get_mut("mcpServers")
            .and_then(Value::as_object_mut)
        {
            servers.retain(|name, spec| !mcp_injection::is_argmax_mcp_lease(name, spec));
        }
    }
    serde_json::to_vec(&document).or(Ok(bytes))
}

fn reap_retired_workspaces(slot: &WorkspaceSlot) {
    slot.retired
        .lock_or_recover("retired ACP workspaces")
        .retain(|workspace| {
            if workspace.active_turns.load(Ordering::SeqCst) == 0 {
                workspace.client.kill();
                false
            } else {
                true
            }
        });
}

fn retire_workspace(slot: &WorkspaceSlot, workspace: Arc<AcpWorkspace>) {
    workspace.retired.store(true, Ordering::SeqCst);
    if workspace.active_turns.load(Ordering::SeqCst) == 0 {
        workspace.client.kill();
    } else {
        slot.retired
            .lock_or_recover("retired ACP workspaces")
            .push(workspace);
    }
}

fn kill_slot_clients(slot: &WorkspaceSlot) {
    if let Some(workspace) = slot.current.lock_or_recover("acp workspace").take() {
        workspace.client.kill();
    }
    if let Some(client) = slot.booting.lock_or_recover("booting ACP client").take() {
        client.kill();
    }
    for workspace in slot
        .retired
        .lock_or_recover("retired ACP workspaces")
        .drain(..)
    {
        workspace.client.kill();
    }
}

type PermissionContexts = Arc<Mutex<HashMap<String, CursorPermissionContext>>>;

#[derive(Clone)]
struct CursorPermissionContext {
    argmax_session_id: String,
    invocation_id: String,
    cwd: String,
    permission_mode: PermissionMode,
    approvals: Option<Arc<ApprovalService>>,
    questions: Option<Arc<QuestionService>>,
}

impl CursorAcpSessions {
    pub fn new() -> Self {
        Self::default()
    }

    /// Run one Argmax turn (fresh launch or follow-up) on the workspace's warm
    /// ACP process, spawning and initializing it first if needed. Any error
    /// here leaves the pool consistent and the caller falls back to the
    /// one-shot path.
    #[allow(clippy::too_many_arguments)]
    pub async fn launch_turn_with_approvals(
        &self,
        binary_path: &str,
        input: &ProviderLaunchInput,
        session_launch: Option<&SessionLaunchProcessConfig>,
        approvals: Option<Arc<ApprovalService>>,
        questions: Option<Arc<QuestionService>>,
        on_event: EventCallback,
        prompt_gate: &PromptGate,
    ) -> ArgmaxResult<Arc<dyn ProviderRuntimeHandle>> {
        let provider_environment =
            build_provider_environment([("NO_COLOR".to_string(), "1".to_string())]);
        let home = provider_environment
            .iter()
            .find_map(|(name, value)| {
                (name == "HOME" && !value.trim().is_empty()).then(|| PathBuf::from(value))
            })
            .unwrap_or_else(crate::sync::home_dir);
        let cursor_data_dir = cursor_data_dir_from_environment(&provider_environment, &home);
        let mcp_setup = cursor_mcp_setup(input, session_launch, &home, &cursor_data_dir);
        let mcp_servers = mcp_setup.servers;
        let workspace_lease = self
            .workspace_client(
                binary_path,
                input,
                &mcp_setup.process_cwd,
                &home,
                &cursor_data_dir,
                provider_environment,
            )
            .await?;
        let workspace = &workspace_lease.workspace;
        let client = Arc::clone(&workspace.client);

        let session_response = match input.resume_conversation_id.as_deref() {
            Some(resume_id) => {
                let known = workspace
                    .live_sessions
                    .lock_or_recover("acp live sessions")
                    .contains(resume_id);
                if !known {
                    // App restarted or process was replaced: reload the session.
                    // The agent replays the full history via session/update
                    // BEFORE answering session/load, so subscribe first and
                    // discard everything that arrived before the response.
                    let (replay_token, mut replay) = client.subscribe(resume_id);
                    let load = client
                        .request(
                            "session/load",
                            json!({
                                "sessionId": resume_id,
                                "cwd": input.workspace_path,
                                "mcpServers": mcp_servers,
                            }),
                        )
                        .await;
                    while replay.try_recv().is_ok() {}
                    client.unsubscribe(resume_id, replay_token);
                    let response = load?;
                    remember_available_models(workspace, &response);
                    workspace
                        .live_sessions
                        .lock_or_recover("acp live sessions")
                        .insert(resume_id.to_string());
                }
                (resume_id.to_string(), None)
            }
            None => {
                let response = client
                    .request(
                        "session/new",
                        json!({ "cwd": input.workspace_path, "mcpServers": mcp_servers }),
                    )
                    .await?;
                let session_id = response
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        ArgmaxError::service("ACP_PROTOCOL", "session/new returned no sessionId")
                    })?
                    .to_string();
                remember_available_models(workspace, &response);
                workspace
                    .live_sessions
                    .lock_or_recover("acp live sessions")
                    .insert(session_id.clone());
                (session_id, Some(response))
            }
        };
        let (acp_session_id, response) = session_response;
        let models = response
            .as_ref()
            .and_then(|value| value.pointer("/models/availableModels"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_else(|| {
                workspace
                    .available_models
                    .lock_or_recover("acp available models")
                    .clone()
            });
        ensure_cursor_model(&client, &acp_session_id, input, &models).await?;

        let invocation_id = uuid::Uuid::new_v4().to_string();
        workspace
            .permission_contexts
            .lock_or_recover("cursor ACP permission contexts")
            .insert(
                acp_session_id.clone(),
                CursorPermissionContext {
                    argmax_session_id: input.session_id.clone(),
                    invocation_id: invocation_id.clone(),
                    cwd: input.workspace_path.to_string_lossy().into_owned(),
                    permission_mode: input.permission_mode,
                    approvals,
                    questions,
                },
            );

        // Apply this turn's mode on every turn, fresh or resumed. The ACP
        // session keeps whatever mode the previous turn left it in, so setting
        // it only at session/new made Plan a one-way door and left a resumed
        // session ignoring the toggle entirely.
        // The session is ready while the checkpoint finishes; the prompt
        // that `spawn_turn` sends waits for it.
        let ready = client
            .request(
                "session/set_mode",
                json!({
                    "sessionId": acp_session_id,
                    "modeId": acp_mode_id(),
                }),
            )
            .await
            .map(|_| ());
        let ready = match ready {
            Ok(()) => prompt_gate.wait_before_prompt(&input.session_id).await,
            Err(error) => Err(error),
        };
        if let Err(error) = ready {
            // No turn task will run to clear the context this invocation just
            // installed, so drop it here unless a newer turn already replaced it.
            let mut contexts = workspace
                .permission_contexts
                .lock_or_recover("cursor ACP permission contexts");
            if contexts
                .get(&acp_session_id)
                .is_some_and(|context| context.invocation_id == invocation_id)
            {
                contexts.remove(&acp_session_id);
            }
            return Err(error);
        }

        let permission_contexts = Arc::clone(&workspace.permission_contexts);
        Ok(spawn_turn(
            client,
            acp_session_id,
            invocation_id,
            permission_contexts,
            workspace_lease,
            input,
            on_event,
        ))
    }

    async fn workspace_client(
        &self,
        binary_path: &str,
        input: &ProviderLaunchInput,
        process_cwd: &Path,
        home: &Path,
        cursor_data_dir: &Path,
        provider_environment: Vec<(String, String)>,
    ) -> ArgmaxResult<AcpWorkspaceLease> {
        let slot = {
            let mut workspaces = self.workspaces.lock().await;
            let key = (
                input.workspace_path.clone(),
                CursorProcessMode::from(input.permission_mode),
            );
            Arc::clone(
                workspaces
                    .entry(key)
                    .or_insert_with(|| Arc::new(WorkspaceSlot::default())),
            )
        };
        // The map lock is released before the expensive work below, so only
        // this workspace's launches queue behind its boot.
        let _boot = slot.boot.lock().await;
        reap_retired_workspaces(&slot);
        let mcp_fingerprint =
            cursor_mcp_fingerprint_in(home, cursor_data_dir, &input.workspace_path, process_cwd);
        if let Some(existing) = slot.current.lock_or_recover("acp workspace").as_ref() {
            // A lost shell falls through. Spawning below displaces this
            // process, and the next shell starts from the workspace again.
            if !existing.client.is_dead()
                && !existing.shell_lost.load(Ordering::SeqCst)
                && existing.mcp_fingerprint == mcp_fingerprint
            {
                existing.active_turns.fetch_add(1, Ordering::SeqCst);
                return Ok(AcpWorkspaceLease {
                    workspace: Arc::clone(existing),
                });
            }
        }
        let permission_contexts = Arc::new(Mutex::new(HashMap::new()));
        let arguments = match input.permission_mode {
            PermissionMode::AutoApprove => &["--force", "acp"][..],
            PermissionMode::AskEachTime | PermissionMode::ProviderDefaults => &["acp"][..],
        };
        let client = AcpClient::spawn(
            binary_path,
            arguments,
            process_cwd,
            provider_environment,
            Some(cursor_permission_handler(Arc::clone(&permission_contexts))),
            Some(cursor_question_handler(Arc::clone(&permission_contexts))),
        )?;
        *slot.booting.lock_or_recover("booting ACP client") = Some(Arc::clone(&client));
        let workspace = Arc::new(AcpWorkspace {
            client,
            live_sessions: Mutex::new(HashSet::new()),
            available_models: Mutex::new(Vec::new()),
            permission_contexts,
            mcp_fingerprint,
            active_turns: AtomicUsize::new(0),
            retired: AtomicBool::new(false),
            shell_succeeded: AtomicBool::new(false),
            shell_lost: AtomicBool::new(false),
        });
        let handshake = workspace
            .client
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        // Without it Cursor lists one preset variant per model
                        // (`composer-2.5[fast=true]`) and rejects every other, so
                        // the chat's effort and Fast never reached the model. With
                        // it the model is a bare id, and effort, Fast and Auto's
                        // target are separate config options (see
                        // `cursor_option_changes`).
                        "_meta": { "parameterizedModelPicker": true }
                    },
                    "clientInfo": { "name": "argmax", "version": env!("CARGO_PKG_VERSION") },
                }),
            )
            .await;
        slot.booting.lock_or_recover("booting ACP client").take();
        if let Err(error) = handshake {
            workspace.client.kill();
            return Err(error);
        }
        let displaced = slot
            .current
            .lock_or_recover("acp workspace")
            .replace(Arc::clone(&workspace));
        if let Some(displaced) = displaced {
            retire_workspace(&slot, displaced);
        }
        workspace.active_turns.fetch_add(1, Ordering::SeqCst);
        Ok(AcpWorkspaceLease { workspace })
    }

    /// Drop the warm process for one workspace. The pool is otherwise only
    /// drained at app exit, so a workspace whose checkout is going away
    /// (archived worktree, removed project) would leave its child running with
    /// its cwd on a deleted directory for the rest of the app's lifetime.
    pub async fn evict(&self, workspace_path: &Path) {
        let slots: Vec<_> = {
            let mut workspaces = self.workspaces.lock().await;
            let keys: Vec<_> = workspaces
                .keys()
                .filter(|(path, _)| path == workspace_path)
                .cloned()
                .collect();
            keys.into_iter()
                .filter_map(|key| workspaces.remove(&key))
                .collect()
        };
        for slot in slots {
            kill_slot_clients(&slot);
        }
    }

    /// Synchronous shutdown for Tauri's `RunEvent::Exit` callback, which runs
    /// on the macOS main thread (not a tokio worker, so blocking on the pool
    /// lock is safe there — nothing holds it across an await). Boot-time
    /// orphan recovery cannot match `cursor-agent acp` processes — their argv
    /// carries no session id — so a warm process must not outlive the app.
    pub fn kill_all_blocking(&self) {
        let mut workspaces = self.workspaces.blocking_lock();
        for (_, slot) in workspaces.drain() {
            kill_slot_clients(&slot);
        }
    }
}

fn remember_available_models(workspace: &AcpWorkspace, response: &Value) {
    let Some(models) = response
        .pointer("/models/availableModels")
        .and_then(Value::as_array)
    else {
        return;
    };
    *workspace
        .available_models
        .lock_or_recover("acp available models") = models.clone();
}

fn advertised_cursor_model<'a>(
    input: &ProviderLaunchInput,
    available_models: &'a [Value],
) -> ArgmaxResult<&'a str> {
    available_models
        .iter()
        .filter_map(|model| model.get("modelId").and_then(Value::as_str))
        .find(|id| cursor_model_matches(id, input))
        .ok_or_else(|| {
            ArgmaxError::service(
                "ACP_MODEL_UNAVAILABLE",
                format!(
                    "cursor ACP does not advertise the {} model family",
                    input.model_id
                ),
            )
        })
}

/// Put the session on the chat's model, then its effort, Fast setting and
/// Auto target. Selecting the model answers with that model's own config
/// options, so only the options it has, set to values it offers, are sent.
async fn ensure_cursor_model(
    client: &AcpClient,
    session_id: &str,
    input: &ProviderLaunchInput,
    available_models: &[Value],
) -> ArgmaxResult<()> {
    let listed = advertised_cursor_model(input, available_models)?;
    let selected = client
        .request(
            "session/set_config_option",
            json!({ "sessionId": session_id, "configId": "model", "value": listed }),
        )
        .await?;
    let options = selected
        .get("configOptions")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    for (config_id, value) in cursor_option_changes(options, input) {
        client
            .request(
                "session/set_config_option",
                json!({ "sessionId": session_id, "configId": config_id, "value": value }),
            )
            .await?;
    }
    Ok(())
}

/// The config options that differ from what the chat asked for. Cursor names
/// effort per model (`effort`, `reasoning_effort`, `reasoning`) but files every
/// one under the `thought_level` category, next to Claude's on/off `thinking`
/// switch, which is left alone. A chat with no effort keeps Cursor's default.
fn cursor_option_changes(options: &[Value], input: &ProviderLaunchInput) -> Vec<(String, String)> {
    let mut changes = Vec::new();
    for option in options {
        let (Some(id), Some(current)) = (
            option.get("id").and_then(Value::as_str),
            option.get("currentValue").and_then(Value::as_str),
        ) else {
            continue;
        };
        let values: Vec<&str> = option
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|value| value.get("value").and_then(Value::as_str))
            .collect();
        let is_effort = option.get("category").and_then(Value::as_str) == Some("thought_level")
            && values.contains(&"high");
        let wanted = match id {
            "fast" => Some(if cursor_fast_mode(&input.model_id, input.fast_mode) {
                "true"
            } else {
                "false"
            }),
            "optimize_for" => input
                .model_id
                .strip_prefix("auto-smart[optimize_for=")
                .and_then(|rest| rest.strip_suffix(']')),
            _ if is_effort => input
                .reasoning_effort
                .and_then(|effort| cursor_effort_value(effort, &values)),
            _ => None,
        };
        if let Some(wanted) = wanted.filter(|wanted| *wanted != current && values.contains(wanted))
        {
            changes.push((id.to_string(), wanted.to_string()));
        }
    }
    changes
}

/// The offered level nearest the chat's effort: the same level, else the
/// strongest one below it, else the weakest offered. Cursor spells Extra High
/// `xhigh` on newer models and `extra-high` on older ones, and has no Ultra.
fn cursor_effort_value<'a>(effort: ReasoningEffort, offered: &[&'a str]) -> Option<&'a str> {
    fn rank(value: &str) -> Option<u8> {
        match value {
            "low" => Some(1),
            "medium" => Some(2),
            "high" => Some(3),
            "xhigh" | "extra-high" => Some(4),
            "max" => Some(5),
            _ => None,
        }
    }
    let wanted = match effort {
        ReasoningEffort::Low => 1,
        ReasoningEffort::Medium => 2,
        ReasoningEffort::High => 3,
        ReasoningEffort::Xhigh => 4,
        ReasoningEffort::Max | ReasoningEffort::Ultra => 5,
    };
    let ranked: Vec<(u8, &str)> = offered
        .iter()
        .filter_map(|value| rank(value).map(|rank| (rank, *value)))
        .collect();
    ranked
        .iter()
        .filter(|(rank, _)| *rank <= wanted)
        .max_by_key(|(rank, _)| *rank)
        .or_else(|| ranked.iter().min_by_key(|(rank, _)| *rank))
        .map(|(_, value)| *value)
}

fn cursor_model_matches(advertised: &str, input: &ProviderLaunchInput) -> bool {
    cursor_acp_family(&input.model_id) == Some(model_family(advertised))
}

/// The catalog id a chat launches with, mapped to the family Cursor's ACP
/// advertises. `auto-smart` keeps its bracket: the whole id is the family
/// there, and Cursor advertises one `optimize_for` value regardless of which
/// one the catalog entry names.
fn cursor_acp_family(model_id: &str) -> Option<&str> {
    catalogue_model(ProviderId::Cursor, model_id)?;
    if model_id.starts_with("auto-smart[") {
        return Some("auto-smart");
    }
    let family = model_id.strip_suffix("-medium").unwrap_or(model_id);
    let family = family.strip_prefix("cursor-").unwrap_or(family);
    Some(family.strip_suffix("-thinking").unwrap_or(family))
}

fn model_family(model_id: &str) -> &str {
    model_id
        .split_once('[')
        .map_or(model_id, |(family, _)| family)
}

fn cursor_permission_handler(contexts: PermissionContexts) -> AcpPermissionHandler {
    Arc::new(move |request: AcpPermissionRequest| {
        let context = request
            .params
            .get("sessionId")
            .and_then(Value::as_str)
            .and_then(|session_id| {
                contexts
                    .lock_or_recover("cursor ACP permission contexts")
                    .get(session_id)
                    .cloned()
            });
        Box::pin(async move {
            let Some(context) = context else {
                return AcpPermissionDecision::Cancelled;
            };
            if context.permission_mode == PermissionMode::AutoApprove {
                return AcpPermissionDecision::Allow;
            }
            let Some(approvals) = context.approvals else {
                return AcpPermissionDecision::Cancelled;
            };
            let request_id = request.request_id.to_string();
            let command = cursor_permission_command(&request.params);
            let cwd = request
                .params
                .pointer("/toolCall/rawInput/cwd")
                .and_then(Value::as_str)
                .unwrap_or(&context.cwd);
            match approvals
                .request_native(
                    &context.argmax_session_id,
                    &context.invocation_id,
                    &request_id,
                    &command,
                    cwd,
                    "cursor",
                )
                .await
            {
                Ok(true) => AcpPermissionDecision::Allow,
                Ok(false) => AcpPermissionDecision::Reject,
                Err(_) => AcpPermissionDecision::Cancelled,
            }
        })
    })
}

/// Cursor's question tool, answered through the same blocking question dock
/// Codex's `request_user_input` uses. Cursor waits on the JSON-RPC response,
/// so the turn stays open until the user answers or dismisses the card.
///
/// Every failure answers `skipped` or `cancelled` rather than an error: an
/// error sends Cursor down its `session/request_permission` fallback, which
/// Argmax declines anyway, and a `skipped` reason reaches the model as the
/// tool's result so it can ask in prose instead.
fn cursor_question_handler(contexts: PermissionContexts) -> AcpQuestionHandler {
    Arc::new(move |request: AcpQuestionRequest| {
        let context = {
            let contexts = contexts.lock_or_recover("cursor ACP permission contexts");
            match request.session_id.as_deref() {
                Some(session_id) => contexts
                    .get_key_value(session_id)
                    .map(|(id, context)| (id.clone(), context.clone())),
                // No tool call named the session. With one turn running on
                // this process it can only be that one; with several, guessing
                // could put the question in the wrong chat.
                None if contexts.len() == 1 => contexts
                    .iter()
                    .next()
                    .map(|(id, context)| (id.clone(), context.clone())),
                None => None,
            }
        };
        Box::pin(async move {
            let Some((acp_session_id, context)) = context else {
                return cursor_question_skipped(
                    "Argmax could not tell which chat this question belongs to. Ask in prose instead.",
                );
            };
            let Some(questions) = context.questions else {
                return cursor_question_skipped(
                    "Argmax cannot show questions here. Ask in prose instead.",
                );
            };
            let request_id = request.request_id.to_string();
            let params = question_service_params(
                &request.params,
                &acp_session_id,
                &context.invocation_id,
                &request_id,
            );
            match questions
                .request_native(
                    &context.argmax_session_id,
                    &context.invocation_id,
                    &request_id,
                    &params,
                )
                .await
            {
                Ok(response) => cursor_question_outcome(&request.params, &response),
                Err(ArgmaxError::ServiceError { sub_code, message })
                    if sub_code == "QUESTION_REQUEST_INVALID" =>
                {
                    cursor_question_skipped(&format!(
                        "Argmax could not show this question ({message}). Ask in prose instead."
                    ))
                }
                Err(error) => {
                    tracing::debug!(%error, "cursor question ended without an answer");
                    json!({ "outcome": { "outcome": "cancelled" } })
                }
            }
        })
    })
}

/// Cursor's `{toolCallId, title?, questions: [{id, prompt, options: [{id,
/// label}], allowMultiple}]}` in the shape the question service reads.
/// Cursor's CLI heads an untitled set "Clarifying Questions", so the card does
/// too. Its questions take no free-form answer.
fn question_service_params(
    params: &Value,
    acp_session_id: &str,
    invocation_id: &str,
    request_id: &str,
) -> Value {
    let header = params
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .unwrap_or("Clarifying Questions");
    let questions: Vec<Value> = params
        .get("questions")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|question| {
            let options: Vec<Value> = question
                .get("options")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
                .iter()
                .map(|option| json!({ "label": option.get("label") }))
                .collect();
            json!({
                "id": question.get("id"),
                "header": header,
                "question": question.get("prompt"),
                "options": options,
                "multiSelect": question.get("allowMultiple").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect();
    let item_id = params
        .get("toolCallId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map_or_else(|| format!("cursor-ask-{request_id}"), str::to_string);
    json!({
        "provider": "cursor",
        "isBlocking": true,
        "itemId": item_id,
        "threadId": acp_session_id,
        "turnId": invocation_id,
        "questions": questions,
    })
}

/// The question service answers with the labels the user picked, keyed by
/// question id; Cursor wants the option ids. A dismissal arrives as no answers.
fn cursor_question_outcome(params: &Value, response: &Value) -> Value {
    let picked = response
        .get("answers")
        .and_then(Value::as_object)
        .filter(|answers| !answers.is_empty());
    let Some(picked) = picked else {
        return cursor_question_skipped("The user dismissed the question.");
    };
    let mut answers = Vec::new();
    let mut unlisted = Vec::new();
    for question in params
        .get("questions")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let Some(question_id) = question.get("id").and_then(Value::as_str) else {
            continue;
        };
        let options = question
            .get("options")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut selected = Vec::new();
        for label in picked
            .get(question_id)
            .and_then(|answer| answer.get("answers"))
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default()
            .iter()
            .filter_map(Value::as_str)
        {
            match options
                .iter()
                .find(|option| option.get("label").and_then(Value::as_str) == Some(label))
                .and_then(|option| option.get("id"))
            {
                Some(option_id) => selected.push(option_id.clone()),
                None => unlisted.push(typed_answer_text(label).to_string()),
            }
        }
        if !selected.is_empty() {
            answers.push(json!({ "questionId": question_id, "selectedOptionIds": selected }));
        }
    }
    // Cursor's answer carries option ids only. Text that is not one of the
    // options still reaches the model, as the reason the questions were skipped.
    if !unlisted.is_empty() {
        return cursor_question_skipped(&format!(
            "The user answered in their own words: {}",
            unlisted.join("; ")
        ));
    }
    json!({ "outcome": { "outcome": "answered", "answers": answers } })
}

fn cursor_question_skipped(reason: &str) -> Value {
    json!({ "outcome": { "outcome": "skipped", "reason": reason } })
}

fn cursor_permission_command(params: &Value) -> String {
    params
        .pointer("/toolCall/rawInput/command")
        .and_then(Value::as_str)
        .or_else(|| params.pointer("/toolCall/title").and_then(Value::as_str))
        .unwrap_or("Cursor tool request")
        .to_string()
}

fn spawn_turn(
    client: Arc<AcpClient>,
    acp_session_id: String,
    invocation_id: String,
    permission_contexts: PermissionContexts,
    workspace_lease: AcpWorkspaceLease,
    input: &ProviderLaunchInput,
    on_event: EventCallback,
) -> Arc<dyn ProviderRuntimeHandle> {
    let (done_tx, done_rx) = watch::channel(false);
    let handle = Arc::new(AcpTurnHandle {
        client: Arc::clone(&client),
        acp_session_id: acp_session_id.clone(),
        disposed: AtomicBool::new(false),
        done_rx,
    });

    let session_id = input.session_id.clone();
    let prompt = input.prompt.clone();
    let workspace = Arc::clone(&workspace_lease.workspace);
    tokio::spawn(async move {
        let _workspace_lease = workspace_lease;
        run_turn(
            client,
            acp_session_id.clone(),
            session_id,
            prompt,
            on_event,
            workspace,
        )
        .await;
        let mut contexts = permission_contexts.lock_or_recover("cursor ACP permission contexts");
        if contexts
            .get(&acp_session_id)
            .is_some_and(|context| context.invocation_id == invocation_id)
        {
            contexts.remove(&acp_session_id);
        }
        let _ = done_tx.send(true);
    });
    handle
}

async fn run_turn(
    client: Arc<AcpClient>,
    acp_session_id: String,
    session_id: String,
    prompt: String,
    on_event: EventCallback,
    workspace: Arc<AcpWorkspace>,
) {
    let emit = |r#type: ProviderRuntimeEventType, message: String, exit_code: Option<i32>| {
        on_event(ProviderRuntimeEvent {
            session_id: session_id.clone(),
            r#type,
            stream: if r#type == ProviderRuntimeEventType::Output {
                ProviderOutputStream::Stdout
            } else {
                ProviderOutputStream::System
            },
            message,
            exit_code,
            created_at: now_iso(),
        });
    };
    let emit_line = |line: Value| {
        let line = with_acp_session_id(line, &acp_session_id);
        emit(ProviderRuntimeEventType::Output, format!("{line}\n"), None);
    };

    // Handshake is done: clear the Thinking bubble and record the ACP session
    // id as the provider conversation id, exactly like one-shot system/init.
    emit(ProviderRuntimeEventType::StreamStarted, String::new(), None);
    emit_line(json!({
        "type": "system",
        "subtype": "init",
        "session_id": acp_session_id,
        "transport": "acp",
    }));

    let (subscription, mut updates) = client.subscribe(&acp_session_id);
    let prompt_request = client.request(
        "session/prompt",
        json!({
            "sessionId": acp_session_id,
            "prompt": [{ "type": "text", "text": prompt }],
        }),
    );
    tokio::pin!(prompt_request);

    let mut translation = TurnTranslation::default();
    let outcome = loop {
        tokio::select! {
            update = updates.recv() => {
                match update {
                    Some(update) => {
                        for line in translation.translate(&update) {
                            note_shell_outcome(&workspace, &line);
                            emit_line(line);
                        }
                    }
                    // Subscriber channel closed: the ACP process died. (A turn
                    // displaced by a later one on the same session lands here
                    // too; its event is dropped as a stale invocation.)
                    None => break Err(ArgmaxError::service(
                        "ACP_CONNECTION_DEAD",
                        "cursor ACP server exited mid-turn",
                    )),
                }
            }
            response = &mut prompt_request => break response,
        }
    };
    // Drain updates that raced the prompt response.
    while let Ok(update) = updates.try_recv() {
        for line in translation.translate(&update) {
            emit_line(line);
        }
    }
    client.unsubscribe(&acp_session_id, subscription);

    match outcome {
        Ok(response) => {
            let stop_reason = response
                .get("stopReason")
                .and_then(Value::as_str)
                .unwrap_or("end_turn");
            match stop_reason {
                "end_turn" => {
                    // Drives the normalizer's session.completed and the
                    // service's complete_cursor_turn_after_result path. Cursor
                    // ACP reports no usage, so none is attached.
                    emit_line(json!({ "type": "result", "subtype": "success" }));
                    emit(
                        ProviderRuntimeEventType::Exit,
                        "cursor ACP turn completed.".to_string(),
                        Some(0),
                    );
                }
                "cancelled" => emit(
                    ProviderRuntimeEventType::Exit,
                    "cursor ACP turn cancelled.".to_string(),
                    Some(0),
                ),
                other => emit(
                    ProviderRuntimeEventType::Error,
                    format!("cursor ACP turn stopped: {other}."),
                    Some(1),
                ),
            }
        }
        Err(error) => emit(
            ProviderRuntimeEventType::Error,
            format!("cursor ACP turn failed: {error}"),
            Some(1),
        ),
    }
}

/// ACP updates do not repeat their parent session id. Cursor's stream
/// normalizer needs that native id on task completions to link a child agent
/// to its provider parent, so attach it at the shared output boundary.
fn with_acp_session_id(mut line: Value, acp_session_id: &str) -> Value {
    if let Some(payload) = line.as_object_mut() {
        payload.insert(
            "session_id".to_string(),
            Value::String(acp_session_id.to_string()),
        );
    }
    line
}

/// Per-turn translation state: cumulative assistant text (the one-shot CLI
/// emits cumulative deltas, and the normalizer diffs consecutive values) and
/// the tool metadata needed to shape completion rows.
#[derive(Default)]
struct TurnTranslation {
    assistant_text: String,
    /// Synthetic strictly-increasing stand-in for the one-shot stream's
    /// `timestamp_ms`, whose presence tells the normalizer the text is
    /// cumulative.
    sequence: u64,
    tools: HashMap<String, ToolInfo>,
}

struct ToolInfo {
    key: String,
    args: Value,
    /// Whether the `started` line has been emitted. An MCP call arrives
    /// nameless and is named by a later update, so its start waits for that.
    started: bool,
}

impl TurnTranslation {
    fn translate(&mut self, update_params: &Value) -> Vec<Value> {
        let Some(update) = update_params.get("update") else {
            return Vec::new();
        };
        let kind = update
            .get("sessionUpdate")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match kind {
            "agent_thought_chunk" => content_text(update)
                .map(|text| vec![json!({ "type": "thinking", "subtype": "delta", "text": text })])
                .unwrap_or_default(),
            "agent_message_chunk" => {
                let Some(text) = content_text(update) else {
                    return Vec::new();
                };
                self.assistant_text.push_str(&text);
                self.sequence += 1;
                vec![json!({
                    "type": "assistant",
                    "message": self.assistant_text,
                    "timestamp_ms": self.sequence,
                })]
            }
            "tool_call" => {
                let Some(call_id) = update.get("toolCallId").and_then(Value::as_str) else {
                    return Vec::new();
                };
                let named = mcp_identity(update).is_some() || !is_placeholder(update);
                let (key, mut args) = match mcp_identity(update) {
                    Some(identity) => identity,
                    None => (
                        tool_key(update),
                        update
                            .get("rawInput")
                            .cloned()
                            .unwrap_or_else(|| title_args(update)),
                    ),
                };
                adopt_location_path(&mut args, update);
                self.tools.insert(
                    call_id.to_string(),
                    ToolInfo {
                        key,
                        args,
                        started: false,
                    },
                );
                let mut lines = Vec::new();
                if named && !self.waits_for_completion(call_id) {
                    lines.extend(self.started_line(call_id));
                }
                // Some agents emit tool_call already terminal; close it out.
                if is_terminal_status(update) {
                    lines.extend(self.started_line(call_id));
                    lines.extend(self.completion_line(call_id, update));
                }
                lines
            }
            "tool_call_update" => {
                let Some(call_id) = update.get("toolCallId").and_then(Value::as_str) else {
                    return Vec::new();
                };
                let named =
                    self.adopt_identity(call_id, update) && !self.waits_for_completion(call_id);
                let terminal = is_terminal_status(update);
                // A bare `status: in_progress` says nothing about what the
                // tool is. Drawing the row from it would freeze the empty
                // arguments the call opened with onto the transcript, so the
                // row waits for the update that names it — or for the
                // completion, after which nothing more is coming.
                let mut lines = if named || terminal {
                    self.started_line(call_id)
                } else {
                    Vec::new()
                };
                if terminal {
                    lines.extend(self.completion_line(call_id, update));
                }
                lines
            }
            "plan" => plan_line(update).into_iter().collect(),
            _ => Vec::new(),
        }
    }

    /// A todo call's row is drawn at completion. Cursor opens `updateTodos`
    /// as `{"_toolName":"updateTodos"}` and then streams the list into
    /// `rawInput` one item per update (`[alpha]`, `[alpha, beta]`, …), so a row
    /// drawn from the first named update would publish a one-item list, and
    /// one drawn from the opening line would publish none.
    fn waits_for_completion(&self, call_id: &str) -> bool {
        self.tools
            .get(call_id)
            .is_some_and(|info| is_todo_tool(&info.key))
    }

    /// Take whatever a `tool_call_update` says about what the tool is, and
    /// report whether it said anything at all.
    ///
    /// Cursor opens every tool nameless — `{"title":"Edit File","kind":"edit",
    /// "rawInput":{}}` — and fills it in one update later: an MCP call as
    /// `{providerIdentifier, toolName, args}`, everything else as the tool's
    /// own `rawInput` plus the `locations` it touches. The row is drawn from
    /// this, not from the opening line, which is what gets a file path onto an
    /// edit row instead of a bare "Edited file".
    fn adopt_identity(&mut self, call_id: &str, update: &Value) -> bool {
        let Some(info) = self.tools.get_mut(call_id) else {
            return false;
        };
        if info.started {
            return false;
        }
        if let Some((key, args)) = mcp_identity(update) {
            info.key = key;
            info.args = args;
            return true;
        }
        let mut named = false;
        if let Some(raw_input) = non_empty_object(update.get("rawInput")) {
            info.args = Value::Object(raw_input.clone());
            named = true;
        }
        if let Some(name) = update
            .pointer("/rawInput/_toolName")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
        {
            info.key = name.to_string();
        }
        named |= adopt_location_path(&mut info.args, update);
        named
    }

    /// The `started` line, once. Called again for the same tool it yields
    /// nothing, so a nameless call can wait for its name without the row
    /// appearing twice.
    fn started_line(&mut self, call_id: &str) -> Vec<Value> {
        let Some(info) = self.tools.get_mut(call_id) else {
            return Vec::new();
        };
        if info.started {
            return Vec::new();
        }
        info.started = true;
        vec![json!({
            "type": "tool_call",
            "subtype": "started",
            "call_id": call_id,
            "tool_call": { info.key.clone(): { "args": info.args.clone() } },
        })]
    }

    fn completion_line(&mut self, call_id: &str, update: &Value) -> Vec<Value> {
        let Some(info) = self.tools.remove(call_id) else {
            return Vec::new();
        };
        let mut args = info.args;
        merge_written_diff(&mut args, update);
        let mut body = Map::new();
        body.insert("args".to_string(), args);
        if let Some(output) = update.get("rawOutput") {
            body.insert("result".to_string(), output.clone());
        }
        vec![json!({
            "type": "tool_call",
            "subtype": "completed",
            "status": update.get("status").cloned().unwrap_or_else(|| json!("completed")),
            "call_id": call_id,
            "tool_call": { info.key: Value::Object(body) },
        })]
    }
}

/// What one translated tool row says about the warm process's shell.
enum ShellOutcome {
    /// Not a settled shell call.
    Ignore,
    /// The shell ran and reported a result, so its cwd is still usable.
    Succeeded,
    /// A shell that used to return output finished without one.
    Lost,
}

/// Cursor's shell keeps cwd, env, and aliases in the warm process. `cd` into
/// a worktree and then delete that worktree: the next spawn uses the missing
/// directory, the error is swallowed, and ACP reports the shell `completed`
/// with no `rawOutput`. The process never picks a new cwd. A rejection or a
/// permission block has the same shape, so this only counts after a shell on
/// this process has already returned output — one wasted restart, instead of
/// a shell that stays dead for the rest of the chat.
fn shell_outcome(had_output: bool, line: &Value) -> ShellOutcome {
    if line.get("type").and_then(Value::as_str) != Some("tool_call")
        || line.get("subtype").and_then(Value::as_str) != Some("completed")
    {
        return ShellOutcome::Ignore;
    }
    let Some(shell) = line.pointer("/tool_call/shell") else {
        return ShellOutcome::Ignore;
    };
    if !matches!(
        line.get("status").and_then(Value::as_str),
        Some("completed" | "failed")
    ) {
        return ShellOutcome::Ignore;
    }
    if shell.get("result").is_some() {
        ShellOutcome::Succeeded
    } else if had_output {
        ShellOutcome::Lost
    } else {
        ShellOutcome::Ignore
    }
}

fn note_shell_outcome(workspace: &AcpWorkspace, line: &Value) {
    match shell_outcome(workspace.shell_succeeded.load(Ordering::SeqCst), line) {
        ShellOutcome::Ignore => {}
        ShellOutcome::Succeeded => {
            workspace.shell_succeeded.store(true, Ordering::SeqCst);
        }
        ShellOutcome::Lost => {
            workspace.shell_lost.store(true, Ordering::SeqCst);
        }
    }
}

/// ACP's `plan` update: the whole list as `{content, priority, status}`
/// entries. Cursor sends one only from its CreatePlan tool, and a plan without
/// todos arrives as one `high`-priority entry holding the plan's name — Cursor
/// marks real todos `medium` — which is a title, not a list, so it is dropped.
fn plan_line(update: &Value) -> Option<Value> {
    let entries = update.get("entries")?.as_array()?;
    let names_the_plan_only = matches!(
        entries.as_slice(),
        [only] if only.get("priority").and_then(Value::as_str) == Some("high")
    );
    if entries.is_empty() || names_the_plan_only {
        return None;
    }
    Some(json!({ "type": "plan", "entries": entries }))
}

fn content_text(update: &Value) -> Option<String> {
    update
        .pointer("/content/text")
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// The one-shot stream wraps each tool in a kind-named object (`shell`,
/// `readToolCall`, …) that the normalizer uses as the display name. Map ACP's
/// `kind` onto the closest one-shot names so chat cards render the same.
///
/// `kind` is a coarse ACP bucket — everything outside read/edit/execute lands
/// in `other`, which is what a sub-agent launch reports. Cursor still names
/// the real tool in `rawInput._toolName` (`task` for a sub-agent), so prefer
/// that: it's what makes the chat row read "Started agent …" instead of a
/// nameless "other".
fn tool_key(update: &Value) -> String {
    if let Some(name) = update
        .pointer("/rawInput/_toolName")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
    {
        return name.to_string();
    }
    match update.get("kind").and_then(Value::as_str) {
        Some("execute") => "shell".to_string(),
        Some(kind) if !kind.is_empty() => kind.to_string(),
        _ => "tool_call".to_string(),
    }
}

/// An MCP call's real name and arguments. Cursor reports them as
/// `rawInput: {providerIdentifier, toolName, args}`; naming the row
/// `mcp__<server>__<tool>` matches what Claude's own stream shows.
fn mcp_identity(update: &Value) -> Option<(String, Value)> {
    let raw_input = update.get("rawInput")?;
    let server = raw_input
        .get("providerIdentifier")
        .and_then(Value::as_str)?;
    let tool = raw_input.get("toolName").and_then(Value::as_str)?;
    let args = raw_input.get("args").cloned().unwrap_or_else(|| json!({}));
    Some((format!("mcp__{server}__{tool}"), args))
}

/// A `tool_call` that names nothing yet: no arguments and no location. Cursor
/// opens every tool this way, whatever its kind, and names it in the following
/// `tool_call_update`.
fn is_placeholder(update: &Value) -> bool {
    non_empty_object(update.get("rawInput")).is_none() && location_paths(update).is_empty()
}

fn non_empty_object(value: Option<&Value>) -> Option<&Map<String, Value>> {
    value
        .and_then(Value::as_object)
        .filter(|fields| !fields.is_empty())
}

/// Give a tool's arguments the file it says it is about to touch, unless they
/// already name one. Returns whether anything was added.
fn adopt_location_path(args: &mut Value, update: &Value) -> bool {
    let paths = location_paths(update);
    let Some(path) = paths.first() else {
        return false;
    };
    let Some(args) = args.as_object_mut() else {
        return false;
    };
    args.entry("path")
        .or_insert_with(|| Value::String(path.clone()));
    if paths.len() > 1 {
        args.entry("paths")
            .or_insert_with(|| Value::Array(paths.into_iter().map(Value::String).collect()));
    }
    true
}

/// The files a tool says it is about to touch. It is how Cursor names the
/// target of a read or an edit whose `rawInput` has not arrived.
fn location_paths(update: &Value) -> Vec<String> {
    let Some(locations) = update.get("locations").and_then(Value::as_array) else {
        return Vec::new();
    };
    locations
        .iter()
        .filter_map(|location| location.get("path").and_then(Value::as_str))
        .filter(|path| !path.is_empty())
        .map(str::to_string)
        .collect()
}

/// Fold the diff a completed write reports into the tool's arguments, where
/// the chat's file-change card reads it.
///
/// ACP carries it as `content: [{type:"diff", path, oldText, newText}]`, and
/// Cursor sends the file's *whole* text on both sides, so the pair becomes a
/// unified diff rather than a before/after the chat would render as a file
/// where every line changed.
fn merge_written_diff(args: &mut Value, update: &Value) {
    let Some(args) = args.as_object_mut() else {
        return;
    };
    let Some(entry) = update
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|item| item.get("type").and_then(Value::as_str) == Some("diff"))
    else {
        return;
    };
    let path = entry
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let old_text = entry.get("oldText").and_then(Value::as_str).unwrap_or("");
    let new_text = entry.get("newText").and_then(Value::as_str).unwrap_or("");
    if !path.is_empty() {
        args.entry("path")
            .or_insert_with(|| Value::String(path.to_string()));
    }
    // A delete reports the removed path as its own "old text" and nothing as
    // its new one. There is no content behind that, so it gets no diff. Stamp
    // the operation because Cursor can still name the enclosing tool `edit`.
    if new_text.is_empty() && old_text == path {
        args.insert("operation".to_string(), Value::String("delete".to_string()));
        return;
    }
    let (before, after) = match created_file_text(old_text, new_text) {
        Some(created) => {
            args.insert("operation".to_string(), Value::String("create".to_string()));
            ("", created)
        }
        None => (old_text, new_text),
    };
    if let Some(diff) = unified_diff(before, after, DEFAULT_CONTEXT, MAX_DIFF_BYTES) {
        args.insert("unified_diff".to_string(), Value::String(diff));
    }
}

/// The content of a newly created file, when that is what the diff describes.
///
/// Cursor writes a create as unified-diff header lines with one marker
/// character eaten: `oldText` is the literal `-- /dev/null` and `newText`
/// opens with `++ b/<path>` before the file's actual lines. Passed through as
/// text, those two lines would render as a deleted `- /dev/null` and an added
/// `+ b/<path>` at the top of a brand new file.
fn created_file_text<'a>(old_text: &str, new_text: &'a str) -> Option<&'a str> {
    if !matches!(old_text.trim_end(), "-- /dev/null" | "--- /dev/null") {
        return None;
    }
    let is_header = |line: &str| line.starts_with("++ b/") || line.starts_with("+++ b/");
    Some(match new_text.split_once('\n') {
        Some((header, body)) if is_header(header) => body,
        None if is_header(new_text) => "",
        _ => new_text,
    })
}

fn title_args(update: &Value) -> Value {
    match update.get("title").and_then(Value::as_str) {
        Some(title) => json!({ "title": title }),
        None => json!({}),
    }
}

fn is_terminal_status(update: &Value) -> bool {
    matches!(
        update.get("status").and_then(Value::as_str),
        Some("completed" | "failed" | "cancelled" | "canceled" | "interrupted")
    )
}

struct AcpTurnHandle {
    client: Arc<AcpClient>,
    acp_session_id: String,
    disposed: AtomicBool,
    done_rx: watch::Receiver<bool>,
}

impl ProviderRuntimeHandle for AcpTurnHandle {
    fn accepts_input(&self) -> bool {
        false
    }

    fn disposed(&self) -> bool {
        self.disposed.load(Ordering::SeqCst)
    }

    fn send_input(&self, _input: &str) {
        // Follow-ups relaunch through the pool (session/prompt on the warm
        // process); nothing streams over this handle.
    }

    fn resize(&self, _cols: u16, _rows: u16) {}

    fn terminate<'a>(&'a self) -> BoxFuture<'a, ArgmaxResult<()>> {
        Box::pin(async move {
            self.disposed.store(true, Ordering::SeqCst);
            let mut done_rx = self.done_rx.clone();
            if *done_rx.borrow() {
                return Ok(());
            }
            // Cancel the in-flight prompt; the agent answers it with
            // stopReason "cancelled". The warm process stays alive for the
            // next turn.
            self.client.notify(
                "session/cancel",
                json!({ "sessionId": self.acp_session_id }),
            );
            // A timeout here means the prompt is still running: the caller
            // (archive, "Send now") must not treat the turn as stopped and go
            // on to remove the worktree or issue a second prompt.
            if tokio::time::timeout(CANCEL_WAIT, done_rx.wait_for(|done| *done))
                .await
                .is_err()
            {
                return Err(ArgmaxError::service(
                    "ACP_CANCEL_TIMEOUT",
                    "Timed out waiting for the cancelled cursor ACP turn to stop.",
                ));
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::model_catalogue::ModelId;
    use crate::providers::normalizer::{
        normalize_provider_event, NormalizerSessionContext, ProviderOutputEvent,
    };
    use argmax_store::events::PersistTimelineEventInput;

    fn update(value: Value) -> Value {
        json!({ "sessionId": "acp-1", "update": value })
    }

    fn launch_input(model_id: &str) -> ProviderLaunchInput {
        ProviderLaunchInput {
            provider: ProviderId::Cursor,
            session_id: "s".into(),
            workspace_path: "/tmp".into(),
            prompt: "p".into(),
            model_label: model_id.into(),
            model_id: ModelId::resolve(ProviderId::Cursor, model_id),
            reasoning_effort: None,
            fast_mode: false,
            resume_conversation_id: None,
            resume_fork: false,
            continuity: None,
            permission_mode: PermissionMode::AutoApprove,
            agent_mode: AgentMode::Auto,
            cols: 80,
            rows: 24,
        }
    }

    #[test]
    fn thought_chunks_become_thinking_deltas() {
        let mut translation = TurnTranslation::default();
        let lines = translation.translate(&update(json!({
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": "Consider the repo" },
        })));
        assert_eq!(
            lines,
            vec![json!({ "type": "thinking", "subtype": "delta", "text": "Consider the repo" })]
        );
    }

    #[test]
    fn message_chunks_accumulate_into_cumulative_assistant_text() {
        let mut translation = TurnTranslation::default();
        let first = translation.translate(&update(json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "Hello" },
        })));
        let second = translation.translate(&update(json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": ", world" },
        })));
        assert_eq!(first[0]["message"], "Hello");
        assert_eq!(second[0]["message"], "Hello, world");
        // timestamp_ms marks the text as cumulative for the normalizer and
        // must strictly increase.
        assert!(second[0]["timestamp_ms"].as_u64() > first[0]["timestamp_ms"].as_u64());
    }

    #[test]
    fn execute_tool_calls_map_to_shell_rows() {
        let mut translation = TurnTranslation::default();
        let started = translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "title": "`echo hi`",
            "kind": "execute",
            "status": "pending",
            "rawInput": { "command": "echo hi" },
        })));
        assert_eq!(started[0]["subtype"], "started");
        assert_eq!(
            started[0]["tool_call"]["shell"]["args"]["command"],
            "echo hi"
        );

        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "rawOutput": { "output": "hi" },
        })));
        assert_eq!(completed[0]["subtype"], "completed");
        assert_eq!(completed[0]["status"], "completed");
        assert_eq!(
            completed[0]["tool_call"]["shell"]["args"]["command"],
            "echo hi"
        );
        assert_eq!(completed[0]["tool_call"]["shell"]["result"]["output"], "hi");
        assert!(matches!(
            shell_outcome(false, &completed[0]),
            ShellOutcome::Succeeded
        ));
    }

    #[test]
    fn a_shell_that_stops_returning_output_retires_the_warm_process() {
        let mut translation = TurnTranslation::default();
        translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "kind": "execute",
            "rawInput": { "command": "echo hi" },
        })));
        let silent = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
        })));
        // The first shell on a process may be a rejection. That has the same
        // shape and must not throw the process away.
        assert!(matches!(
            shell_outcome(false, &silent[0]),
            ShellOutcome::Ignore
        ));
        // Once a shell has returned output, the next one with none means the
        // persistent cwd is gone.
        assert!(matches!(
            shell_outcome(true, &silent[0]),
            ShellOutcome::Lost
        ));

        translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-2",
            "kind": "execute",
            "rawInput": { "command": "echo more" },
        })));
        let cancelled = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-2",
            "status": "cancelled",
        })));
        assert!(matches!(
            shell_outcome(true, &cancelled[0]),
            ShellOutcome::Ignore
        ));
    }

    #[test]
    fn cancelled_tool_calls_complete_with_their_status() {
        let mut translation = TurnTranslation::default();
        translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "kind": "execute",
            "rawInput": { "command": "npm test" },
        })));
        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "cancelled",
        })));
        assert_eq!(completed[0]["subtype"], "completed");
        assert_eq!(completed[0]["status"], "cancelled");
    }

    #[test]
    fn mcp_calls_are_named_by_the_update_that_identifies_them() {
        // Recorded from `cursor-agent acp`: the call opens as a nameless
        // "MCP: tool" placeholder and is identified by the next update.
        let mut translation = TurnTranslation::default();
        let placeholder = translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "title": "MCP: tool",
            "kind": "other",
            "status": "pending",
            "rawInput": {},
        })));
        assert!(
            placeholder.is_empty(),
            "a nameless row would read as an anonymous 'other' tool"
        );

        let named = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "title": "argmax: session_list",
            "rawInput": {
                "providerIdentifier": "argmax",
                "toolName": "session_list",
                "args": { "all": true },
            },
        })));
        assert_eq!(named.len(), 1);
        assert_eq!(named[0]["subtype"], "started");
        assert_eq!(
            named[0]["tool_call"]["mcp__argmax__session_list"]["args"]["all"],
            json!(true)
        );

        // The in-progress update does not repeat the row.
        assert!(translation
            .translate(&update(json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "tool-1",
                "status": "in_progress",
            })))
            .is_empty());

        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "rawOutput": { "success": true },
        })));
        assert_eq!(completed.len(), 1);
        assert_eq!(
            completed[0]["tool_call"]["mcp__argmax__session_list"]["result"]["success"],
            json!(true)
        );
    }

    #[test]
    fn a_nameless_tool_that_is_never_identified_still_reports_a_pair() {
        let mut translation = TurnTranslation::default();
        assert!(translation
            .translate(&update(json!({
                "sessionUpdate": "tool_call",
                "toolCallId": "tool-1",
                "kind": "other",
                "status": "pending",
                "rawInput": {},
            })))
            .is_empty());
        let lines = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
        })));
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["subtype"], "started");
        assert_eq!(lines[1]["subtype"], "completed");
    }

    #[test]
    fn subagent_launches_keep_their_tool_name_instead_of_the_other_kind() {
        let mut translation = TurnTranslation::default();
        let started = translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "kind": "other",
            "status": "pending",
            "rawInput": {
                "_toolName": "task",
                "description": "Sync docs with code changes",
                "prompt": "Review the docs",
                "subagentType": "general",
            },
        })));
        assert_eq!(
            started[0]["tool_call"]["task"]["args"]["description"],
            "Sync docs with code changes"
        );

        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "rawOutput": { "success": true },
        })));
        assert_eq!(
            completed[0]["tool_call"]["task"]["result"]["success"],
            json!(true)
        );
    }

    #[test]
    fn translated_acp_task_completion_normalizes_into_agent_lifecycle() {
        let mut translation = TurnTranslation::default();
        let started = translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "call-acp",
            "kind": "other",
            "status": "pending",
            "rawInput": {
                "_toolName": "task",
                "description": "Review ACP",
                "prompt": "Inspect the adapter",
            },
        })));
        let started = with_acp_session_id(started.into_iter().next().unwrap(), "native-parent");
        assert_eq!(started["session_id"], "native-parent");

        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-acp",
            "status": "completed",
            "rawOutput": { "success": {
                "agentId": "native-child",
                "conversationSteps": [{
                    "assistantMessage": { "text": "Adapter reviewed" }
                }]
            }},
        })));
        let completed = with_acp_session_id(completed.into_iter().next().unwrap(), "native-parent");
        let mut context = NormalizerSessionContext::default();
        let output = ProviderOutputEvent {
            session_id: "argmax-session".to_string(),
            stream: ProviderOutputStream::Stdout,
            message: completed.to_string(),
            created_at: "2026-09-07T12:00:00.000Z".to_string(),
        };
        let normalized = normalize_provider_event(ProviderId::Cursor, &output, &mut context);

        let lifecycle = normalized
            .events
            .iter()
            .filter(|event| event.r#type.starts_with("agent."))
            .collect::<Vec<_>>();
        assert_eq!(lifecycle.len(), 2);
        assert_eq!(lifecycle[0].r#type, "agent.started");
        assert_eq!(
            lifecycle[0].payload["providerParentConversationId"],
            "native-parent"
        );
        assert_eq!(
            lifecycle[0].payload["providerChildSessionId"],
            "native-child"
        );
        assert_eq!(lifecycle[0].payload["agentRunId"], "call-acp");
        assert_eq!(lifecycle[1].r#type, "agent.completed");
        assert_eq!(lifecycle[1].message, "Adapter reviewed");
    }

    // Captured from `cursor-agent acp` 2026.09.08: an edit opens nameless,
    // is named one update later, and reports the file's whole text before and
    // after on completion. Every one of those three was being dropped, which
    // is what left the chat showing "Edited file" with no path and no diff.
    #[test]
    fn an_edit_reports_its_path_and_the_lines_it_changed() {
        let mut translation = TurnTranslation::default();
        assert!(
            translation
                .translate(&update(json!({
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tool-1",
                    "title": "Edit File",
                    "kind": "edit",
                    "status": "pending",
                    "rawInput": {},
                })))
                .is_empty(),
            "the opening line names no file, so it draws no row"
        );

        let started = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "title": "Edit `/repo/greet.ts`",
            "rawInput": { "path": "/repo/greet.ts" },
            "locations": [{ "path": "/repo/greet.ts" }],
        })));
        assert_eq!(started.len(), 1);
        assert_eq!(started[0]["subtype"], "started");
        assert_eq!(
            started[0]["tool_call"]["edit"]["args"]["path"],
            "/repo/greet.ts"
        );

        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "content": [{
                "type": "diff",
                "path": "/repo/greet.ts",
                "oldText": "export function greet() {\n  return \"hello\";\n}\n",
                "newText": "export function greet() {\n  return \"hi there\";\n}\n",
            }],
        })));
        assert_eq!(completed.len(), 1);
        let args = &completed[0]["tool_call"]["edit"]["args"];
        assert_eq!(args["path"], "/repo/greet.ts");
        assert_eq!(
            args["unified_diff"],
            json!(
                "@@ -1,3 +1,3 @@\n export function greet() {\n-  return \"hello\";\n+  return \"hi there\";\n }"
            )
        );
    }

    // Cursor writes a create as unified-diff header lines with one marker
    // character eaten, so the body has to be recovered from behind them.
    #[test]
    fn a_created_file_is_an_addition_not_a_diff_of_its_own_header_lines() {
        let mut translation = TurnTranslation::default();
        translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "kind": "edit",
            "rawInput": { "path": "/repo/note.txt" },
        })));
        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "content": [{
                "type": "diff",
                "path": "/repo/note.txt",
                "oldText": "-- /dev/null",
                "newText": "++ b//repo/note.txt\nalpha\nbeta",
            }],
        })));
        assert_eq!(
            completed[0]["tool_call"]["edit"]["args"]["unified_diff"],
            json!("@@ -0,0 +1,2 @@\n+alpha\n+beta")
        );
    }

    // A delete reports the removed path as its own "old text". There is no
    // content behind that, and inventing a one-line diff out of it would put
    // the file's own name on screen as a deleted line.
    #[test]
    fn a_deleted_file_carries_no_diff() {
        let mut translation = TurnTranslation::default();
        translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "kind": "delete",
            "rawInput": { "path": "/repo/keep.txt" },
        })));
        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "content": [{
                "type": "diff",
                "path": "/repo/keep.txt",
                "oldText": "/repo/keep.txt",
                "newText": "",
            }],
        })));
        let args = &completed[0]["tool_call"]["delete"]["args"];
        assert_eq!(args["path"], "/repo/keep.txt");
        assert_eq!(args["operation"], "delete");
        assert!(args.get("unified_diff").is_none());
    }

    #[test]
    fn an_empty_created_file_still_carries_its_operation() {
        let mut translation = TurnTranslation::default();
        translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "kind": "edit",
            "rawInput": { "path": "/repo/empty.txt" },
        })));
        let completed = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "content": [{
                "type": "diff",
                "path": "/repo/empty.txt",
                "oldText": "-- /dev/null",
                "newText": "++ b//repo/empty.txt",
            }],
        })));
        let args = &completed[0]["tool_call"]["edit"]["args"];
        assert_eq!(args["path"], "/repo/empty.txt");
        assert_eq!(args["operation"], "create");
        assert!(args.get("unified_diff").is_none());
    }

    #[test]
    fn a_read_is_named_by_the_location_it_touches() {
        let mut translation = TurnTranslation::default();
        translation.translate(&update(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "title": "Read File",
            "kind": "read",
            "rawInput": {},
        })));
        let started = translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "locations": [{ "path": "/repo/greet.ts" }, { "path": "/repo/types.ts" }],
        })));
        assert_eq!(
            started[0]["tool_call"]["read"]["args"]["path"],
            "/repo/greet.ts"
        );
        assert_eq!(
            started[0]["tool_call"]["read"]["args"]["paths"],
            json!(["/repo/greet.ts", "/repo/types.ts"])
        );
    }

    #[test]
    fn unknown_updates_translate_to_nothing() {
        let mut translation = TurnTranslation::default();
        for kind in [
            "user_message_chunk",
            "available_commands_update",
            "current_mode_update",
            "session_info_update",
        ] {
            assert!(translation
                .translate(&update(json!({ "sessionUpdate": kind })))
                .is_empty());
        }
    }

    fn normalize_lines(lines: Vec<Value>) -> Vec<PersistTimelineEventInput> {
        let mut context = NormalizerSessionContext::default();
        lines
            .into_iter()
            .flat_map(|line| {
                let output = ProviderOutputEvent {
                    session_id: "argmax-session".to_string(),
                    stream: ProviderOutputStream::Stdout,
                    message: with_acp_session_id(line, "acp-1").to_string(),
                    created_at: "2026-09-25T12:00:00.000Z".to_string(),
                };
                normalize_provider_event(ProviderId::Cursor, &output, &mut context).events
            })
            .collect()
    }

    fn todo_items(events: &[PersistTimelineEventInput]) -> Vec<Value> {
        let todos: Vec<_> = events
            .iter()
            .filter(|event| event.r#type == "todo.updated")
            .collect();
        assert_eq!(todos.len(), 1, "exactly one todo.updated");
        todos[0].payload["items"].as_array().unwrap().clone()
    }

    /// Captured from cursor-agent 2026.09.23 over ACP: the list streams into
    /// `rawInput` one item per update after a nameless-but-named opening.
    #[test]
    fn an_acp_todo_call_publishes_its_whole_list_once() {
        let mut translation = TurnTranslation::default();
        let todo = |id: &str, status: &str| json!({ "id": id, "content": id, "status": status });
        let mut lines = translation.translate(&update(json!({
            "sessionUpdate": "tool_call", "toolCallId": "tool_t", "title": "Update TODOs",
            "kind": "other", "status": "pending", "rawInput": { "_toolName": "updateTodos" },
        })));
        assert!(lines.is_empty(), "the opening line carries no list");
        for todos in [
            json!([todo("alpha", "TODO_STATUS_COMPLETED")]),
            json!([
                todo("alpha", "TODO_STATUS_COMPLETED"),
                todo("beta", "TODO_STATUS_IN_PROGRESS")
            ]),
        ] {
            lines.extend(translation.translate(&update(json!({
                "sessionUpdate": "tool_call_update", "toolCallId": "tool_t",
                "rawInput": { "_toolName": "updateTodos", "todos": todos, "merge": true },
            }))));
        }
        lines.extend(translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "tool_t", "status": "in_progress",
        }))));
        assert!(lines.is_empty(), "no row until the call completes");
        lines.extend(translation.translate(&update(json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "tool_t", "status": "completed",
        }))));
        assert_eq!(lines.len(), 2);

        let events = normalize_lines(lines);
        let todos: Vec<_> = events
            .iter()
            .filter(|event| event.r#type == "todo.updated")
            .collect();
        assert_eq!(todos.len(), 1);
        assert_eq!(todos[0].payload["mode"], "merge");
        assert_eq!(
            todos[0].payload["items"],
            json!([
                { "id": "alpha", "text": "alpha", "status": "done" },
                { "id": "beta", "text": "beta", "status": "active" },
            ])
        );
    }

    #[test]
    fn a_plan_update_is_a_todo_snapshot() {
        let mut translation = TurnTranslation::default();
        let lines = translation.translate(&update(json!({
            "sessionUpdate": "plan",
            "entries": [
                { "content": "Add the migration", "priority": "medium", "status": "completed" },
                { "content": "Wire the handler", "priority": "medium", "status": "in_progress" },
            ],
        })));
        let events = normalize_lines(lines);
        assert_eq!(
            todo_items(&events),
            vec![
                json!({ "id": null, "text": "Add the migration", "status": "done" }),
                json!({ "id": null, "text": "Wire the handler", "status": "active" }),
            ]
        );
        assert_eq!(events[0].payload["mode"], "snapshot");
    }

    /// Captured live: a CreatePlan without todos sends its own name as the
    /// only entry, at the `high` priority Cursor gives nothing else.
    #[test]
    fn a_plan_that_only_names_itself_publishes_nothing() {
        let mut translation = TurnTranslation::default();
        for entries in [
            json!([{ "content": "Color preference probe", "priority": "high", "status": "pending" }]),
            json!([]),
        ] {
            assert!(translation
                .translate(&update(
                    json!({ "sessionUpdate": "plan", "entries": entries })
                ))
                .is_empty());
        }
    }

    fn ask_params() -> Value {
        json!({
            "toolCallId": "tool_ask",
            "questions": [{
                "id": "color",
                "prompt": "Which color?",
                "options": [{ "id": "r", "label": "Red" }, { "id": "b", "label": "Blue" }],
                "allowMultiple": false,
            }],
        })
    }

    #[test]
    fn a_cursor_question_becomes_a_blocking_question_card() {
        let params = question_service_params(&ask_params(), "acp-1", "invocation-1", "0");
        assert_eq!(
            params,
            json!({
                "provider": "cursor",
                "isBlocking": true,
                "itemId": "tool_ask",
                "threadId": "acp-1",
                "turnId": "invocation-1",
                "questions": [{
                    "id": "color",
                    "header": "Clarifying Questions",
                    "question": "Which color?",
                    "options": [{ "label": "Red" }, { "label": "Blue" }],
                    "multiSelect": false,
                }],
            })
        );
    }

    #[test]
    fn answers_map_back_to_cursors_option_ids() {
        let answered = cursor_question_outcome(
            &ask_params(),
            &json!({ "answers": { "color": { "answers": ["Blue"] } } }),
        );
        assert_eq!(
            answered,
            json!({ "outcome": { "outcome": "answered", "answers": [
                { "questionId": "color", "selectedOptionIds": ["b"] }
            ] } })
        );

        let dismissed = cursor_question_outcome(&ask_params(), &json!({ "answers": {} }));
        assert_eq!(dismissed["outcome"]["outcome"], "skipped");

        let typed = cursor_question_outcome(
            &ask_params(),
            &json!({ "answers": { "color": { "answers": ["user_note: teal"] } } }),
        );
        assert_eq!(typed["outcome"]["outcome"], "skipped");
        assert!(typed["outcome"]["reason"]
            .as_str()
            .unwrap()
            .contains("teal"));
        assert!(!typed["outcome"]["reason"]
            .as_str()
            .unwrap()
            .contains("user_note"));
    }

    #[test]
    fn eligibility_covers_all_cursor_models_except_forks() {
        let mut input = launch_input("composer-2.5");
        assert!(is_acp_eligible(&input));
        input.model_id = ModelId::resolve(input.provider, "gpt-5.6-sol-medium");
        assert!(is_acp_eligible(&input));
        input.resume_fork = true;
        assert!(!is_acp_eligible(&input));
        input.resume_fork = false;
        input.provider = ProviderId::Claude;
        assert!(!is_acp_eligible(&input));
    }

    #[test]
    fn mcp_fingerprint_changes_with_project_config_content() {
        let home = tempfile::tempdir().expect("home");
        let workspace = tempfile::tempdir().expect("workspace");
        let cursor_dir = workspace.path().join(".cursor");
        std::fs::create_dir_all(&cursor_dir).expect("cursor dir");
        let config = cursor_dir.join("mcp.json");
        let fingerprint = || {
            cursor_mcp_fingerprint_in(
                home.path(),
                &home.path().join(".cursor"),
                workspace.path(),
                home.path(),
            )
        };

        let absent = fingerprint();
        std::fs::write(&config, r#"{"mcpServers":{}}"#).expect("empty config");
        let empty = fingerprint();
        std::fs::write(
            &config,
            r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp"}}}"#,
        )
        .expect("linear config");
        let with_linear = fingerprint();

        assert_ne!(absent, empty);
        assert_ne!(empty, with_linear);
        assert_eq!(with_linear, fingerprint());

        std::fs::write(
            &config,
            format!(
                r#"{{
                    "mcpServers": {{
                        "linear": {{ "url": "https://mcp.linear.app/mcp", "type": "http" }},
                        "argmax_session": {{
                            "command": "/Applications/Argmax.app/Contents/MacOS/argmax",
                            "args": ["mcp"],
                            "env": {{ "{SESSION_LAUNCH_TOKEN_ENV}": "temporary" }}
                        }}
                    }}
                }}"#
            ),
        )
        .expect("leased config");
        assert_eq!(
            with_linear,
            fingerprint(),
            "formatting and Argmax's temporary PTY lease are not user MCP changes"
        );
    }

    #[test]
    fn mcp_fingerprint_changes_when_a_server_is_authenticated() {
        let home = tempfile::tempdir().expect("home");
        let workspace = tempfile::tempdir().expect("workspace");
        let slug = cursor_project_slug(&workspace.path().to_string_lossy()).expect("slug");
        let project_dir = home.path().join("projects").join(slug);
        std::fs::create_dir_all(&project_dir).expect("cursor project dir");
        let auth = project_dir.join("mcp-auth.json");
        let fingerprint = || {
            cursor_mcp_fingerprint_in(home.path(), home.path(), workspace.path(), workspace.path())
        };

        let unauthenticated = fingerprint();
        std::fs::write(&auth, r#"{"linear":{"clientInfo":{"client_id":"c"}}}"#)
            .expect("registered client");
        assert_eq!(
            unauthenticated,
            fingerprint(),
            "a registered OAuth client without a grant changes nothing Cursor can serve"
        );

        std::fs::write(
            &auth,
            r#"{"linear":{"clientInfo":{"client_id":"c"},"tokens":{"access_token":"first","refresh_token":"r"}}}"#,
        )
        .expect("logged in");
        let authenticated = fingerprint();
        assert_ne!(unauthenticated, authenticated);

        std::fs::write(
            &auth,
            r#"{"linear":{"clientInfo":{"client_id":"c"},"tokens":{"access_token":"refreshed","refresh_token":"r2"}}}"#,
        )
        .expect("refreshed grant");
        assert_eq!(
            authenticated,
            fingerprint(),
            "rotating an access token must not recycle the warm process"
        );
    }

    #[test]
    fn cursor_data_dir_matches_the_environment_passed_to_the_child() {
        let environment = vec![(
            "CURSOR_DATA_DIR".to_owned(),
            "/tmp/custom-cursor-data".to_owned(),
        )];

        assert_eq!(
            cursor_data_dir_from_environment(&environment, Path::new("/tmp/home")),
            PathBuf::from("/tmp/custom-cursor-data")
        );
        assert_eq!(
            cursor_data_dir_from_environment(&[], Path::new("/tmp/home")),
            PathBuf::from("/tmp/home/.cursor")
        );
    }

    #[test]
    fn model_matching_ignores_the_configuration_cursor_advertises() {
        let mut input = launch_input("gpt-5.6-sol-medium");
        // A family matches whatever configuration its id carries: bare ids
        // today, bracketed presets from a client that lacks the capability.
        for advertised in [
            "gpt-5.6-sol[context=272k,reasoning=high,fast=false]",
            "gpt-5.6-sol[context=272k,reasoning=medium,fast=true]",
            "gpt-5.6-sol",
        ] {
            assert!(cursor_model_matches(advertised, &input), "{advertised}");
        }
        assert!(!cursor_model_matches(
            "gpt-5.6-luna[context=272k,reasoning=medium,fast=false]",
            &input
        ));
        input.model_id = ModelId::resolve(input.provider, "not-a-cursor-model");
        assert!(!cursor_model_matches("gpt-5.6-sol", &input));
    }

    #[test]
    fn new_cursor_rows_require_the_advertised_family() {
        for family in [
            "gemini-helium",
            "gpt-6.3-astra",
            "gpt-6.2-sol",
            "gpt-6.1-terra",
            "gpt-6-luna",
            "claude-fable-5-2",
            "claude-opus-5-6",
            "claude-sonnet-5-6",
        ] {
            let input = launch_input(&format!("{family}-medium"));
            assert!(cursor_model_matches(family, &input));
            assert!(cursor_model_matches(
                &format!("{family}[effort=high]"),
                &input
            ));
            let others = [
                json!({"modelId": "auto-smart"}),
                json!({"modelId": "claude-opus-5-5"}),
            ];
            assert!(matches!(
                advertised_cursor_model(&input, &others),
                Err(ArgmaxError::ServiceError { sub_code, message })
                    if sub_code == "ACP_MODEL_UNAVAILABLE" && message.contains(family)
            ));
            let offered = format!("{family}[effort=high]");
            let available = [others[0].clone(), json!({"modelId": offered})];
            assert_eq!(
                advertised_cursor_model(&input, &available).unwrap(),
                offered
            );
            assert!(!cursor_model_matches("claude-opus-5-5", &input));
        }
    }

    #[test]
    fn model_matching_maps_cursor_aliases_to_advertised_families() {
        let mut input = launch_input("grok-4.7-medium");
        assert!(cursor_model_matches(
            "grok-4.7[effort=xhigh,fast=true]",
            &input
        ));
        input.model_id = ModelId::resolve(input.provider, "cursor-grok-4.6-medium");
        assert!(cursor_model_matches(
            "grok-4.6[effort=high,fast=true]",
            &input
        ));
        input.model_id = ModelId::resolve(input.provider, "claude-opus-5-5-medium");
        assert!(cursor_model_matches(
            "claude-opus-5-5[effort=high,fast=false]",
            &input
        ));
        input.model_id = ModelId::resolve(input.provider, "claude-sonnet-5-5-medium");
        assert!(cursor_model_matches(
            "claude-sonnet-5-5[effort=high,fast=false]",
            &input
        ));
        assert!(!cursor_model_matches(
            "claude-opus-5[effort=high,fast=false]",
            &input
        ));
        // Every `auto-smart` entry maps onto the one variant Cursor lists,
        // whichever `optimize_for` the catalog entry names.
        input.model_id = ModelId::resolve(input.provider, "auto-smart[optimize_for=cost]");
        assert!(cursor_model_matches(
            "auto-smart[optimize_for=balanced]",
            &input
        ));
    }

    /// `configOptions` as Cursor answers selecting a model with the
    /// `parameterizedModelPicker` capability (cursor-agent 2026.09.26).
    fn options(model: &str) -> Vec<Value> {
        let select = |id: &str, category: &str, current: &str, values: &[&str]| {
            json!({
                "id": id,
                "category": category,
                "currentValue": current,
                "options": values.iter().map(|value| json!({ "value": value })).collect::<Vec<_>>(),
            })
        };
        let mut options = vec![select("mode", "mode", "agent", &["agent", "plan", "ask"])];
        match model {
            "composer-2.5" => {
                options.push(select("fast", "model_config", "false", &["false", "true"]))
            }
            "claude-opus-5-5" => options.extend([
                select("context", "model_config", "300k", &["300k", "1m"]),
                select(
                    "effort",
                    "thought_level",
                    "medium",
                    &["low", "medium", "high", "xhigh", "max"],
                ),
                select("fast", "model_config", "false", &["false", "true"]),
            ]),
            "claude-fable-5-1" => options.extend([
                select("thinking", "thought_level", "true", &["false", "true"]),
                select(
                    "effort",
                    "thought_level",
                    "high",
                    &["low", "medium", "high", "xhigh", "max"],
                ),
            ]),
            "grok-4.7" => options.extend([
                select(
                    "reasoning_effort",
                    "thought_level",
                    "high",
                    &["low", "medium", "high", "xhigh"],
                ),
                select("fast", "model_config", "false", &["false", "true"]),
            ]),
            "auto-smart" => options.push(select(
                "optimize_for",
                "model_config",
                "balanced",
                &["intelligence", "balanced", "cost"],
            )),
            _ => unreachable!(),
        }
        options
    }

    fn changes(model: &str, input: &ProviderLaunchInput) -> Vec<(String, String)> {
        cursor_option_changes(&options(model), input)
    }

    #[test]
    fn fast_follows_the_chats_fast_mode() {
        let mut input = launch_input("claude-opus-5-5-medium");
        assert!(changes("claude-opus-5-5", &input).is_empty());
        input.fast_mode = true;
        assert_eq!(
            changes("claude-opus-5-5", &input),
            [("fast".into(), "true".into())]
        );
    }

    #[test]
    fn composer_runs_fast_even_when_the_chat_asks_for_standard() {
        let input = launch_input("composer-2.5");
        assert!(!input.fast_mode);
        assert_eq!(
            changes("composer-2.5", &input),
            [("fast".into(), "true".into())]
        );
    }

    #[test]
    fn effort_lands_on_the_models_own_thought_level_option() {
        let mut input = launch_input("claude-opus-5-5-medium");
        input.reasoning_effort = Some(ReasoningEffort::Low);
        assert_eq!(
            changes("claude-opus-5-5", &input),
            [("effort".into(), "low".into())]
        );

        input.model_id = ModelId::resolve(input.provider, "grok-4.7-medium");
        input.reasoning_effort = Some(ReasoningEffort::Max);
        assert_eq!(
            changes("grok-4.7", &input),
            [("reasoning_effort".into(), "xhigh".into())],
            "an effort above the model's range clamps to its strongest level"
        );

        // Fable's on/off `thinking` switch shares the category and is left alone.
        input.reasoning_effort = Some(ReasoningEffort::Xhigh);
        assert_eq!(
            changes("claude-fable-5-1", &input),
            [("effort".into(), "xhigh".into())]
        );

        // No effort chosen keeps Cursor's default.
        input.reasoning_effort = None;
        assert!(changes("claude-opus-5-5", &input).is_empty());
    }

    #[test]
    fn auto_targets_the_catalog_entrys_optimize_for() {
        let input = launch_input("auto-smart[optimize_for=cost]");
        assert_eq!(
            changes("auto-smart", &input),
            [("optimize_for".into(), "cost".into())]
        );
    }

    #[test]
    fn effort_names_cover_both_extra_high_spellings() {
        assert_eq!(
            cursor_effort_value(ReasoningEffort::Xhigh, &["low", "high", "extra-high"]),
            Some("extra-high")
        );
        assert_eq!(
            cursor_effort_value(ReasoningEffort::Medium, &["low", "high", "max"]),
            Some("low")
        );
        assert_eq!(
            cursor_effort_value(ReasoningEffort::Low, &["high", "max"]),
            Some("high")
        );
        assert_eq!(
            cursor_effort_value(
                ReasoningEffort::Ultra,
                &["none", "low", "medium", "high", "xhigh", "max"]
            ),
            Some("max")
        );
    }
}
