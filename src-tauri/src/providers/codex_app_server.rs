//! Native Codex app-server transport.
//!
//! The installed Codex CLI publishes this protocol through
//! `codex app-server generate-json-schema`. This module intentionally keeps
//! the wire values as JSON rather than copying the large generated type graph:
//! Argmax uses four client methods, translates the documented v2 lifecycle
//! notifications into the existing `codex exec --json` event shape, and
//! answers every server request so Codex can never wait on an unsupported UI.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, SystemTime};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::MissedTickBehavior;
use uuid::Uuid;

use super::adapters::codex_effort_value;
use super::normalizer::ProviderOutputStream;
use super::runtime::{
    BoxFuture, EventCallback, ProviderRuntimeEvent, ProviderRuntimeEventType, ProviderRuntimeHandle,
};
use super::{mcp_injection, prompt_gate::PromptGate, ProviderLaunchInput};
use crate::approvals::service::ApprovalService;
use crate::questions::service::QuestionService;
use crate::session_control::{
    SessionLaunchProcessConfig, SESSION_LAUNCH_SOCKET_ENV, SESSION_LAUNCH_TOKEN_ENV,
};
use argmax_contracts::error::{ArgmaxError, ArgmaxResult};
#[cfg(test)]
use argmax_contracts::validation::AgentMode;
use argmax_contracts::validation::{PermissionMode, ProviderId};
use argmax_process::environment::build_provider_environment;
use argmax_store::sync::LockOrRecover;
use argmax_store::time::now_iso;

const RESPONSE_TIMEOUT: Duration = Duration::from_secs(20);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(5);
const COMPUTER_USE_PLUGIN: &str = "computer-use@openai-bundled";
const COMPUTER_USE_RUNTIME: &str = "unified-computer-use";
const COMPUTER_USE_SERVER: &str = "cua_repl";
const PLAN_MAINTENANCE_CONTEXT: &str = "Argmax displays update_plan as a live todo card. Once you create a plan, call update_plan whenever you finish a step and before starting the next step. Keep exactly one step in progress until the work is done, and do not batch completed statuses at the end.";

/// Launch one Codex turn over its native app-server protocol.
///
/// A process is scoped to the turn. Codex threads remain durable, so a later
/// turn resumes the provider conversation in a fresh app-server process. This
/// avoids leaving an idle daemon behind and gives the runtime handle exact
/// ownership of cancellation and cleanup.
pub async fn launch_turn(
    binary_path: &str,
    input: &ProviderLaunchInput,
    session_launch: Option<&SessionLaunchProcessConfig>,
    approvals: Arc<ApprovalService>,
    questions: Arc<QuestionService>,
    on_event: EventCallback,
    prompt_gate: &PromptGate,
) -> ArgmaxResult<Arc<dyn ProviderRuntimeHandle>> {
    let mut environment_overrides = vec![("NO_COLOR".to_string(), "1".to_string())];
    if let Some(config) = session_launch {
        environment_overrides.extend(config.env_pairs());
    }
    let provider_environment = build_provider_environment(environment_overrides);
    let computer_use_server = computer_use_server(&provider_environment);
    // Where this turn's children write their rollouts. See `live_children`.
    let trace_home = codex_home(&provider_environment).ok();
    let mut command = Command::new(binary_path);
    command
        // `update_plan` is Codex's todo list, and it is off unless the config
        // asks for it. Without this the model is told the tool does not exist
        // and the chat never sees a plan.
        .args([
            "app-server",
            "--stdio",
            "-c",
            "tools.update_plan.enabled=true",
            "-c",
            "tools.experimental_request_user_input.enabled=true",
            // Codex 0.156 searches a cached index by default; live search reads
            // the page as it is now, which is what a question about a release,
            // an outage, or current docs needs.
            "-c",
            r#"web_search="live""#,
        ])
        .current_dir(&input.workspace_path)
        .env_clear()
        .envs(provider_environment)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|error| {
        ArgmaxError::service(
            "CODEX_APP_SERVER_SPAWN_FAILED",
            format!("could not launch Codex app-server: {error}"),
        )
    })?;

    let stdin = child.stdin.take().ok_or_else(|| {
        ArgmaxError::service("CODEX_APP_SERVER_IO", "Codex app-server has no stdin")
    })?;
    let stdout = child.stdout.take().ok_or_else(|| {
        ArgmaxError::service("CODEX_APP_SERVER_IO", "Codex app-server has no stdout")
    })?;
    let stderr = child.stderr.take().ok_or_else(|| {
        ArgmaxError::service("CODEX_APP_SERVER_IO", "Codex app-server has no stderr")
    })?;

    let kill_on_app_exit = crate::util::process_control::KillOnAppExit::register(child.id());
    let child = Arc::new(tokio::sync::Mutex::new(child));
    let rpc = Arc::new(RpcPeer::new(stdin));
    let (incoming_tx, mut incoming_rx) = mpsc::unbounded_channel();
    tokio::spawn(read_protocol(
        BufReader::new(stdout),
        Arc::clone(&rpc),
        incoming_tx,
    ));
    spawn_stderr_reader(stderr, input.session_id.clone(), Arc::clone(&on_event));

    let initialized = async {
        rpc.request(
            "initialize",
            json!({
                "clientInfo": {
                    "name": "argmax",
                    "title": "Argmax",
                    "version": env!("CARGO_PKG_VERSION"),
                },
                "capabilities": { "experimentalApi": true },
            }),
        )
        .await?;
        rpc.notify("initialized", json!({})).await?;

        let thread_method = if input.resume_conversation_id.is_some() {
            if input.resume_fork {
                "thread/fork"
            } else {
                "thread/resume"
            }
        } else {
            "thread/start"
        };
        let thread_params = thread_params(input, session_launch, computer_use_server.as_ref());
        let fork_through = fork_last_turn_id(input);
        let thread_response = thread_handshake(
            &rpc,
            thread_method,
            thread_params,
            input.resume_conversation_id.is_some(),
            fork_through.is_some(),
        )
        .await?;
        let thread_id = thread_response
            .pointer("/thread/id")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                ArgmaxError::service(
                    "CODEX_APP_SERVER_PROTOCOL",
                    format!("{thread_method} returned no thread.id"),
                )
            })?
            .to_string();
        // An app-server that ignores `lastTurnId` would fork the latest turn
        // without saying so. Before any turn starts, ask the new thread where
        // it ends.
        if let Some(requested) = fork_through {
            verify_fork_end(&rpc, &thread_id, requested).await?;
        }

        // The app-server and thread are up while the checkpoint finishes;
        // the turn itself waits for it.
        prompt_gate.wait_before_prompt(&input.session_id).await?;
        let turn_id = if crate::providers::inputs::is_compact_command(&input.prompt) {
            // Compaction runs as its own turn, but `thread/compact/start`
            // answers `{}`: the turn id only arrives in `turn/started`.
            rpc.request("thread/compact/start", json!({ "threadId": thread_id }))
                .await?;
            compaction_turn_id(&mut incoming_rx, &thread_id).await?
        } else {
            let prompt = input.prompt.clone();
            let turn_response = rpc
                .request("turn/start", turn_params(input, &thread_id, prompt))
                .await?;
            turn_response
                .pointer("/turn/id")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArgmaxError::service(
                        "CODEX_APP_SERVER_PROTOCOL",
                        "turn/start returned no turn.id",
                    )
                })?
                .to_string()
        };
        Ok::<_, ArgmaxError>((thread_id, turn_id))
    }
    .await;

    let (thread_id, turn_id) = match initialized {
        Ok(ids) => ids,
        Err(error) => {
            let _ = crate::util::process_control::terminate_process_group_with_escalation(
                &mut *child.lock().await,
            )
            .await;
            return Err(error);
        }
    };

    emit(
        &on_event,
        &input.session_id,
        ProviderRuntimeEventType::StreamStarted,
        ProviderOutputStream::System,
        String::new(),
        None,
    );
    emit_line(
        &on_event,
        &input.session_id,
        // The turn id lets Argmax fork this thread exactly through this turn
        // later (continuity.rs).
        json!({ "type": "thread.started", "thread_id": thread_id, "turn_id": turn_id }),
    );
    emit_line(
        &on_event,
        &input.session_id,
        json!({
            "type": "turn_context",
            "model": input.model_id.as_str(),
            "reasoning_effort": effective_effort(input),
        }),
    );

    let (done_tx, done_rx) = watch::channel(false);
    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    let input_state = Arc::new(TurnInputState {
        compacting: AtomicBool::new(false),
        ingested: AtomicBool::new(false),
    });
    let handle = Arc::new(CodexTurnHandle {
        cancel: cancel_tx,
        disposed: AtomicBool::new(false),
        input: Arc::clone(&input_state),
        done_rx,
        rpc: Arc::clone(&rpc),
        thread_id: thread_id.clone(),
        turn_id: turn_id.clone(),
    });
    let session_id = input.session_id.clone();
    let invocation_id = Uuid::new_v4().to_string();
    let approvals: Arc<dyn NativeApprovalBroker> = approvals;
    let questions: Arc<dyn NativeQuestionBroker> = questions;
    tokio::spawn(async move {
        let _kill_on_app_exit = kill_on_app_exit;
        let mut translation = EventTranslation::default();
        let mut scope = TurnScope::new(&thread_id, &turn_id);
        let mut root_completion: Option<Value> = None;
        // Children the app-server never mentions stop the turn from ending
        // too, but nothing on the connection announces them finishing, so a
        // held turn re-reads them on a tick of its own.
        let mut recheck_children = tokio::time::interval(CHILD_RECHECK_INTERVAL);
        recheck_children.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let outcome = loop {
            let step = tokio::select! {
                _ = cancel_rx.changed() => {
                    let _ = tokio::time::timeout(Duration::from_secs(2), rpc.request("turn/interrupt", json!({"threadId":thread_id,"turnId":turn_id}))).await;
                    break Ok(true);
                }
                _ = recheck_children.tick(), if root_completion.is_some() => None,
                incoming = incoming_rx.recv() => match incoming {
                    Some(Incoming::Message(message)) => Some(message),
                    Some(Incoming::Closed(reason)) => break Err(reason),
                    None => break Err("Codex app-server event channel closed".to_string()),
                },
            };
            if let Some(message) = step {
                if message.get("id").is_some() && message.get("method").is_some() {
                    spawn_server_request(
                        message,
                        Arc::clone(&rpc),
                        Arc::clone(&approvals),
                        Arc::clone(&questions),
                        session_id.clone(),
                        invocation_id.clone(),
                        (thread_id.clone(), turn_id.clone()),
                    );
                    continue;
                }
                let Some(method) = message.get("method").and_then(Value::as_str) else {
                    continue;
                };
                let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
                let is_root = scope.observe(method, &params);
                if is_root {
                    input_state.observe(method, &params);
                    if method == "turn/completed" {
                        root_completion = Some(params);
                    } else {
                        for line in translation.translate(method, &params) {
                            emit_line(&on_event, &session_id, line);
                        }
                    }
                }
            }
            if let Some(completion) = root_completion.as_ref() {
                let status = completion
                    .pointer("/turn/status")
                    .and_then(Value::as_str)
                    .unwrap_or("failed");
                let waiting = status == "completed"
                    && (!scope.running_children.is_empty()
                        || live_children(trace_home.as_deref(), &thread_id).await);
                if !waiting {
                    for line in translation.translate("turn/completed", completion) {
                        emit_line(&on_event, &session_id, line);
                    }
                    break match status {
                        "completed" => Ok(false),
                        "interrupted" => Ok(true),
                        _ => Err(completion
                            .pointer("/turn/error/message")
                            .and_then(Value::as_str)
                            .unwrap_or("Codex turn failed")
                            .to_string()),
                    };
                }
            }
        };

        let _ = crate::util::process_control::terminate_process_group_with_escalation(
            &mut *child.lock().await,
        )
        .await;
        match outcome {
            Ok(cancelled) => emit(
                &on_event,
                &session_id,
                ProviderRuntimeEventType::Exit,
                ProviderOutputStream::System,
                if cancelled {
                    "Codex app-server turn cancelled."
                } else {
                    "Codex app-server turn completed."
                }
                .to_string(),
                Some(0),
            ),
            Err(error) => emit(
                &on_event,
                &session_id,
                ProviderRuntimeEventType::Error,
                ProviderOutputStream::System,
                format!("Codex app-server turn failed: {error}"),
                Some(1),
            ),
        }
        let _ = done_tx.send(true);
    });

    Ok(handle)
}

fn thread_params(
    input: &ProviderLaunchInput,
    session_launch: Option<&SessionLaunchProcessConfig>,
    computer_use_server: Option<&Value>,
) -> Value {
    let mut params = Map::new();
    params.insert("cwd".to_string(), json!(input.workspace_path));
    params.insert("model".to_string(), json!(input.model_id.as_str()));
    if let Some(resume_id) = &input.resume_conversation_id {
        params.insert("threadId".to_string(), json!(resume_id));
        // Fork through a selected turn, inclusive. Never combined with
        // `beforeTurnId`, which the schema forbids. The turns are asked for
        // afterwards (`verify_fork_end`) rather than hydrated here.
        if let Some(turn_id) = fork_last_turn_id(input) {
            params.insert("lastTurnId".to_string(), json!(turn_id));
            params.insert("excludeTurns".to_string(), json!(true));
        }
    }
    apply_permission_policy(&mut params, input, false);
    if let Some(config) = mcp_config(session_launch, computer_use_server) {
        params.insert("config".to_string(), config);
    }
    Value::Object(params)
}

/// The turn a fork must end at, when this launch forks at a selected turn.
fn fork_last_turn_id(input: &ProviderLaunchInput) -> Option<&str> {
    input
        .continuity
        .as_ref()
        .and_then(|continuity| continuity.fork_last_turn_id.as_deref())
        .filter(|_| input.resume_fork && input.resume_conversation_id.is_some())
}

/// Whether the server's refusal of a resume or fork says the conversation, or
/// the way of forking it, is not there: the only refusals a fresh start can
/// answer. A configuration or permission refusal is not one, and a good thread
/// must not be given up on over it.
fn refusal_means_unavailable(code: Option<i64>, message: &str, forking_at_turn: bool) -> bool {
    let message = message.to_lowercase();
    ["not found", "no rollout", "no such", "does not exist", "unknown thread"]
        .iter()
        .any(|needle| message.contains(needle))
        // JSON-RPC method-not-found and invalid-params: an older build that
        // does not know `lastTurnId` or `excludeTurns`.
        || (forking_at_turn && matches!(code, Some(-32601 | -32602)))
}

/// `thread/start`, `thread/resume` or `thread/fork`. A refusal that says the
/// conversation is unavailable arrives before any turn exists, so the caller
/// may retry fresh. A timeout or a closed pipe says nothing about admission and
/// keeps its ordinary error.
async fn thread_handshake(
    rpc: &RpcPeer,
    method: &str,
    params: Value,
    resuming: bool,
    forking_at_turn: bool,
) -> ArgmaxResult<Value> {
    match rpc.request_outcome(method, params).await {
        Ok(response) => Ok(response),
        Err(RequestError::Refused { message, code })
            if resuming && refusal_means_unavailable(code, &message, forking_at_turn) =>
        {
            Err(ArgmaxError::service(
                super::continuity::RESUME_REJECTED,
                message,
            ))
        }
        Err(RequestError::Refused { message, .. }) => {
            Err(ArgmaxError::service("CODEX_APP_SERVER_RPC", message))
        }
        Err(RequestError::Other(error)) => Err(error),
    }
}

/// The forked thread must end at the requested turn. Anything else, including a
/// build without `thread/turns/list`, is a rejection: a fresh conversation from
/// the visible history is exact, and a silently longer fork is not.
async fn verify_fork_end(rpc: &RpcPeer, thread_id: &str, requested: &str) -> ArgmaxResult<()> {
    let listed = thread_handshake(
        rpc,
        "thread/turns/list",
        json!({ "threadId": thread_id, "limit": 1 }),
        true,
        true,
    )
    .await?;
    let newest = listed.pointer("/data/0/id").and_then(Value::as_str);
    if newest == Some(requested) {
        return Ok(());
    }
    Err(ArgmaxError::service(
        super::continuity::RESUME_REJECTED,
        format!(
            "the forked thread ends at {} instead of the selected turn",
            newest.unwrap_or("no turn")
        ),
    ))
}

/// Waits for the `turn/started` that `thread/compact/start` produces and
/// returns its turn id. A closed connection or a silent server is an error, so
/// a compact that never begins cannot leave the chat running forever.
async fn compaction_turn_id(
    incoming_rx: &mut mpsc::UnboundedReceiver<Incoming>,
    thread_id: &str,
) -> ArgmaxResult<String> {
    let wait = async {
        loop {
            match incoming_rx.recv().await {
                Some(Incoming::Message(message)) => {
                    if message.get("method").and_then(Value::as_str) != Some("turn/started") {
                        continue;
                    }
                    let params = message.get("params");
                    let same_thread = params
                        .and_then(|params| params.get("threadId"))
                        .and_then(Value::as_str)
                        == Some(thread_id);
                    let turn_id = params
                        .and_then(|params| params.pointer("/turn/id"))
                        .and_then(Value::as_str);
                    if let (true, Some(turn_id)) = (same_thread, turn_id) {
                        return Ok(turn_id.to_string());
                    }
                }
                Some(Incoming::Closed(reason)) => {
                    return Err(ArgmaxError::service("CODEX_APP_SERVER_IO", reason))
                }
                None => {
                    return Err(ArgmaxError::service(
                        "CODEX_APP_SERVER_IO",
                        "Codex app-server event channel closed",
                    ))
                }
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(30), wait)
        .await
        .map_err(|_| {
            ArgmaxError::service(
                "CODEX_APP_SERVER_PROTOCOL",
                "Codex did not start compacting the conversation",
            )
        })?
}

fn turn_params(input: &ProviderLaunchInput, thread_id: &str, prompt: String) -> Value {
    let mut params = Map::from_iter([
        ("threadId".to_string(), json!(thread_id)),
        (
            "input".to_string(),
            json!([{ "type": "text", "text": prompt }]),
        ),
        ("cwd".to_string(), json!(input.workspace_path)),
        ("model".to_string(), json!(input.model_id.as_str())),
        ("summary".to_string(), json!("auto")),
        (
            "additionalContext".to_string(),
            json!({
                "argmax.todo-card": {
                    "kind": "application",
                    "value": PLAN_MAINTENANCE_CONTEXT,
                }
            }),
        ),
    ]);
    if let Some(effort) = effective_effort(input) {
        params.insert("effort".to_string(), json!(effort));
    }
    if input.fast_mode {
        params.insert("serviceTier".to_string(), json!("priority"));
    }
    apply_permission_policy(&mut params, input, true);
    Value::Object(params)
}

fn apply_permission_policy(
    params: &mut Map<String, Value>,
    input: &ProviderLaunchInput,
    is_turn: bool,
) {
    match input.permission_mode {
        PermissionMode::ProviderDefaults => {}
        PermissionMode::AutoApprove => {
            params.insert("approvalPolicy".to_string(), json!("on-request"));
            params.insert("approvalsReviewer".to_string(), json!("auto_review"));
            if is_turn {
                params.insert(
                    "sandboxPolicy".to_string(),
                    json!({ "type": "dangerFullAccess" }),
                );
            } else {
                params.insert("sandbox".to_string(), json!("danger-full-access"));
            }
        }
        PermissionMode::AskEachTime => {
            params.insert("approvalPolicy".to_string(), json!("on-request"));
            params.insert("approvalsReviewer".to_string(), json!("user"));
            if is_turn {
                params.insert(
                    "sandboxPolicy".to_string(),
                    json!({
                        "type": "workspaceWrite",
                        "writableRoots": [input.workspace_path],
                        "networkAccess": false,
                        "excludeTmpdirEnvVar": false,
                        "excludeSlashTmp": false,
                    }),
                );
            } else {
                params.insert("sandbox".to_string(), json!("workspace-write"));
            }
        }
    }
}

fn effective_effort(input: &ProviderLaunchInput) -> Option<&'static str> {
    let effort = input.reasoning_effort?;
    Some(codex_effort_value(&input.model_id, effort))
}

fn mcp_config(
    session_launch: Option<&SessionLaunchProcessConfig>,
    computer_use_server: Option<&Value>,
) -> Option<Value> {
    let mut servers = Map::new();
    if let Some(config) = session_launch {
        servers.insert(
            mcp_injection::SERVER_NAME.to_string(),
            json!({
                "command": config.argmax_bin(),
                "args": ["mcp"],
                "env": {
                    SESSION_LAUNCH_SOCKET_ENV: config.socket_path(),
                    SESSION_LAUNCH_TOKEN_ENV: config.token(),
                }
            }),
        );
    }
    if let Some(server) = computer_use_server {
        servers.insert(COMPUTER_USE_SERVER.to_string(), server.clone());
    }
    (!servers.is_empty()).then(|| json!({ "mcp_servers": servers }))
}

fn computer_use_server(environment: &[(String, String)]) -> Option<Value> {
    match codex_home(environment).and_then(|home| computer_use_server_from_home(&home)) {
        Ok(server) => server,
        Err(error) => {
            tracing::warn!(%error, "Codex Computer Use is enabled but unavailable in Argmax");
            None
        }
    }
}

fn codex_home(environment: &[(String, String)]) -> Result<PathBuf, String> {
    let value = |name: &str| {
        environment
            .iter()
            .find_map(|(key, value)| (key == name && !value.is_empty()).then_some(value))
    };
    if let Some(path) = value("CODEX_HOME") {
        return Ok(PathBuf::from(path));
    }
    value("HOME")
        .map(|home| PathBuf::from(home).join(".codex"))
        .ok_or_else(|| "neither CODEX_HOME nor HOME is set".to_string())
}

fn computer_use_server_from_home(codex_home: &Path) -> Result<Option<Value>, String> {
    let config_path = codex_home.join("config.toml");
    let config = match fs::read_to_string(&config_path) {
        Ok(config) => config,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("could not read {}: {error}", config_path.display())),
    };
    if !computer_use_is_enabled(&config) {
        return Ok(None);
    }

    let runtime_root = codex_home
        .join("plugins/cache/openai-bundled")
        .join(COMPUTER_USE_RUNTIME);
    let versions = fs::read_dir(&runtime_root).map_err(|error| {
        format!(
            "could not find the ChatGPT Computer Use runtime at {}: {error}",
            runtime_root.display()
        )
    })?;
    let mut versions = versions
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .collect::<Vec<_>>();
    versions.sort_by_key(|entry| version_key(&entry.file_name().to_string_lossy()));

    for version in versions.into_iter().rev() {
        let manifest_path = version.path().join(".mcp.json");
        let Ok(body) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(document) = serde_json::from_str::<Value>(&body) else {
            continue;
        };
        if let Some(server) = document
            .pointer(&format!("/mcpServers/{COMPUTER_USE_SERVER}"))
            .filter(|server| server.is_object())
        {
            return Ok(Some(server.clone()));
        }
    }

    Err(format!(
        "no valid {COMPUTER_USE_SERVER} configuration was found under {}",
        runtime_root.display()
    ))
}

fn computer_use_is_enabled(config: &str) -> bool {
    let expected_section = format!("plugins.\"{COMPUTER_USE_PLUGIN}\"");
    let mut in_section = false;
    for line in config.lines() {
        let trimmed = line.trim();
        if let Some(section) = trimmed
            .strip_prefix('[')
            .and_then(|value| value.strip_suffix(']'))
        {
            in_section = section == expected_section;
            continue;
        }
        if in_section {
            let Some((key, value)) = trimmed.split_once('=') else {
                continue;
            };
            if key.trim() == "enabled" {
                return value
                    .split('#')
                    .next()
                    .is_some_and(|value| value.trim() == "true");
            }
        }
    }
    false
}

fn version_key(version: &str) -> Vec<u64> {
    version
        .split('.')
        .map(|part| part.parse().unwrap_or_default())
        .collect()
}

struct RpcPeer {
    writer: tokio::sync::Mutex<ChildStdin>,
    pending: Mutex<HashMap<String, oneshot::Sender<Result<Value, RpcFailure>>>>,
    next_id: AtomicU64,
}

/// How a request failed. Only the server's own answer says the request was
/// refused; a closed pipe says nothing about what the server did with it.
enum RpcFailure {
    Refused { message: String, code: Option<i64> },
    Closed(String),
}

/// A request's failure, keeping the server's refusal apart from transport
/// trouble. The thread handshake needs the difference: a refusal means nothing
/// was admitted, a lost reply means nobody knows.
enum RequestError {
    Refused { message: String, code: Option<i64> },
    Other(ArgmaxError),
}

impl RpcPeer {
    fn new(writer: ChildStdin) -> Self {
        Self {
            writer: tokio::sync::Mutex::new(writer),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }

    async fn request(&self, method: &str, params: Value) -> ArgmaxResult<Value> {
        self.request_outcome(method, params)
            .await
            .map_err(|error| match error {
                RequestError::Refused { message, .. } => {
                    ArgmaxError::service("CODEX_APP_SERVER_RPC", message)
                }
                RequestError::Other(error) => error,
            })
    }

    async fn request_outcome(&self, method: &str, params: Value) -> Result<Value, RequestError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending
            .lock_or_recover("codex app-server requests")
            .insert(id.to_string(), sender);
        if let Err(error) = self
            .write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await
        {
            self.pending
                .lock_or_recover("codex app-server requests")
                .remove(&id.to_string());
            return Err(RequestError::Other(error));
        }
        match tokio::time::timeout(RESPONSE_TIMEOUT, receiver).await {
            Ok(Ok(Ok(result))) => Ok(result),
            Ok(Ok(Err(RpcFailure::Refused { message, code }))) => {
                Err(RequestError::Refused { message, code })
            }
            Ok(Ok(Err(RpcFailure::Closed(message)))) => Err(RequestError::Other(
                ArgmaxError::service("CODEX_APP_SERVER_CLOSED", message),
            )),
            Ok(Err(_)) => Err(RequestError::Other(ArgmaxError::service(
                "CODEX_APP_SERVER_CLOSED",
                format!("Codex app-server closed while answering {method}"),
            ))),
            Err(_) => {
                self.pending
                    .lock_or_recover("codex app-server requests")
                    .remove(&id.to_string());
                Err(RequestError::Other(ArgmaxError::service(
                    "CODEX_APP_SERVER_TIMEOUT",
                    format!("Codex app-server did not answer {method}"),
                )))
            }
        }
    }

    async fn notify(&self, method: &str, params: Value) -> ArgmaxResult<()> {
        self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
            .await
    }

    async fn write(&self, message: &Value) -> ArgmaxResult<()> {
        let mut writer = self.writer.lock().await;
        writer
            .write_all(format!("{message}\n").as_bytes())
            .await
            .map_err(|error| {
                ArgmaxError::service(
                    "CODEX_APP_SERVER_IO",
                    format!("could not write to Codex app-server: {error}"),
                )
            })?;
        writer.flush().await.map_err(|error| {
            ArgmaxError::service(
                "CODEX_APP_SERVER_IO",
                format!("could not flush Codex app-server input: {error}"),
            )
        })
    }
}

enum Incoming {
    Message(Value),
    Closed(String),
}

async fn read_protocol(
    mut reader: BufReader<tokio::process::ChildStdout>,
    rpc: Arc<RpcPeer>,
    incoming: mpsc::UnboundedSender<Incoming>,
) {
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line).await {
            Ok(0) => {
                close_pending(&rpc, "Codex app-server exited");
                let _ = incoming.send(Incoming::Closed("Codex app-server exited".to_string()));
                return;
            }
            Ok(_) => match serde_json::from_str::<Value>(&line) {
                Ok(message) if message.get("method").is_some() => {
                    let _ = incoming.send(Incoming::Message(message));
                }
                Ok(message) if message.get("id").is_some() => resolve_response(&rpc, message),
                Ok(_) => {}
                Err(error) => {
                    close_pending(&rpc, "Codex app-server emitted malformed JSON");
                    let _ = incoming.send(Incoming::Closed(format!(
                        "Codex app-server emitted malformed JSON: {error}"
                    )));
                    return;
                }
            },
            Err(error) => {
                close_pending(&rpc, "Could not read Codex app-server output");
                let _ = incoming.send(Incoming::Closed(format!(
                    "could not read Codex app-server output: {error}"
                )));
                return;
            }
        }
    }
}

fn resolve_response(rpc: &RpcPeer, message: Value) {
    let Some(id) = message.get("id").and_then(request_id) else {
        return;
    };
    let Some(sender) = rpc
        .pending
        .lock_or_recover("codex app-server requests")
        .remove(&id)
    else {
        return;
    };
    let result = if let Some(error) = message.get("error") {
        Err(RpcFailure::Refused {
            message: error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Codex app-server request failed")
                .to_string(),
            code: error.get("code").and_then(Value::as_i64),
        })
    } else {
        Ok(message.get("result").cloned().unwrap_or(Value::Null))
    };
    let _ = sender.send(result);
}

fn close_pending(rpc: &RpcPeer, reason: &str) {
    for (_, sender) in rpc
        .pending
        .lock_or_recover("codex app-server requests")
        .drain()
    {
        let _ = sender.send(Err(RpcFailure::Closed(reason.to_string())));
    }
}

fn spawn_stderr_reader(
    stderr: tokio::process::ChildStderr,
    session_id: String,
    on_event: EventCallback,
) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if is_macos_malloc_diagnostic(&line) {
                tracing::debug!(session_id, line, "dropped Codex stderr noise");
                continue;
            }
            emit(
                &on_event,
                &session_id,
                ProviderRuntimeEventType::Output,
                ProviderOutputStream::Stderr,
                format!("{line}\n"),
                None,
            );
        }
    });
}

/// macOS libmalloc answers a system-wide "turn off stack logging"
/// notification by printing a diagnostic to the stderr of every process,
/// including Codex's sandbox helpers. It carries no failure, and rendering it
/// as an Error card teaches users to ignore the cards that matter.
fn is_macos_malloc_diagnostic(line: &str) -> bool {
    line.contains("MallocStackLogging:")
}

trait NativeApprovalBroker: Send + Sync {
    fn request<'a>(
        &'a self,
        session_id: &'a str,
        invocation_id: &'a str,
        request_id: &'a str,
        command: &'a str,
        cwd: &'a str,
    ) -> BoxFuture<'a, ArgmaxResult<bool>>;
}

trait NativeQuestionBroker: Send + Sync {
    fn request<'a>(
        &'a self,
        session_id: &'a str,
        invocation_id: &'a str,
        request_id: &'a str,
        params: &'a Value,
    ) -> BoxFuture<'a, ArgmaxResult<Value>>;
}

impl NativeQuestionBroker for QuestionService {
    fn request<'a>(
        &'a self,
        session_id: &'a str,
        invocation_id: &'a str,
        request_id: &'a str,
        params: &'a Value,
    ) -> BoxFuture<'a, ArgmaxResult<Value>> {
        Box::pin(self.request_native(session_id, invocation_id, request_id, params))
    }
}

impl NativeApprovalBroker for ApprovalService {
    fn request<'a>(
        &'a self,
        session_id: &'a str,
        invocation_id: &'a str,
        request_id: &'a str,
        command: &'a str,
        cwd: &'a str,
    ) -> BoxFuture<'a, ArgmaxResult<bool>> {
        Box::pin(self.request_native(
            session_id,
            invocation_id,
            request_id,
            command,
            cwd,
            ProviderId::Codex.as_str(),
        ))
    }
}

fn spawn_server_request(
    request: Value,
    rpc: Arc<RpcPeer>,
    approvals: Arc<dyn NativeApprovalBroker>,
    questions: Arc<dyn NativeQuestionBroker>,
    session_id: String,
    invocation_id: String,
    root_turn: (String, String),
) {
    tokio::spawn(async move {
        let (root_thread_id, root_turn_id) = root_turn;
        let response = server_request_response(
            &request,
            approvals.as_ref(),
            questions.as_ref(),
            &session_id,
            &invocation_id,
            &root_thread_id,
            &root_turn_id,
        )
        .await;
        if let Err(error) = rpc.write(&response).await {
            tracing::warn!(?error, "could not answer Codex app-server request");
        }
    });
}

async fn server_request_response(
    request: &Value,
    approvals: &dyn NativeApprovalBroker,
    questions: &dyn NativeQuestionBroker,
    session_id: &str,
    invocation_id: &str,
    root_thread_id: &str,
    root_turn_id: &str,
) -> Value {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let params = request.get("params").unwrap_or(&Value::Null);
    // MCP servers may ask the host to render a form or open an authentication
    // URL. Argmax has no elicitation surface yet, and the app-server protocol
    // requires clients that cannot render one to decline it rather than return
    // a method-not-found error. The MCP tool result retains the actionable
    // failure, such as a connector reauthentication link.
    if method == "mcpServer/elicitation/request" {
        return json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "action": "decline", "content": null }
        });
    }
    if !matches!(
        method,
        "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "item/permissions/requestApproval"
            | "item/tool/requestUserInput"
    ) {
        return rpc_error(
            id,
            -32601,
            format!("Argmax does not support Codex app-server request {method}"),
        );
    }
    let Some(request_thread_id) = params.get("threadId").and_then(Value::as_str) else {
        return rpc_error(id, -32602, "Approval request has no threadId");
    };
    // This app-server process is created for one Argmax turn, so every child
    // thread it owns belongs to the same session. The root is the only thread
    // that can have a stale persisted turn on resume; reject that exact case.
    if request_thread_id == root_thread_id
        && params.get("turnId").and_then(Value::as_str) != Some(root_turn_id)
    {
        return rpc_error(id, -32602, "Approval belongs to another Codex turn");
    }
    let Some(request_id) = request.get("id").and_then(request_id) else {
        return rpc_error(id, -32602, "Approval request has no usable id");
    };
    if method == "item/tool/requestUserInput" {
        return match questions
            .request(session_id, invocation_id, &request_id, params)
            .await
        {
            Ok(result) => json!({"jsonrpc":"2.0", "id":id, "result":result}),
            Err(error) => rpc_error(id, -32001, error.to_string()),
        };
    }
    let mut command = if method == "item/permissions/requestApproval" {
        let Some(permissions) = params.get("permissions").filter(|value| value.is_object()) else {
            return rpc_error(id, -32602, "Permission request has no permission profile");
        };
        format!(
            "Grant these permissions for the current turn only:\n{}",
            serde_json::to_string_pretty(permissions).unwrap_or_default()
        )
    } else if method == "item/fileChange/requestApproval" {
        match params.get("grantRoot").and_then(Value::as_str) {
            Some(root) => format!("Apply file changes under {root}"),
            None => "Apply the proposed file changes".to_string(),
        }
    } else {
        command_text(params.get("command"))
            .filter(|command| !command.trim().is_empty())
            .unwrap_or_else(|| "Execute command".to_string())
    };
    if let Some(reason) = params
        .get("reason")
        .and_then(Value::as_str)
        .filter(|reason| !reason.is_empty())
    {
        command.push_str(&format!("\n\nReason: {reason}"));
    }
    let cwd = params
        .get("cwd")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match approvals
        .request(session_id, invocation_id, &request_id, &command, cwd)
        .await
    {
        Ok(allowed) => {
            let result = if method == "item/permissions/requestApproval" {
                json!({"permissions": if allowed { params["permissions"].clone() } else { json!({}) }, "scope": "turn"})
            } else {
                json!({ "decision": if allowed { "accept" } else { "decline" } })
            };
            json!({"jsonrpc":"2.0", "id":id, "result":result})
        }
        Err(error) => rpc_error(id, -32001, error.to_string()),
    }
}

fn command_text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(command) => Some(command.clone()),
        Value::Array(words) => Some(
            words
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" "),
        ),
        _ => None,
    }
}

fn request_id(value: &Value) -> Option<String> {
    match value {
        Value::String(id) => Some(id.clone()),
        Value::Number(id) => Some(id.to_string()),
        _ => None,
    }
}

fn rpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message.into() },
    })
}

#[derive(Default)]
struct EventTranslation {
    last_usage: Option<Value>,
    /// What the thread had spent before this turn's first model request:
    /// that update's `total` minus its `last`. codex 0.159 carries the whole
    /// conversation in `total` on a resumed thread, older builds restart it
    /// at zero; subtracting this baseline is right for both.
    usage_before_turn: Option<[u64; 3]>,
    reasoning_streams: HashMap<String, ReasoningStream>,
    last_reasoning_item_id: Option<String>,
}

#[derive(Default)]
struct ReasoningStream {
    streamed: bool,
    last_part: Option<ReasoningPart>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ReasoningPart {
    Summary(Option<u64>),
    Content(Option<u64>),
}

impl EventTranslation {
    fn translate(&mut self, method: &str, params: &Value) -> Vec<Value> {
        match method {
            "turn/started" => vec![json!({ "type": "turn.started" })],
            "item/started" | "item/completed" => {
                let Some(item) = params.get("item") else {
                    return Vec::new();
                };
                let is_reasoning = item.get("type").and_then(Value::as_str) == Some("reasoning");
                if !is_reasoning {
                    self.last_reasoning_item_id = None;
                } else if method == "item/completed" {
                    let item_id = item.get("id").and_then(Value::as_str);
                    if item_id.is_some_and(|id| {
                        self.reasoning_streams
                            .remove(id)
                            .is_some_and(|stream| stream.streamed)
                    }) {
                        return Vec::new();
                    }
                }
                let event_type = if method == "item/started" {
                    "item.started"
                } else {
                    "item.completed"
                };
                let mut item = exec_item(item);
                if is_reasoning && method == "item/completed" {
                    if let Some(item_id) =
                        item.get("id").and_then(Value::as_str).map(str::to_string)
                    {
                        if self
                            .last_reasoning_item_id
                            .as_deref()
                            .is_some_and(|last| last != item_id)
                        {
                            if let Some(text) =
                                item.get("text").and_then(Value::as_str).map(str::to_string)
                            {
                                item["text"] = Value::String(format!("\n{text}"));
                            }
                        }
                        self.last_reasoning_item_id = Some(item_id);
                    }
                }
                vec![json!({ "type": event_type, "item": item })]
            }
            // Codex revises its plan through its own notification rather than
            // through an item lifecycle, and it names the running step — the
            // `codex exec` projection, which flattens the status to a boolean,
            // does not. Reshaped into the `todo_list` item the normalizer reads
            // so both transports land on one emitter.
            "turn/plan/updated" => {
                let Some(plan) = params.get("plan").filter(|plan| plan.is_array()) else {
                    return Vec::new();
                };
                vec![json!({
                    "type": "item.updated",
                    "item": {
                        "id": params.get("turnId").and_then(Value::as_str).unwrap_or("plan"),
                        "type": "todo_list",
                        "plan": plan,
                    }
                })]
            }
            "item/agentMessage/delta" => params
                .get("delta")
                .and_then(Value::as_str)
                .map(|text| {
                    self.last_reasoning_item_id = None;
                    vec![json!({ "type": "message.delta", "text": text })]
                })
                .unwrap_or_default(),
            "item/reasoning/summaryTextDelta" => self.reasoning_delta(
                params,
                ReasoningPart::Summary(params.get("summaryIndex").and_then(Value::as_u64)),
            ),
            "item/reasoning/textDelta" => self.reasoning_delta(
                params,
                ReasoningPart::Content(params.get("contentIndex").and_then(Value::as_u64)),
            ),
            // The following text delta carries the same summary index. Using
            // that index avoids persisting a whitespace-only separator event.
            "item/reasoning/summaryPartAdded" => Vec::new(),
            "thread/tokenUsage/updated" => {
                self.last_usage = params.get("tokenUsage").cloned();
                if self.usage_before_turn.is_none() {
                    self.usage_before_turn =
                        self.last_usage.as_ref().and_then(usage_before_request);
                }
                Vec::new()
            }
            "error" => params
                .pointer("/error/message")
                .and_then(Value::as_str)
                .map(|message| vec![json!({ "type": "error", "message": message })])
                .unwrap_or_default(),
            "turn/completed" => {
                let mut line = Map::from_iter([(
                    "type".to_string(),
                    Value::String("turn.completed".to_string()),
                )]);
                let before = self.usage_before_turn.take().unwrap_or_default();
                if let Some(usage) = self
                    .last_usage
                    .as_ref()
                    .and_then(|usage| app_server_usage(usage, before))
                {
                    line.insert("usage".to_string(), usage);
                }
                vec![Value::Object(line)]
            }
            _ => Vec::new(),
        }
    }

    fn reasoning_delta(&mut self, params: &Value, part: ReasoningPart) -> Vec<Value> {
        let Some(text) = params.get("delta").and_then(Value::as_str) else {
            return Vec::new();
        };
        if text.is_empty() {
            return Vec::new();
        }
        let Some(item_id) = params.get("itemId").and_then(Value::as_str) else {
            return vec![json!({
                "type": "message.delta",
                "text": text,
                "thinking": true,
            })];
        };

        let item_boundary = self
            .last_reasoning_item_id
            .as_deref()
            .is_some_and(|last| last != item_id);
        let stream = self
            .reasoning_streams
            .entry(item_id.to_string())
            .or_default();
        let part_boundary = stream.streamed && stream.last_part.is_some_and(|last| last != part);
        let text = if item_boundary || part_boundary {
            format!("\n{text}")
        } else {
            text.to_string()
        };
        stream.streamed = true;
        stream.last_part = Some(part);
        self.last_reasoning_item_id = Some(item_id.to_string());

        vec![json!({
            "type": "message.delta",
            "text": text,
            "thinking": true,
        })]
    }
}

/// `ThreadTokenUsage.last` is one model request; `total` is every request the
/// app-server has made. Argmax runs one app-server per turn, so `total` at
/// `turn/completed` is exactly this turn's usage — reading `last` billed only
/// the final request of a multi-step turn.
fn token_fields(usage: &Value) -> Option<[u64; 3]> {
    Some([
        usage.get("inputTokens")?.as_u64()?,
        usage.get("cachedInputTokens")?.as_u64()?,
        usage.get("outputTokens")?.as_u64()?,
    ])
}

/// The thread's spend before the request this update reports.
fn usage_before_request(usage: &Value) -> Option<[u64; 3]> {
    let total = token_fields(usage.get("total")?)?;
    let last = token_fields(usage.get("last")?)?;
    Some(std::array::from_fn(|i| total[i].saturating_sub(last[i])))
}

/// This turn's spend: the thread `total` less what it had spent before the turn.
fn app_server_usage(usage: &Value, before: [u64; 3]) -> Option<Value> {
    let [input, cached, output] = token_fields(usage.get("total")?)?;
    Some(json!({
        "input_tokens": input.saturating_sub(before[0]),
        "cached_input_tokens": cached.saturating_sub(before[1]),
        "output_tokens": output.saturating_sub(before[2]),
    }))
}

fn exec_item(item: &Value) -> Value {
    let mut converted = snake_case_value(item);
    let Some(object) = converted.as_object_mut() else {
        return converted;
    };
    if let Some(item_type) = object.get("type").and_then(Value::as_str) {
        let item_type = match item_type {
            // `codex exec --json` predates the app-server spelling. The shared
            // normalizer uses this legacy value to recognize native agents.
            "collabAgentToolCall" => "collab_tool_call".to_string(),
            item_type => snake_case(item_type),
        };
        object.insert("type".to_string(), Value::String(item_type));
    }
    if object.get("type").and_then(Value::as_str) == Some("reasoning") {
        let text = ["summary", "content"]
            .iter()
            .filter_map(|key| object.get(*key).and_then(Value::as_array))
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n");
        object.insert("text".to_string(), Value::String(text));
    }
    converted
}

fn snake_case_value(value: &Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, value)| {
                    let value = match key.as_str() {
                        // These are provider/tool-owned JSON maps. Their keys
                        // are opaque data, not app-server field names.
                        "arguments" | "structuredContent" | "_meta" => value.clone(),
                        // Thread ids are opaque map keys. Normalize each state
                        // record, while preserving the ids byte-for-byte.
                        "agentsStates" => preserve_map_keys(value),
                        _ => snake_case_value(value),
                    };
                    let key = snake_case(key);
                    let value = if matches!(key.as_str(), "status" | "tool") {
                        value
                            .as_str()
                            .map(|value| Value::String(snake_case(value)))
                            .unwrap_or(value)
                    } else {
                        value
                    };
                    (key, value)
                })
                .collect(),
        ),
        Value::Array(values) => Value::Array(values.iter().map(snake_case_value).collect()),
        other => other.clone(),
    }
}

fn preserve_map_keys(value: &Value) -> Value {
    let Some(fields) = value.as_object() else {
        return value.clone();
    };
    Value::Object(
        fields
            .iter()
            .map(|(key, value)| (key.clone(), snake_case_value(value)))
            .collect(),
    )
}

fn snake_case(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 4);
    for (index, character) in value.chars().enumerate() {
        if character.is_ascii_uppercase() {
            if index > 0 {
                out.push('_');
            }
            out.push(character.to_ascii_lowercase());
        } else {
            out.push(character);
        }
    }
    out
}

fn emit_line(on_event: &EventCallback, session_id: &str, line: Value) {
    emit(
        on_event,
        session_id,
        ProviderRuntimeEventType::Output,
        ProviderOutputStream::Stdout,
        format!("{line}\n"),
        None,
    );
}

fn emit(
    on_event: &EventCallback,
    session_id: &str,
    r#type: ProviderRuntimeEventType,
    stream: ProviderOutputStream,
    message: String,
    exit_code: Option<i32>,
) {
    on_event(ProviderRuntimeEvent {
        session_id: session_id.to_string(),
        r#type,
        stream,
        message,
        exit_code,
        created_at: now_iso(),
    });
}

/// How often a turn that has answered but is still holding for its children
/// looks again. Nothing on the connection reports an unannounced child
/// finishing, so the answer comes from the rollouts on disk.
const CHILD_RECHECK_INTERVAL: Duration = Duration::from_secs(2);

/// Whether a child this turn spawned is still working.
///
/// Ending the turn terminates the app-server process group, and every child
/// thread lives inside it, so a turn that ends while a child is mid-task
/// destroys that work with no record of it. `running_children` covers the
/// children the app-server declared; this covers the ones it never mentioned.
async fn live_children(codex_home: Option<&Path>, thread_id: &str) -> bool {
    let Some(codex_home) = codex_home else {
        return false;
    };
    let codex_home = codex_home.to_path_buf();
    let thread_id = thread_id.to_string();
    tokio::task::spawn_blocking(move || {
        !crate::providers::subagent_trace::codex_children_still_working(
            &codex_home,
            &thread_id,
            SystemTime::now(),
        )
        .is_empty()
    })
    .await
    .unwrap_or(false)
}

struct TurnScope {
    thread_id: String,
    turn_id: String,
    children: HashSet<String>,
    running_children: HashSet<String>,
    early_terminal_children: HashSet<String>,
}
impl TurnScope {
    fn new(thread_id: &str, turn_id: &str) -> Self {
        Self {
            thread_id: thread_id.into(),
            turn_id: turn_id.into(),
            children: HashSet::new(),
            running_children: HashSet::new(),
            early_terminal_children: HashSet::new(),
        }
    }
    fn observe(&mut self, method: &str, params: &Value) -> bool {
        let Some(thread_id) = params.get("threadId").and_then(Value::as_str) else {
            return false;
        };
        let root = thread_id == self.thread_id;
        let turn_id = params
            .get("turnId")
            .and_then(Value::as_str)
            .or_else(|| params.pointer("/turn/id").and_then(Value::as_str));
        if root && turn_id.is_some_and(|id| id != self.turn_id) {
            return false;
        }
        if !root && !self.children.contains(thread_id) {
            // Child notifications can outrun the parent's spawn completion on
            // the shared connection. Remember terminal activity so a stale
            // `pendingInit` snapshot cannot make root completion wait forever.
            if method == "turn/completed"
                || matches!(
                    params.pointer("/status/type").and_then(Value::as_str),
                    Some("idle" | "systemError" | "notLoaded")
                )
            {
                self.early_terminal_children.insert(thread_id.to_string());
            }
            return false;
        }
        if let Some(item) = params
            .get("item")
            .filter(|item| item.get("type").and_then(Value::as_str) == Some("collabAgentToolCall"))
        {
            if let Some(ids) = item.get("receiverThreadIds").and_then(Value::as_array) {
                for id in ids.iter().filter_map(Value::as_str) {
                    if id == self.thread_id {
                        continue;
                    }
                    self.children.insert(id.to_string());
                    // closeAgent reports the child's last known state, which
                    // can still be running after the close has succeeded.
                    if method == "item/completed"
                        && item.get("tool").and_then(Value::as_str) == Some("closeAgent")
                        && item.get("status").and_then(Value::as_str) == Some("completed")
                    {
                        self.early_terminal_children.remove(id);
                        self.running_children.remove(id);
                        continue;
                    }
                    if self.early_terminal_children.remove(id) {
                        self.running_children.remove(id);
                        continue;
                    }
                    let state = item
                        .get("agentsStates")
                        .and_then(|states| states.get(id))
                        .and_then(|state| state.get("status"))
                        .and_then(Value::as_str);
                    match state {
                        Some("pendingInit" | "running") => {
                            self.running_children.insert(id.to_string());
                        }
                        Some("completed" | "errored" | "shutdown" | "notFound" | "interrupted") => {
                            self.running_children.remove(id);
                        }
                        _ if matches!(
                            item.get("tool").and_then(Value::as_str),
                            Some("spawnAgent" | "sendInput" | "resumeAgent")
                        ) =>
                        {
                            self.running_children.insert(id.to_string());
                        }
                        _ => {}
                    }
                }
            }
        }
        if !root {
            match method {
                "turn/started" => {
                    self.running_children.insert(thread_id.to_string());
                }
                "turn/completed" => {
                    self.running_children.remove(thread_id);
                }
                "thread/status/changed" => {
                    match params.pointer("/status/type").and_then(Value::as_str) {
                        Some("active") => {
                            self.running_children.insert(thread_id.to_string());
                        }
                        Some("idle" | "systemError" | "notLoaded") => {
                            self.running_children.remove(thread_id);
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        root
    }
}

/// The turn's own input has reached the model once the thread carries it as a
/// `userMessage` item, and Codex only gets there after any context compaction
/// it decided to run first. Both flags are written by the turn's event loop
/// and read by `steer` and the session service, so they are shared rather than
/// owned by either side.
struct TurnInputState {
    compacting: AtomicBool,
    ingested: AtomicBool,
}

impl TurnInputState {
    fn observe(&self, method: &str, params: &Value) {
        let Some(item_type) = params
            .pointer("/item/type")
            .and_then(Value::as_str)
            .map(snake_case)
        else {
            return;
        };
        match (method, item_type.as_str()) {
            ("item/started", "context_compaction") => self.compacting.store(true, Ordering::SeqCst),
            ("item/completed", "context_compaction") => {
                self.compacting.store(false, Ordering::SeqCst)
            }
            ("item/started" | "item/completed", "user_message") => {
                self.ingested.store(true, Ordering::SeqCst)
            }
            _ => {}
        }
    }
}

struct CodexTurnHandle {
    cancel: watch::Sender<bool>,
    disposed: AtomicBool,
    input: Arc<TurnInputState>,
    done_rx: watch::Receiver<bool>,
    rpc: Arc<RpcPeer>,
    thread_id: String,
    turn_id: String,
}

impl ProviderRuntimeHandle for CodexTurnHandle {
    fn accepts_input(&self) -> bool {
        false
    }

    fn supports_steering(&self) -> bool {
        true
    }

    fn disposed(&self) -> bool {
        self.disposed.load(Ordering::SeqCst)
    }

    fn input_delivered(&self) -> bool {
        self.input.ingested.load(Ordering::SeqCst)
    }

    fn send_input(&self, _input: &str) {}

    fn steer<'a>(&'a self, prompt: &'a str) -> BoxFuture<'a, ArgmaxResult<()>> {
        Box::pin(async move {
            if self.disposed() || *self.done_rx.borrow() {
                return Err(ArgmaxError::service(
                    "STEER_NOT_RUNNING",
                    "The Codex turn is no longer running",
                ));
            }
            // `turn/steer` is acknowledged during a compaction and then
            // dropped: the rewrite replaces the history the steer was going
            // into, and the text never appears in the thread. An ack we cannot
            // believe is worse than a refusal — the follow-up would be shown
            // as delivered and never answered. Keep it queued instead.
            if self.input.compacting.load(Ordering::SeqCst) {
                return Err(ArgmaxError::service(
                    "STEER_CONTEXT_COMPACTION",
                    "Codex is compacting its context. This follow-up is still queued for the next turn.",
                ));
            }

            let result = self
                .rpc
                .request(
                    "turn/steer",
                    json!({
                        "threadId": self.thread_id,
                        "expectedTurnId": self.turn_id,
                        "input": [{"type": "text", "text": prompt}],
                    }),
                )
                .await;

            match result {
                Ok(_) => Ok(()),
                Err(ArgmaxError::ServiceError { sub_code, message })
                    if sub_code == "CODEX_APP_SERVER_RPC" =>
                {
                    Err(ArgmaxError::service("STEER_REJECTED", message))
                }
                Err(error) => Err(ArgmaxError::service(
                    "STEER_DELIVERY_UNKNOWN",
                    format!("Codex steering acknowledgement was not received: {error}"),
                )),
            }
        })
    }

    fn resize(&self, _cols: u16, _rows: u16) {}

    fn terminate<'a>(&'a self) -> BoxFuture<'a, ArgmaxResult<()>> {
        Box::pin(async move {
            self.disposed.store(true, Ordering::SeqCst);
            let mut done_rx = self.done_rx.clone();
            if *done_rx.borrow() {
                return Ok(());
            }
            let _ = self.cancel.send(true);
            tokio::time::timeout(CANCEL_TIMEOUT, done_rx.wait_for(|done| *done))
                .await
                .map_err(|_| {
                    ArgmaxError::service(
                        "CODEX_APP_SERVER_CANCEL_TIMEOUT",
                        "Timed out waiting for the cancelled Codex turn to stop",
                    )
                })?
                .map_err(|_| {
                    ArgmaxError::service(
                        "CODEX_APP_SERVER_CLOSED",
                        "Codex turn closed before cancellation completed",
                    )
                })?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::model_catalogue::ModelId;
    use argmax_contracts::validation::ReasoningEffort;
    use argmax_store::database::Database;

    fn input(permission_mode: PermissionMode) -> ProviderLaunchInput {
        ProviderLaunchInput {
            provider: ProviderId::Codex,
            session_id: "session-1".to_string(),
            workspace_path: "/tmp/project".into(),
            prompt: "Do the work".to_string(),
            model_label: "Astra".to_string(),
            model_id: ModelId::resolve(ProviderId::Codex, "gpt-6-astra"),
            reasoning_effort: Some(ReasoningEffort::Ultra),
            fast_mode: true,
            resume_conversation_id: None,
            resume_fork: false,
            continuity: None,
            permission_mode,
            agent_mode: AgentMode::Auto,
            cols: 80,
            rows: 24,
        }
    }

    #[test]
    fn malloc_stack_logging_diagnostic_is_noise() {
        assert!(is_macos_malloc_diagnostic(
            "codex(76996) MallocStackLogging: can't turn off malloc stack logging because it was not enabled."
        ));
        assert!(!is_macos_malloc_diagnostic(
            "ERROR codex_rmcp_client::oauth::refresh_transaction: error=failed to refresh OAuth tokens"
        ));
    }

    /// `last` is the final model request of the turn; a turn that ran three of
    /// them reported a third of what it spent, and the resumed turn after it
    /// almost nothing.
    #[test]
    fn turn_usage_comes_from_the_threads_total_not_its_last_request() {
        let usage = json!({
            "last": { "inputTokens": 22662, "cachedInputTokens": 22016, "outputTokens": 5 },
            "total": { "inputTokens": 67329, "cachedInputTokens": 44288, "outputTokens": 319 },
        });
        assert_eq!(
            app_server_usage(&usage, [0; 3]).expect("usage"),
            json!({
                "input_tokens": 67329,
                "cached_input_tokens": 44288,
                "output_tokens": 319,
            })
        );
        assert!(app_server_usage(&json!({ "last": { "inputTokens": 1 } }), [0; 3]).is_none());
    }

    /// codex 0.159 resumes a thread with its whole history in `total`; billing
    /// that as the turn re-charged the conversation on every follow-up.
    #[test]
    fn a_resumed_turn_is_billed_only_for_what_it_added() {
        let mut translation = EventTranslation::default();
        for (total, last, output) in [(1_000_000, 40_000, 510), (1_060_000, 60_000, 520)] {
            translation.translate(
                "thread/tokenUsage/updated",
                &json!({ "tokenUsage": {
                    "last": { "inputTokens": last, "cachedInputTokens": 0, "outputTokens": 10 },
                    "total": { "inputTokens": total, "cachedInputTokens": 0, "outputTokens": output },
                }}),
            );
        }
        let events = translation.translate("turn/completed", &json!({}));
        assert_eq!(events[0]["usage"]["input_tokens"], 100_000);
        assert_eq!(events[0]["usage"]["output_tokens"], 20);
    }

    #[test]
    fn permission_modes_use_the_documented_app_server_policies() {
        let defaults_input = input(PermissionMode::ProviderDefaults);
        for defaults in [
            thread_params(&defaults_input, None, None),
            turn_params(&defaults_input, "thread-1", "Do the work".into()),
        ] {
            assert!(defaults.get("approvalPolicy").is_none());
            assert!(defaults.get("approvalsReviewer").is_none());
            assert!(defaults.get("sandbox").is_none());
            assert!(defaults.get("sandboxPolicy").is_none());
        }

        let ask_input = input(PermissionMode::AskEachTime);
        let ask_thread = thread_params(&ask_input, None, None);
        assert_eq!(ask_thread["approvalPolicy"], "on-request");
        assert_eq!(ask_thread["approvalsReviewer"], "user");
        assert_eq!(ask_thread["sandbox"], "workspace-write");
        let ask_turn = turn_params(&ask_input, "thread-1", "Do the work".into());
        assert_eq!(ask_turn["approvalPolicy"], "on-request");
        assert_eq!(ask_turn["approvalsReviewer"], "user");
        assert_eq!(ask_turn["sandboxPolicy"]["type"], "workspaceWrite");

        let full_input = input(PermissionMode::AutoApprove);
        let full_thread = thread_params(&full_input, None, None);
        assert_eq!(full_thread["approvalPolicy"], "on-request");
        assert_eq!(full_thread["approvalsReviewer"], "auto_review");
        assert_eq!(full_thread["sandbox"], "danger-full-access");
        let full_turn = turn_params(&full_input, "thread-1", "Do the work".into());
        assert_eq!(full_turn["approvalPolicy"], "on-request");
        assert_eq!(full_turn["approvalsReviewer"], "auto_review");
        assert_eq!(full_turn["sandboxPolicy"]["type"], "dangerFullAccess");
    }

    #[test]
    fn computer_use_runtime_follows_the_enabled_plugin_setting() {
        let codex_home = tempfile::tempdir().expect("temporary Codex home");
        let runtime = codex_home
            .path()
            .join("plugins/cache/openai-bundled/unified-computer-use/26.908.40834");
        fs::create_dir_all(&runtime).expect("Computer Use runtime directory");
        fs::write(
            runtime.join(".mcp.json"),
            r#"{"mcpServers":{"cua_repl":{"command":"/app/cua-node","args":["repl.mjs"]}}}"#,
        )
        .expect("Computer Use manifest");

        fs::write(
            codex_home.path().join("config.toml"),
            "[plugins.\"computer-use@openai-bundled\"]\nenabled = false\n",
        )
        .expect("disabled config");
        assert_eq!(
            computer_use_server_from_home(codex_home.path()).expect("disabled setting"),
            None
        );

        fs::write(
            codex_home.path().join("config.toml"),
            "[plugins.\"computer-use@openai-bundled\"]\nenabled = true # user setting\n",
        )
        .expect("enabled config");
        let server = computer_use_server_from_home(codex_home.path())
            .expect("enabled setting")
            .expect("Computer Use server");
        assert_eq!(server["command"], "/app/cua-node");
        assert_eq!(server["args"], json!(["repl.mjs"]));
    }

    #[test]
    fn codex_thread_with_argmax_and_computer_use_routes_argmax_operations_first() {
        let session_launch = SessionLaunchProcessConfig::for_tests(
            "/tmp/argmax.sock",
            "secret-token",
            "/Applications/Argmax.app/Contents/MacOS/argmax",
        );
        let computer_use = json!({
            "command": "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node",
            "args": ["cua-repl.mjs"],
        });
        let routed_input = crate::providers::runtime::with_argmax_routing_instruction(
            input(PermissionMode::AutoApprove),
            true,
        );
        let params = thread_params(&routed_input, Some(&session_launch), Some(&computer_use));

        assert_eq!(
            params["config"]["mcp_servers"][mcp_injection::SERVER_NAME]["command"],
            "/Applications/Argmax.app/Contents/MacOS/argmax"
        );
        assert_eq!(
            params["config"]["mcp_servers"][COMPUTER_USE_SERVER],
            computer_use
        );

        let turn = turn_params(&routed_input, "thread-1", routed_input.prompt.clone());
        let prompt = turn["input"][0]["text"].as_str().expect("turn prompt");
        let argmax = prompt.find("Argmax MCP tools").expect("Argmax route");
        let generic = prompt
            .find("generic UI automation")
            .expect("generic automation fallback");
        assert!(argmax < generic);
        assert!(prompt.contains("Do not control Argmax itself through Computer Use"));
        assert!(prompt.ends_with("Do the work"));
    }

    #[test]
    fn astra_63_preserves_ultra_and_omits_disabled_fast() {
        let mut input = input(PermissionMode::ProviderDefaults);
        input.model_id = ModelId::resolve(ProviderId::Codex, "gpt-6.3-astra");
        input.fast_mode = false;
        let params = turn_params(&input, "thread-1", input.prompt.clone());
        assert_eq!(params["model"], "gpt-6.3-astra");
        assert_eq!(params["effort"], "ultra");
        assert!(params.get("serviceTier").is_none());
    }

    #[test]
    fn turn_keeps_model_effort_fast_tier_and_working_directory() {
        let input = input(PermissionMode::ProviderDefaults);
        let params = turn_params(&input, "thread-1", input.prompt.clone());
        assert_eq!(params["threadId"], "thread-1");
        assert_eq!(params["cwd"], "/tmp/project");
        assert_eq!(params["model"], "gpt-6-astra");
        assert_eq!(params["effort"], "ultra");
        assert_eq!(params["serviceTier"], "priority");
        assert_eq!(params["input"][0]["text"], "Do the work");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fake_app_server_receives_each_follow_up_model_and_effort_after_resume() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let server = temp.path().join("fake-codex-follow-up");
        fs::write(
            &server,
            r#"#!/bin/sh
printf '%s\n' "$@" >> launch-args.txt
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"codexHome":"/tmp/codex","platformFamily":"unix","platformOs":"test","userAgent":"fake"}}'
      ;;
    *'"method":"thread/start"'*|*'"method":"thread/resume"'*)
      printf '%s\n' "$line" >> thread-requests.jsonl
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"thread-1"}}}'
      ;;
    *'"method":"turn/start"'*)
      printf '%s\n' "$line" >> turn-requests.jsonl
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"turn":{"id":"turn-1","status":"inProgress","items":[]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thread-1","turnId":"turn-1","item":{"id":"compact-1","type":"contextCompaction"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","turnId":"turn-1","item":{"id":"compact-1","type":"contextCompaction"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-1","turn":{"id":"turn-1","status":"completed","items":[]}}}'
      ;;
  esac
done
"#,
        )
        .unwrap();
        fs::set_permissions(&server, fs::Permissions::from_mode(0o755)).unwrap();

        let database = Arc::new(Database::open(temp.path().join("argmax.sqlite")).unwrap());
        let approvals = ApprovalService::new(Arc::clone(&database));
        let questions = QuestionService::new(database);
        let selections = [
            ("gpt-6-astra", ReasoningEffort::High),
            ("gpt-6-astra", ReasoningEffort::Low),
            ("gpt-6-astra", ReasoningEffort::High),
            ("gpt-6.1-sol", ReasoningEffort::Medium),
            ("gpt-6.3-astra", ReasoningEffort::Max),
            ("gpt-6.3-astra", ReasoningEffort::Ultra),
            ("gpt-6.2-astra", ReasoningEffort::Xhigh),
            ("gpt-6.2-sol", ReasoningEffort::Ultra),
            ("gpt-6.1-terra", ReasoningEffort::Low),
            ("gpt-6-astra", ReasoningEffort::High),
        ];
        for (index, (model, effort)) in selections.iter().enumerate() {
            let events = Arc::new(Mutex::new(Vec::new()));
            let captured = Arc::clone(&events);
            let callback: EventCallback = Arc::new(move |event| {
                captured.lock().unwrap().push(event);
            });
            let mut launch_input = input(PermissionMode::ProviderDefaults);
            launch_input.workspace_path = temp.path().to_path_buf();
            launch_input.model_id = ModelId::resolve(launch_input.provider, model);
            launch_input.reasoning_effort = Some(*effort);
            launch_input.resume_conversation_id = (index > 0).then(|| "thread-1".to_string());
            let _handle = launch_turn(
                server.to_str().unwrap(),
                &launch_input,
                None,
                Arc::clone(&approvals),
                Arc::clone(&questions),
                callback,
                &PromptGate::open(),
            )
            .await
            .unwrap();
            tokio::time::timeout(Duration::from_secs(2), async {
                while !events
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|event| event.r#type == ProviderRuntimeEventType::Exit)
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("fake Codex turn completed");
        }

        let thread_requests = fs::read_to_string(temp.path().join("thread-requests.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(thread_requests.len(), selections.len());
        assert_eq!(thread_requests[0]["method"], "thread/start");
        for request in &thread_requests[1..] {
            assert_eq!(request["method"], "thread/resume");
            assert_eq!(request["params"]["threadId"], "thread-1");
        }
        let turn_requests = fs::read_to_string(temp.path().join("turn-requests.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(turn_requests.len(), selections.len());
        for (request, (model, effort)) in turn_requests.iter().zip(selections.iter()) {
            assert_eq!(request["params"]["threadId"], "thread-1");
            assert_eq!(request["params"]["model"], *model);
            assert_eq!(request["params"]["effort"], effort.as_str());
            assert_eq!(request["params"]["serviceTier"], "priority");
        }
        assert!(!fs::read_to_string(temp.path().join("launch-args.txt"))
            .unwrap()
            .contains("features.reasoning_effort_override=true"));
    }

    /// A fake app-server for the fork handshake. `fork_reply` answers
    /// `thread/fork` (a result for a build that supports `lastTurnId`, an error
    /// for one that does not) and `turns_reply` answers `thread/turns/list`.
    /// `__ID__` in a reply stands for the id of the request it answers.
    fn fake_fork_server(
        dir: &std::path::Path,
        fork_reply: &str,
        turns_reply: &str,
    ) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let server = dir.join("fake-codex-fork");
        fs::write(
            &server,
            format!(
                r#"#!/bin/sh
reply() {{ printf '%s\n' "$1" | sed "s/__ID__/$id/"; }}
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*)
      reply '{{"jsonrpc":"2.0","id":__ID__,"result":{{"codexHome":"/tmp/codex","platformFamily":"unix","platformOs":"test","userAgent":"fake"}}}}'
      ;;
    *'"method":"thread/fork"'*)
      printf '%s\n' "$line" >> thread-requests.jsonl
      reply '{fork_reply}'
      ;;
    *'"method":"thread/turns/list"'*)
      printf '%s\n' "$line" >> turns-list-requests.jsonl
      reply '{turns_reply}'
      ;;
    *'"method":"thread/start"'*|*'"method":"thread/resume"'*)
      printf '%s\n' "$line" >> thread-requests.jsonl
      reply '{{"jsonrpc":"2.0","id":__ID__,"result":{{"thread":{{"id":"thread-fresh"}}}}}}'
      ;;
    *'"method":"turn/start"'*)
      printf '%s\n' "$line" >> turn-requests.jsonl
      reply '{{"jsonrpc":"2.0","id":__ID__,"result":{{"turn":{{"id":"turn-9","status":"inProgress","items":[]}}}}}}'
      sleep 0.2
      printf '%s\n' '{{"jsonrpc":"2.0","method":"turn/completed","params":{{"threadId":"thread-fork","turn":{{"id":"turn-9","status":"completed","items":[]}}}}}}'
      ;;
  esac
done
"#
            ),
        )
        .unwrap();
        fs::set_permissions(&server, fs::Permissions::from_mode(0o755)).unwrap();
        server
    }

    async fn launch_fork(
        temp: &std::path::Path,
        server: &std::path::Path,
        launch_input: ProviderLaunchInput,
    ) -> (ArgmaxResult<()>, Vec<ProviderRuntimeEvent>) {
        let database = Arc::new(Database::open(temp.join("argmax.sqlite")).unwrap());
        let approvals = ApprovalService::new(Arc::clone(&database));
        let questions = QuestionService::new(database);
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&events);
        let callback: EventCallback = Arc::new(move |event| {
            captured.lock().unwrap().push(event);
        });
        let launched = launch_turn(
            server.to_str().unwrap(),
            &launch_input,
            None,
            approvals,
            questions,
            callback,
            &PromptGate::open(),
        )
        .await;
        // The handle owns the process: keep it until the turn has ended.
        if launched.is_ok() {
            tokio::time::timeout(Duration::from_secs(5), async {
                while !events
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|event| event.r#type == ProviderRuntimeEventType::Exit)
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("fake Codex fork turn completed");
        }
        let launched = launched.map(|_handle| ());
        let events = events.lock().unwrap().clone();
        (launched, events)
    }

    fn forking_input(temp: &std::path::Path, last_turn_id: Option<&str>) -> ProviderLaunchInput {
        let mut launch_input = input(PermissionMode::ProviderDefaults);
        launch_input.workspace_path = temp.to_path_buf();
        launch_input.resume_conversation_id = Some("thread-source".to_string());
        launch_input.resume_fork = true;
        launch_input.continuity = last_turn_id.map(|turn| crate::providers::LaunchContinuity {
            fork_last_turn_id: Some(turn.to_string()),
            ..Default::default()
        });
        launch_input
    }

    #[tokio::test]
    async fn a_selected_turn_fork_sends_last_turn_id_and_reports_the_new_turn() {
        let temp = tempfile::tempdir().unwrap();
        let server = fake_fork_server(
            temp.path(),
            r#"{"jsonrpc":"2.0","id":__ID__,"result":{"thread":{"id":"thread-fork"}}}"#,
            r#"{"jsonrpc":"2.0","id":__ID__,"result":{"data":[{"id":"turn-3"},{"id":"turn-2"}]}}"#,
        );
        let (launched, events) = launch_fork(
            temp.path(),
            &server,
            forking_input(temp.path(), Some("turn-3")),
        )
        .await;
        launched.expect("the fork launches");

        let requests = fs::read_to_string(temp.path().join("thread-requests.jsonl")).unwrap();
        let fork: Value = serde_json::from_str(requests.lines().next().unwrap()).unwrap();
        assert_eq!(fork["method"], "thread/fork");
        assert_eq!(fork["params"]["threadId"], "thread-source");
        // Inclusive end of the fork, and never both bounds at once.
        assert_eq!(fork["params"]["lastTurnId"], "turn-3");
        assert!(fork["params"].get("beforeTurnId").is_none());
        // The turns come from `thread/turns/list`, not from hydrating the fork.
        assert_eq!(fork["params"]["excludeTurns"], true);
        // The new thread was asked where it ends before any turn started.
        let listed: Value = serde_json::from_str(
            fs::read_to_string(temp.path().join("turns-list-requests.jsonl"))
                .unwrap()
                .lines()
                .next()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(listed["params"]["threadId"], "thread-fork");
        // The turn that follows runs on the forked thread, not the source.
        let turn: Value = serde_json::from_str(
            fs::read_to_string(temp.path().join("turn-requests.jsonl"))
                .unwrap()
                .lines()
                .next()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(turn["params"]["threadId"], "thread-fork");
        // The runtime reports the turn id so Argmax can fork this thread later.
        assert!(events.iter().any(|event| {
            serde_json::from_str::<Value>(event.message.trim()).is_ok_and(|line| {
                line["type"] == "thread.started"
                    && line["thread_id"] == "thread-fork"
                    && line["turn_id"] == "turn-9"
            })
        }));
    }

    #[tokio::test]
    async fn a_whole_thread_fork_sends_no_turn_bound() {
        let temp = tempfile::tempdir().unwrap();
        let server = fake_fork_server(
            temp.path(),
            r#"{"jsonrpc":"2.0","id":__ID__,"result":{"thread":{"id":"thread-fork"}}}"#,
            r#"{"jsonrpc":"2.0","id":__ID__,"result":{"data":[{"id":"turn-3"},{"id":"turn-2"}]}}"#,
        );
        launch_fork(temp.path(), &server, forking_input(temp.path(), None))
            .await
            .0
            .unwrap();
        let requests = fs::read_to_string(temp.path().join("thread-requests.jsonl")).unwrap();
        let fork: Value = serde_json::from_str(requests.lines().next().unwrap()).unwrap();
        assert_eq!(fork["method"], "thread/fork");
        assert!(fork["params"].get("lastTurnId").is_none());
        // Nothing to verify without a selected turn.
        assert!(!temp.path().join("turns-list-requests.jsonl").exists());
    }

    /// Launch a selected-turn fork against a server with these two answers and
    /// return the launch result plus whether any turn was started.
    async fn fork_outcome(fork_reply: &str, turns_reply: &str) -> (ArgmaxResult<()>, bool) {
        let temp = tempfile::tempdir().unwrap();
        let server = fake_fork_server(temp.path(), fork_reply, turns_reply);
        let (launched, _) = launch_fork(
            temp.path(),
            &server,
            forking_input(temp.path(), Some("turn-3")),
        )
        .await;
        (launched, temp.path().join("turn-requests.jsonl").exists())
    }

    const THREADS_OK: &str =
        r#"{"jsonrpc":"2.0","id":__ID__,"result":{"thread":{"id":"thread-fork"}}}"#;
    const ENDS_AT_TURN_3: &str =
        r#"{"jsonrpc":"2.0","id":__ID__,"result":{"data":[{"id":"turn-3"},{"id":"turn-2"}]}}"#;

    #[tokio::test]
    async fn a_build_that_rejects_the_fork_reports_a_definite_rejection_before_any_turn() {
        let (launched, turn_started) = fork_outcome(
            r#"{"jsonrpc":"2.0","id":__ID__,"error":{"code":-32602,"message":"unknown field lastTurnId"}}"#,
            ENDS_AT_TURN_3,
        )
        .await;
        let error = launched.expect_err("the fork is refused");
        assert!(
            crate::providers::continuity::is_definite_rejection(&error),
            "{error:?}"
        );
        // No turn was started on any thread, so a fresh retry cannot duplicate it.
        assert!(!turn_started);
    }

    #[tokio::test]
    async fn a_missing_thread_or_turn_is_a_definite_rejection() {
        for message in ["thread not found: thread-source", "turn not found: turn-3"] {
            let reply = format!(
                r#"{{"jsonrpc":"2.0","id":__ID__,"error":{{"code":-32600,"message":"{message}"}}}}"#
            );
            let (launched, turn_started) = fork_outcome(&reply, ENDS_AT_TURN_3).await;
            let error = launched.expect_err("the fork is refused");
            assert!(
                crate::providers::continuity::is_definite_rejection(&error),
                "{message}: {error:?}"
            );
            assert!(!turn_started);
        }
    }

    #[tokio::test]
    async fn a_refusal_that_is_not_about_the_conversation_stays_an_ordinary_error() {
        // A configuration refusal says nothing against the thread, so a good
        // conversation is not given up on and retold from scratch.
        let (launched, turn_started) = fork_outcome(
            r#"{"jsonrpc":"2.0","id":__ID__,"error":{"code":-32000,"message":"invalid sandbox configuration"}}"#,
            ENDS_AT_TURN_3,
        )
        .await;
        let error = launched.expect_err("the fork fails");
        assert!(
            !crate::providers::continuity::is_definite_rejection(&error),
            "{error:?}"
        );
        assert!(!turn_started);
    }

    #[tokio::test]
    async fn a_fork_that_ends_at_a_later_turn_than_requested_is_rejected_before_any_turn() {
        // A build that ignores `lastTurnId` forks the latest state and says so
        // nowhere: only the new thread's own turn list gives it away.
        let (launched, turn_started) = fork_outcome(
            THREADS_OK,
            r#"{"jsonrpc":"2.0","id":__ID__,"result":{"data":[{"id":"turn-5"},{"id":"turn-4"},{"id":"turn-3"}]}}"#,
        )
        .await;
        let error = launched.expect_err("the fork is not exact");
        assert!(
            crate::providers::continuity::is_definite_rejection(&error),
            "{error:?}"
        );
        assert!(!turn_started);
    }

    #[tokio::test]
    async fn a_build_that_cannot_list_turns_cannot_prove_the_fork_and_is_rejected() {
        let (launched, turn_started) = fork_outcome(
            THREADS_OK,
            r#"{"jsonrpc":"2.0","id":__ID__,"error":{"code":-32601,"message":"method not found"}}"#,
        )
        .await;
        let error = launched.expect_err("the fork cannot be verified");
        assert!(
            crate::providers::continuity::is_definite_rejection(&error),
            "{error:?}"
        );
        assert!(!turn_started);
    }

    #[tokio::test]
    async fn a_closed_pipe_during_resume_is_not_a_definite_rejection() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let server = temp.path().join("dies-on-thread");
        fs::write(
            &server,
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"codexHome":"/tmp/codex","platformFamily":"unix","platformOs":"test","userAgent":"fake"}}'
      ;;
    *'"method":"thread/'*) exit 0 ;;
  esac
done
"#,
        )
        .unwrap();
        fs::set_permissions(&server, fs::Permissions::from_mode(0o755)).unwrap();
        let mut resume = forking_input(temp.path(), None);
        resume.resume_fork = false;
        let (launched, _) = launch_fork(temp.path(), &server, resume).await;
        let error = launched.expect_err("the server went away");
        assert!(
            !crate::providers::continuity::is_definite_rejection(&error),
            "{error:?}"
        );
    }

    #[test]
    fn turn_tells_codex_to_publish_plan_progress_when_it_happens() {
        let params = turn_params(
            &input(PermissionMode::ProviderDefaults),
            "thread-1",
            "Do the work".into(),
        );
        let context = &params["additionalContext"]["argmax.todo-card"];
        assert_eq!(context["kind"], "application");
        assert_eq!(context["value"], PLAN_MAINTENANCE_CONTEXT);
        assert!(context["value"]
            .as_str()
            .is_some_and(|value| value.contains("before starting the next step")));
    }

    #[test]
    fn app_server_items_translate_to_existing_codex_exec_shape() {
        let mut translation = EventTranslation::default();
        let started = translation.translate(
            "item/started",
            &json!({
                "threadId": "thread-1",
                "turnId": "turn-1",
                "item": {
                    "id": "cmd-1",
                    "type": "commandExecution",
                    "command": "cargo test",
                    "cwd": "/tmp/project",
                    "status": "inProgress",
                }
            }),
        );
        assert_eq!(started[0]["type"], "item.started");
        assert_eq!(started[0]["item"]["type"], "command_execution");
        assert_eq!(started[0]["item"]["status"], "in_progress");

        let message = translation.translate(
            "item/completed",
            &json!({ "item": { "id": "msg-1", "type": "agentMessage", "text": "Done" } }),
        );
        assert_eq!(message[0]["item"]["type"], "agent_message");
        assert_eq!(message[0]["item"]["text"], "Done");

        let dynamic_tool = translation.translate(
            "item/completed",
            &json!({
                "item": {
                    "id": "tool-1",
                    "type": "dynamicToolCall",
                    "tool": "customTool",
                    "arguments": { "userCamelCase": 1 },
                    "result": {
                        "structuredContent": { "providerCamelCase": true },
                        "_meta": { "opaqueKeyName": "kept" }
                    }
                }
            }),
        );
        assert_eq!(dynamic_tool[0]["item"]["arguments"]["userCamelCase"], 1);
        assert_eq!(
            dynamic_tool[0]["item"]["result"]["structured_content"]["providerCamelCase"],
            true
        );
        assert_eq!(
            dynamic_tool[0]["item"]["result"]["_meta"]["opaqueKeyName"],
            "kept"
        );
    }

    #[test]
    fn streamed_reasoning_keeps_part_boundaries_without_replaying_completion() {
        use crate::providers::normalizer::{
            normalize_provider_event, NormalizerSessionContext, ProviderOutputEvent,
        };

        let mut translation = EventTranslation::default();
        assert!(translation
            .translate(
                "item/reasoning/summaryPartAdded",
                &json!({ "itemId": "reasoning-1", "summaryIndex": 0 }),
            )
            .is_empty());

        let mut lines = Vec::new();
        lines.extend(translation.translate(
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "reasoning-1", "summaryIndex": 0, "delta": "First" }),
        ));
        lines.extend(translation.translate(
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "reasoning-1", "summaryIndex": 0, "delta": " part" }),
        ));
        lines.extend(translation.translate(
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "reasoning-1", "summaryIndex": 1, "delta": "Second" }),
        ));
        assert!(translation
            .translate(
                "item/completed",
                &json!({
                    "item": {
                        "id": "reasoning-1",
                        "type": "reasoning",
                        "summary": ["First part", "Second"],
                        "content": [],
                    }
                }),
            )
            .is_empty());
        lines.extend(translation.translate(
            "item/completed",
            &json!({
                "item": {
                    "id": "reasoning-2",
                    "type": "reasoning",
                    "summary": ["Completion only"],
                    "content": [],
                }
            }),
        ));

        let mut context = NormalizerSessionContext::default();
        let mut messages = Vec::new();
        for line in lines {
            let event = ProviderOutputEvent {
                session_id: "session-1".to_string(),
                stream: ProviderOutputStream::Stdout,
                message: format!("{line}\n"),
                created_at: "2026-09-13T12:00:00Z".to_string(),
            };
            let normalized = normalize_provider_event(ProviderId::Codex, &event, &mut context);
            messages.extend(normalized.events.into_iter().map(|event| {
                assert_eq!(event.r#type, "message.delta");
                assert_eq!(event.payload["thinking"], true);
                event.message
            }));
        }

        assert_eq!(
            messages,
            ["First", " part", "\nSecond", "\nCompletion only"]
        );
    }

    #[test]
    fn empty_reasoning_delta_does_not_hide_completed_reasoning() {
        let mut translation = EventTranslation::default();
        assert!(translation
            .translate(
                "item/reasoning/summaryTextDelta",
                &json!({ "itemId": "reasoning-1", "summaryIndex": 0, "delta": "" }),
            )
            .is_empty());

        let completed = translation.translate(
            "item/completed",
            &json!({
                "item": {
                    "id": "reasoning-1",
                    "type": "reasoning",
                    "summary": ["Still visible"],
                    "content": [],
                }
            }),
        );
        assert_eq!(completed[0]["item"]["text"], "Still visible");
    }

    #[test]
    fn collab_items_keep_opaque_thread_ids_and_reach_native_agent_normalization() {
        use crate::providers::normalizer::{
            normalize_provider_event, NormalizerSessionContext, ProviderOutputEvent,
        };

        let mut translation = EventTranslation::default();
        let child_id = "ChildThread-ABC";
        let translated = translation.translate(
            "item/completed",
            &json!({
                "threadId": "thread-1",
                "turnId": "turn-1",
                "item": {
                    "id": "spawn-1",
                    "type": "collabAgentToolCall",
                    "tool": "spawnAgent",
                    "status": "completed",
                    "senderThreadId": "thread-1",
                    "receiverThreadIds": [child_id],
                    "agentsStates": {
                        "ChildThread-ABC": { "status": "running", "message": null }
                    }
                }
            }),
        );
        assert_eq!(translated[0]["item"]["type"], "collab_tool_call");
        assert_eq!(
            translated[0]["item"]["agents_states"][child_id]["status"],
            "running"
        );

        let event = ProviderOutputEvent {
            session_id: "session-1".to_string(),
            stream: ProviderOutputStream::Stdout,
            message: format!("{}\n", translated[0]),
            created_at: "2026-09-07T12:00:00Z".to_string(),
        };
        let normalized = normalize_provider_event(
            ProviderId::Codex,
            &event,
            &mut NormalizerSessionContext::default(),
        );
        assert!(normalized.events.iter().any(|event| {
            event.r#type == "agent.started" && event.payload["providerChildSessionId"] == child_id
        }));
    }

    #[test]
    fn turn_scope_handles_child_completion_before_parent_declaration() {
        let mut scope = TurnScope::new("thread-1", "turn-1");
        assert!(!scope.observe(
            "turn/completed",
            &json!({
                "threadId": "child-1",
                "turn": { "id": "child-turn-1", "status": "completed", "items": [] }
            }),
        ));
        assert!(scope.observe(
            "item/completed",
            &json!({
                "threadId": "thread-1",
                "turnId": "turn-1",
                "item": {
                    "type": "collabAgentToolCall",
                    "tool": "spawnAgent",
                    "receiverThreadIds": ["child-1"],
                    "agentsStates": { "child-1": { "status": "pendingInit" } }
                }
            }),
        ));
        assert!(scope.children.contains("child-1"));
        assert!(scope.running_children.is_empty());

        assert!(!scope.observe(
            "turn/started",
            &json!({
                "threadId": "child-1",
                "turn": { "id": "child-turn-2", "status": "inProgress", "items": [] }
            }),
        ));
        assert!(scope.running_children.contains("child-1"));
        assert!(!scope.observe(
            "item/completed",
            &json!({
                "threadId": "thread-1",
                "turnId": "stale-turn",
                "item": { "type": "agentMessage", "text": "stale" }
            }),
        ));
    }

    #[derive(Default)]
    struct FakeApproval {
        calls: Mutex<Vec<(String, String, String)>>,
        allow: bool,
    }

    impl NativeApprovalBroker for FakeApproval {
        fn request<'a>(
            &'a self,
            _session_id: &'a str,
            _invocation_id: &'a str,
            request_id: &'a str,
            command: &'a str,
            cwd: &'a str,
        ) -> BoxFuture<'a, ArgmaxResult<bool>> {
            self.calls.lock().unwrap().push((
                request_id.to_string(),
                command.to_string(),
                cwd.to_string(),
            ));
            Box::pin(async move { Ok(self.allow) })
        }
    }

    #[derive(Default)]
    struct FakeQuestion {
        calls: Mutex<Vec<(String, String)>>,
        response: Value,
    }

    impl NativeQuestionBroker for FakeQuestion {
        fn request<'a>(
            &'a self,
            _session_id: &'a str,
            _invocation_id: &'a str,
            request_id: &'a str,
            params: &'a Value,
        ) -> BoxFuture<'a, ArgmaxResult<Value>> {
            self.calls
                .lock()
                .unwrap()
                .push((request_id.to_string(), params["itemId"].to_string()));
            Box::pin(async move { Ok(self.response.clone()) })
        }
    }

    #[tokio::test]
    async fn command_approval_roundtrip_returns_the_users_decision() {
        let approvals = FakeApproval {
            allow: true,
            ..FakeApproval::default()
        };
        let questions = FakeQuestion::default();
        let response = server_request_response(
            &json!({
                "jsonrpc": "2.0",
                "id": 50,
                "method": "item/commandExecution/requestApproval",
                "params": {
                    "threadId": "thread-1",
                    "turnId": "turn-1",
                    "itemId": "cmd-1",
                    "command": "rm -rf /tmp/build",
                    "cwd": "/tmp/project",
                }
            }),
            &approvals,
            &questions,
            "session-1",
            "invocation-1",
            "thread-1",
            "turn-1",
        )
        .await;
        assert_eq!(response["id"], 50);
        assert_eq!(response["result"]["decision"], "accept");
        assert_eq!(
            approvals.calls.lock().unwrap().as_slice(),
            &[(
                "50".to_string(),
                "rm -rf /tmp/build".to_string(),
                "/tmp/project".to_string(),
            )]
        );
    }

    #[tokio::test]
    async fn owned_child_approval_is_answered_but_a_stale_root_turn_is_rejected() {
        let approvals = FakeApproval {
            allow: true,
            ..FakeApproval::default()
        };
        let questions = FakeQuestion::default();
        let child_response = server_request_response(
            &json!({
                "id": "child-request",
                "method": "item/commandExecution/requestApproval",
                "params": {
                    "threadId": "child-1",
                    "turnId": "child-turn-1",
                    "command": ["cargo", "test"],
                    "cwd": "/tmp/project"
                }
            }),
            &approvals,
            &questions,
            "session-1",
            "invocation-1",
            "thread-1",
            "turn-1",
        )
        .await;
        assert_eq!(child_response["result"]["decision"], "accept");
        assert_eq!(approvals.calls.lock().unwrap().len(), 1);

        let stale_root_response = server_request_response(
            &json!({
                "id": "stale-root-request",
                "method": "item/fileChange/requestApproval",
                "params": {
                    "threadId": "thread-1",
                    "turnId": "old-turn",
                    "cwd": "/tmp/project"
                }
            }),
            &approvals,
            &questions,
            "session-1",
            "invocation-1",
            "thread-1",
            "turn-1",
        )
        .await;
        assert_eq!(stale_root_response["error"]["code"], -32602);
        assert_eq!(approvals.calls.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn permission_profile_grants_are_turn_scoped_and_reject_grants_nothing() {
        let permissions =
            json!({"network":{"enabled":true},"fileSystem":{"write":["/tmp/project"]}});
        for allow in [false, true] {
            let approvals = FakeApproval {
                allow,
                ..FakeApproval::default()
            };
            let questions = FakeQuestion::default();
            let response = server_request_response(&json!({"id":"permission-1","method":"item/permissions/requestApproval","params":{"threadId":"thread-1","turnId":"turn-1","permissions":permissions,"cwd":"/tmp/project"}}), &approvals, &questions, "session-1", "invocation-1", "thread-1", "turn-1").await;
            assert_eq!(response["id"], "permission-1");
            assert_eq!(response["result"]["scope"], "turn");
            assert_eq!(
                response["result"]["permissions"],
                if allow {
                    permissions.clone()
                } else {
                    json!({})
                }
            );
            assert!(approvals.calls.lock().unwrap()[0]
                .1
                .contains("current turn only"));
        }
    }

    #[tokio::test]
    async fn user_input_request_returns_the_question_brokers_answer() {
        let approvals = FakeApproval::default();
        let questions = FakeQuestion {
            response: json!({"answers":{"target":{"answers":["Desktop"]}}}),
            ..FakeQuestion::default()
        };
        let response = server_request_response(
            &json!({
                "jsonrpc": "2.0",
                "id": "question-1",
                "method": "item/tool/requestUserInput",
                "params": {
                    "threadId": "thread-1",
                    "turnId": "turn-1",
                    "itemId": "ask-1",
                    "isBlocking": true,
                    "questions": [{"id":"target","header":"Target","question":"Where?","options":[]}]
                },
            }),
            &approvals,
            &questions,
            "session-1",
            "invocation-1",
            "thread-1",
            "turn-1",
        )
        .await;
        assert_eq!(response["id"], "question-1");
        assert_eq!(
            response["result"]["answers"]["target"]["answers"],
            json!(["Desktop"])
        );
        assert!(approvals.calls.lock().unwrap().is_empty());
        assert_eq!(
            questions.calls.lock().unwrap().as_slice(),
            &[("question-1".to_string(), "\"ask-1\"".to_string())]
        );
    }

    #[tokio::test]
    async fn unsupported_mcp_elicitation_is_declined_without_a_protocol_error() {
        let response = server_request_response(
            &json!({
                "id": "elicitation-1",
                "method": "mcpServer/elicitation/request",
                "params": {
                    "threadId": "thread-1",
                    "turnId": "turn-1",
                    "serverName": "codex_apps",
                    "mode": "url",
                    "message": "Reconnect Slack",
                    "url": "https://example.com/reconnect",
                    "elicitationId": "reauth-1"
                }
            }),
            &FakeApproval::default(),
            &FakeQuestion::default(),
            "session-1",
            "invocation-1",
            "thread-1",
            "turn-1",
        )
        .await;

        assert_eq!(response["id"], "elicitation-1");
        assert_eq!(response["result"]["action"], "decline");
        assert_eq!(response["result"]["content"], Value::Null);
        assert!(response.get("error").is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fake_app_server_process_completes_a_translated_turn() {
        assert_fake_app_server_completes_turn(false).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fake_app_server_completes_after_close_agent_reports_stale_running_state() {
        assert_fake_app_server_completes_turn(true).await;
    }

    #[cfg(unix)]
    async fn assert_fake_app_server_completes_turn(close_child: bool) {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let server = temp.path().join("fake-codex-app-server");
        let script = r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"codexHome":"/tmp/codex","platformFamily":"unix","platformOs":"test","userAgent":"fake"}}'
      ;;
    *'"method":"thread/start"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"thread-1"},"model":"gpt-6-astra","modelProvider":"openai","cwd":"/tmp/project","approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":{"type":"workspaceWrite"}}}'
      ;;
    *'"method":"turn/start"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"turn":{"id":"turn-1","status":"inProgress","items":[]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/started","params":{"threadId":"thread-1","turn":{"id":"turn-1","status":"inProgress","items":[]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","turnId":"turn-1","completedAtMs":1,"item":{"id":"message-1","type":"agentMessage","text":"Finished from fake server"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","turnId":"turn-1","completedAtMs":2,"item":{"id":"spawn-1","type":"collabAgentToolCall","tool":"spawnAgent","status":"completed","senderThreadId":"thread-1","receiverThreadIds":["child-1"],"agentsStates":{"child-1":{"status":"running","message":null}}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"child-1","turnId":"child-turn-1","completedAtMs":3,"item":{"id":"child-message","type":"agentMessage","text":"CHILD TEXT MUST NOT LEAK"}}}'
__BEFORE_ROOT_COMPLETION__
      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-1","turn":{"id":"turn-1","status":"completed","items":[]}}}'
__AFTER_ROOT_COMPLETION__
      ;;
  esac
done
"#;
        let close_events = r#"      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"child-1","turn":{"id":"child-turn-1","status":"interrupted","items":[]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","turnId":"turn-1","item":{"id":"close-1","type":"collabAgentToolCall","tool":"closeAgent","status":"completed","senderThreadId":"thread-1","receiverThreadIds":["child-1"],"agentsStates":{"child-1":{"status":"running"}}}}}'"#;
        let child_completion = r#"      sleep 0.1
      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"child-1","turn":{"id":"child-turn-1","status":"completed","items":[]}}}'"#;
        let script = script
            .replace(
                "__BEFORE_ROOT_COMPLETION__",
                if close_child { close_events } else { "" },
            )
            .replace(
                "__AFTER_ROOT_COMPLETION__",
                if close_child { "" } else { child_completion },
            );
        fs::write(&server, script).unwrap();
        fs::set_permissions(&server, fs::Permissions::from_mode(0o755)).unwrap();

        let database = Arc::new(Database::open(temp.path().join("argmax.sqlite")).unwrap());
        let approvals = ApprovalService::new(Arc::clone(&database));
        let questions = QuestionService::new(database);
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&events);
        let callback: EventCallback = Arc::new(move |event| {
            captured.lock().unwrap().push(event);
        });
        let mut launch_input = input(PermissionMode::ProviderDefaults);
        launch_input.workspace_path = temp.path().to_path_buf();
        let _handle = launch_turn(
            server.to_str().unwrap(),
            &launch_input,
            None,
            approvals,
            questions,
            callback,
            &PromptGate::open(),
        )
        .await
        .unwrap();

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if events
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|event| event.r#type == ProviderRuntimeEventType::Exit)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("fake turn completed");

        let events = events.lock().unwrap();
        assert!(events.iter().any(|event| {
            event.message.contains("\"type\":\"thread.started\"")
                && event.message.contains("thread-1")
        }));
        assert!(events.iter().any(|event| {
            event.message.contains("Finished from fake server")
                && event.message.contains("agent_message")
        }));
        assert!(!events
            .iter()
            .any(|event| event.message.contains("CHILD TEXT MUST NOT LEAK")));
        assert_eq!(
            events.last().map(|event| (event.r#type, event.exit_code)),
            Some((ProviderRuntimeEventType::Exit, Some(0)))
        );
    }

    #[test]
    fn turn_input_state_follows_compaction_and_ingest() {
        let state = TurnInputState {
            compacting: AtomicBool::new(false),
            ingested: AtomicBool::new(false),
        };
        // Wire item types are camelCase; the emitted line is snake_case.
        let item = |item_type: &str| json!({ "item": { "id": "i1", "type": item_type } });

        state.observe("item/started", &item("contextCompaction"));
        assert!(state.compacting.load(Ordering::SeqCst));
        // A turn interrupted here delivered nothing: Codex ingests the prompt
        // only once the rewrite it runs first has finished.
        assert!(!state.ingested.load(Ordering::SeqCst));

        state.observe("item/completed", &item("contextCompaction"));
        assert!(!state.compacting.load(Ordering::SeqCst));
        assert!(!state.ingested.load(Ordering::SeqCst));

        state.observe("item/started", &item("userMessage"));
        assert!(state.ingested.load(Ordering::SeqCst));

        // Nothing else moves either flag, including a message that merely
        // mentions a turn.
        state.observe("item/completed", &item("agentMessage"));
        state.observe("turn/completed", &json!({ "turn": { "id": "turn-1" } }));
        assert!(!state.compacting.load(Ordering::SeqCst));
        assert!(state.ingested.load(Ordering::SeqCst));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fake_app_server_steers_the_active_turn_without_interrupting_it() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let server = temp.path().join("fake-codex-steer");
        fs::write(
            &server,
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"codexHome":"/tmp/codex","platformFamily":"unix","platformOs":"test","userAgent":"fake"}}'
      ;;
    *'"method":"thread/start"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"thread-1"},"model":"gpt-6-astra","modelProvider":"openai","cwd":"/tmp/project","approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":{"type":"workspaceWrite"}}}'
      ;;
    *'"method":"turn/start"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"turn":{"id":"turn-1","status":"inProgress","items":[]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/started","params":{"threadId":"thread-1","turn":{"id":"turn-1","status":"inProgress","items":[]}}}'
      ;;
    *'"method":"turn/steer"'*)
      printf '%s\n' "$line" > steer-request.json
      printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"turnId":"turn-1"}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","turnId":"turn-1","completedAtMs":1,"item":{"id":"message-1","type":"agentMessage","text":"original task complete with steer-token"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-1","turn":{"id":"turn-1","status":"completed","items":[]}}}'
      ;;
    *'"method":"turn/interrupt"'*)
      : > interrupted
      ;;
  esac
done
"#,
        )
        .unwrap();
        fs::set_permissions(&server, fs::Permissions::from_mode(0o755)).unwrap();

        let database = Arc::new(Database::open(temp.path().join("argmax.sqlite")).unwrap());
        let approvals = ApprovalService::new(Arc::clone(&database));
        let questions = QuestionService::new(database);
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&events);
        let callback: EventCallback = Arc::new(move |event| {
            captured.lock().unwrap().push(event);
        });
        let mut launch_input = input(PermissionMode::ProviderDefaults);
        launch_input.workspace_path = temp.path().to_path_buf();
        launch_input.prompt = "original task".into();
        let handle = launch_turn(
            server.to_str().unwrap(),
            &launch_input,
            None,
            approvals,
            questions,
            callback,
            &PromptGate::open(),
        )
        .await
        .unwrap();

        assert!(handle.supports_steering());
        handle.steer("steer-token").await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while !events
                .lock()
                .unwrap()
                .iter()
                .any(|event| event.r#type == ProviderRuntimeEventType::Exit)
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("steered fake Codex turn completed");

        let request: Value = serde_json::from_str(
            &fs::read_to_string(temp.path().join("steer-request.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(request["method"], "turn/steer");
        assert_eq!(request["params"]["threadId"], "thread-1");
        assert_eq!(request["params"]["expectedTurnId"], "turn-1");
        assert_eq!(request["params"]["input"][0]["text"], "steer-token");
        assert!(!temp.path().join("interrupted").exists());

        let events = events.lock().unwrap();
        assert!(events.iter().any(|event| {
            event
                .message
                .contains("original task complete with steer-token")
                && event.message.contains("agent_message")
        }));
        assert_eq!(
            events.last().map(|event| (event.r#type, event.exit_code)),
            Some((ProviderRuntimeEventType::Exit, Some(0)))
        );
    }

    #[ignore = "uses the installed Codex CLI and the developer account"]
    #[tokio::test]
    async fn live_codex_turn_consumes_steering_without_cancellation() {
        let binary = std::env::var("ARGMAX_LIVE_CODEX_BIN")
            .expect("set ARGMAX_LIVE_CODEX_BIN to the installed Codex CLI");
        let temp = tempfile::tempdir().unwrap();
        let status = std::process::Command::new("git")
            .arg("init")
            .arg("--quiet")
            .arg(temp.path())
            .status()
            .unwrap();
        assert!(status.success());

        let original_token = format!("ORIGINAL-{}", Uuid::new_v4());
        let steer_token = format!("STEER-{}", Uuid::new_v4());
        let database = Arc::new(Database::open(temp.path().join("argmax.sqlite")).unwrap());
        let approvals = ApprovalService::new(Arc::clone(&database));
        let questions = QuestionService::new(database);
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&events);
        let callback: EventCallback = Arc::new(move |event| {
            captured.lock().unwrap().push(event);
        });
        let mut launch_input = input(PermissionMode::AutoApprove);
        launch_input.session_id = Uuid::new_v4().to_string();
        launch_input.workspace_path = temp.path().to_path_buf();
        launch_input.model_label = "GPT-5.6 Luna".into();
        launch_input.model_id = ModelId::resolve(launch_input.provider, "gpt-5.6-luna");
        launch_input.reasoning_effort = Some(ReasoningEffort::Low);
        launch_input.prompt = format!(
            "Use the shell to run sleep 5, then finish the original task by including this exact token in your final response: {original_token}"
        );
        let handle = launch_turn(
            &binary,
            &launch_input,
            None,
            approvals,
            questions,
            callback,
            &PromptGate::open(),
        )
        .await
        .unwrap();
        handle
            .steer(&format!(
                "Also include this exact token in the same final response: {steer_token}"
            ))
            .await
            .unwrap();

        tokio::time::timeout(Duration::from_secs(90), async {
            loop {
                if events.lock().unwrap().iter().any(|event| {
                    matches!(
                        event.r#type,
                        ProviderRuntimeEventType::Exit | ProviderRuntimeEventType::Error
                    )
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("live Codex steering probe completed");

        let events = events.lock().unwrap();
        let output = events
            .iter()
            .map(|event| event.message.as_str())
            .collect::<String>();
        assert!(
            output.contains(&original_token),
            "missing original token: {output}"
        );
        assert!(
            output.contains(&steer_token),
            "missing steering token: {output}"
        );
        assert!(events.iter().any(|event| {
            event.r#type == ProviderRuntimeEventType::Exit && event.exit_code == Some(0)
        }));
        assert!(!output.contains("turn cancelled"));
    }
}
