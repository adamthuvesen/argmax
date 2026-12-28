//! OpenCode's authenticated per-turn HTTP/SSE runtime.
//!
//! `opencode run --format json` owns its permission loop and rejects every
//! request it cannot answer itself. The headless server exposes the same event
//! stream plus a real permission response endpoint, so Argmax can preserve the
//! existing JSON normalizer while answering the exact provider-owned gate.
//! The `question` tool blocks the same way: `question.asked` becomes a
//! question card, and the card's answer goes back to `/question/{id}/reply`.

use super::{
    adapters::opencode_variant_args_on,
    mcp_injection,
    normalizer::ProviderOutputStream,
    opencode_gateway::{self, OpencodeGateway},
    opencode_v2,
    prompt_gate::PromptGate,
    runtime::{
        BoxFuture, EventCallback, ProviderRuntimeEvent, ProviderRuntimeEventType,
        ProviderRuntimeHandle,
    },
    ProviderLaunchInput,
};
use crate::{
    approvals::service::ApprovalService,
    questions::service::{typed_answer_text, QuestionService},
    session_control::SessionLaunchProcessConfig,
};
use argmax_contracts::error::{ArgmaxError, ArgmaxResult};
#[cfg(test)]
use argmax_contracts::validation::AgentMode;
use argmax_contracts::validation::{PermissionMode, ProviderId};
use argmax_process::environment::build_provider_environment;
use argmax_store::time::now_iso;
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    net::TcpListener,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch},
    task::{JoinHandle, JoinSet},
};

const SERVER_USERNAME: &str = "opencode";

fn is_v2(endpoint: &str) -> bool {
    endpoint.ends_with("/api")
}
const SERVER_START_TIMEOUT: Duration = Duration::from_secs(15);
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const COMPACT_TIMEOUT: Duration = Duration::from_secs(300);
const SSE_READ_TIMEOUT: Duration = Duration::from_millis(250);
const SSE_CONNECT_RETRIES: u32 = 10;
const SSE_LINE_LIMIT: usize = 16 * 1024 * 1024;
const MAX_SESSION_LINEAGE_DEPTH: usize = 64;
const OPENCODE_CONFIG_CONTENT: &str = "OPENCODE_CONFIG_CONTENT";
/// How long an idle that arrived with guidance outstanding waits before the
/// turn is checked again. A message OpenCode stores after going idle starts a
/// new run within milliseconds; one it stored as its old run was ending never
/// does, and this is how long that takes to notice.
const STEER_IDLE_RECHECK: Duration = Duration::from_secs(3);
/// An acknowledged message that never shows up (OpenCode failed to store it)
/// cannot hold the turn open longer than this.
const STEER_IDLE_LIMIT: Duration = Duration::from_secs(30);

pub async fn launch_turn(
    binary_path: &str,
    input: &ProviderLaunchInput,
    config: Option<&SessionLaunchProcessConfig>,
    approvals: Arc<ApprovalService>,
    questions: Arc<QuestionService>,
    emit: EventCallback,
    prompt_gate: &PromptGate,
) -> ArgmaxResult<Arc<dyn ProviderRuntimeHandle>> {
    let port = available_loopback_port()?;
    let password = uuid::Uuid::new_v4().to_string();
    let version = super::discovery::opencode_version(binary_path)
        .await
        .ok_or_else(|| unavailable("detect the OpenCode version"))?;
    let v2 = opencode_v2::is_v2(&version);
    let prefix = if v2 { "/api" } else { "" };
    let endpoint = format!("http://{SERVER_USERNAME}:{password}@127.0.0.1:{port}{prefix}");

    let mut overrides = vec![("NO_COLOR".to_string(), "1".to_string())];
    if let Some(config) = config {
        overrides.extend(config.env_pairs());
    }
    let (mcp_environment, launch_scratch) = mcp_injection::launch_files(
        ProviderId::Opencode,
        &input.workspace_path,
        &input.session_id,
        config,
    );
    overrides.extend([
        (
            "OPENCODE_SERVER_USERNAME".to_string(),
            SERVER_USERNAME.to_string(),
        ),
        ("OPENCODE_SERVER_PASSWORD".to_string(), password),
    ]);
    let mut environment = build_provider_environment(overrides);
    // One read per turn: the server's config and every prompt it is sent
    // name the same gateway even if Settings changes mid-turn.
    let (gateway, mut gateway_config) = match opencode_gateway::launch_config() {
        Ok(launch) => launch,
        Err(error) => {
            launch_scratch.restore();
            return Err(error);
        }
    };
    if v2 {
        opencode_v2::declare_model(
            &mut gateway_config,
            &gateway.route_model_id(&input.model_id),
        );
    }
    if let Err(error) = merge_launch_environment(&mut environment, mcp_environment)
        .and_then(|()| {
            merge_launch_environment(
                &mut environment,
                vec![(
                    OPENCODE_CONFIG_CONTENT.to_string(),
                    gateway_config.to_string(),
                )],
            )
        })
        .and_then(|()| {
            if v2 {
                apply_v2_permissions(&mut environment, input)
            } else {
                apply_permission_override(&mut environment, input)
            }
        })
    {
        launch_scratch.restore();
        return Err(error);
    }

    let mut command = tokio::process::Command::new(binary_path);
    command
        .args([
            "serve",
            "--hostname",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--log-level",
            if v2 { "error" } else { "ERROR" },
        ])
        .current_dir(&input.workspace_path)
        .env_clear()
        .envs(environment)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(_) => {
            launch_scratch.restore();
            return Err(server_error(
                "OPENCODE_SERVER_SPAWN",
                "Could not start the OpenCode approval server",
            ));
        }
    };
    let kill_on_app_exit = crate::util::process_control::KillOnAppExit::register(child.id());

    let http = match opencode_client(HTTP_TIMEOUT) {
        Ok(http) => http,
        Err(error) => {
            let _ =
                crate::util::process_control::terminate_process_group_with_escalation(&mut child)
                    .await;
            launch_scratch.restore();
            return Err(error);
        }
    };
    let setup = prepare_turn(&http, &endpoint, input, gateway, prompt_gate).await;
    let (native_session_id, event_rx, sse_cancel, sse_task) = match setup {
        Ok(setup) => setup,
        Err(error) => {
            let _ =
                crate::util::process_control::terminate_process_group_with_escalation(&mut child)
                    .await;
            launch_scratch.restore();
            return Err(error);
        }
    };

    let (cancel, cancelled) = watch::channel(false);
    let (done_tx, done) = watch::channel(false);
    let disposed = Arc::new(AtomicBool::new(false));
    let steering = Arc::new(Steering::default());
    let steer_body = match prompt_body(input, gateway) {
        Ok(body) => body,
        Err(error) => {
            let _ =
                crate::util::process_control::terminate_process_group_with_escalation(&mut child)
                    .await;
            launch_scratch.restore();
            return Err(error);
        }
    };
    let handle = Arc::new(OpencodeServerHandle {
        cancel,
        done,
        disposed: Arc::clone(&disposed),
        steering: Arc::clone(&steering),
        http: http.clone(),
        endpoint: endpoint.clone(),
        directory: input.workspace_path.to_string_lossy().into_owned(),
        native_session_id: native_session_id.clone(),
        steer_body,
    });
    let input = input.clone();
    tokio::spawn(async move {
        let _kill_on_app_exit = kill_on_app_exit;
        run_turn(
            &http,
            &endpoint,
            input,
            native_session_id,
            approvals,
            questions,
            emit,
            child,
            launch_scratch,
            event_rx,
            sse_cancel,
            sse_task,
            cancelled,
            steering,
        )
        .await;
        disposed.store(true, Ordering::SeqCst);
        let _ = done_tx.send(true);
    });

    Ok(handle)
}

type PreparedTurn = (
    String,
    mpsc::UnboundedReceiver<SseMessage>,
    Arc<AtomicBool>,
    JoinHandle<()>,
);

async fn prepare_turn(
    http: &reqwest::Client,
    endpoint: &str,
    input: &ProviderLaunchInput,
    gateway: OpencodeGateway,
    prompt_gate: &PromptGate,
) -> ArgmaxResult<PreparedTurn> {
    wait_until_ready(http, endpoint).await?;
    let (event_tx, mut event_rx) = mpsc::unbounded_channel();
    let sse_cancel = Arc::new(AtomicBool::new(false));
    let sse_task = subscribe(
        endpoint.to_string(),
        input.workspace_path.to_string_lossy().into_owned(),
        Arc::clone(&sse_cancel),
        event_tx,
    );
    match tokio::time::timeout(Duration::from_secs(5), event_rx.recv()).await {
        Ok(Some(SseMessage::Connected)) => {}
        Ok(Some(SseMessage::Failed(message))) => return Err(message),
        Ok(Some(SseMessage::Event(_))) | Ok(Some(SseMessage::Closed)) | Ok(None) => {
            return Err(server_error(
                "OPENCODE_SSE_CONNECT",
                "OpenCode closed its event stream during startup",
            ));
        }
        Err(_) => {
            return Err(server_error(
                "OPENCODE_SSE_CONNECT",
                "OpenCode did not open its event stream in time",
            ));
        }
    }

    let native_session_id = native_session(http, endpoint, input).await?;
    // The server boots and opens its session while the checkpoint finishes;
    // the prompt waits for it.
    prompt_gate.wait_before_prompt(&input.session_id).await?;
    prompt(http, endpoint, input, &native_session_id, gateway).await?;
    Ok((native_session_id, event_rx, sse_cancel, sse_task))
}

async fn wait_until_ready(http: &reqwest::Client, endpoint: &str) -> ArgmaxResult<()> {
    let deadline = tokio::time::Instant::now() + SERVER_START_TIMEOUT;
    let url = if is_v2(endpoint) {
        format!("{endpoint}/session?limit=1")
    } else {
        format!("{endpoint}/global/health")
    };
    loop {
        let ready = matches!(
            http.get(&url).send().await,
            Ok(response) if !is_error_status(&response)
        );
        if ready {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(server_error(
                "OPENCODE_SERVER_START",
                "OpenCode did not start its approval server in time",
            ));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn native_session(
    http: &reqwest::Client,
    endpoint: &str,
    input: &ProviderLaunchInput,
) -> ArgmaxResult<String> {
    let directory = input.workspace_path.to_string_lossy().into_owned();
    let response = match input.resume_conversation_id.as_deref() {
        Some(id) if input.resume_fork => {
            validate_provider_id(id, "session")?;
            let response = send(
                post_json(
                    http,
                    &format!("{endpoint}/session/{id}/fork"),
                    &directory,
                    "{}",
                ),
                "fork the OpenCode session",
            )
            .await?;
            response_json(response, "fork session").await?
        }
        Some(id) => {
            validate_provider_id(id, "session")?;
            return Ok(id.to_string());
        }
        None => {
            let response = send(
                post_json(
                    http,
                    &format!("{endpoint}/session"),
                    &directory,
                    if is_v2(endpoint) {
                        json!({"location":{"directory":directory}}).to_string()
                    } else {
                        "{}".to_owned()
                    },
                ),
                "create an OpenCode session",
            )
            .await?;
            response_json(response, "create session").await?
        }
    };
    let response = response.get("data").unwrap_or(&response);
    let id = response
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid_response("read the session id"))?;
    validate_provider_id(id, "session")?;
    Ok(id.to_string())
}

async fn prompt(
    http: &reqwest::Client,
    endpoint: &str,
    input: &ProviderLaunchInput,
    native_session_id: &str,
    gateway: OpencodeGateway,
) -> ArgmaxResult<()> {
    if is_v2(endpoint) {
        let directory = input.workspace_path.to_string_lossy();
        let session = format!("{endpoint}/session/{native_session_id}");
        let model = opencode_v2::model(&prompt_body(input, gateway)?);
        send(
            post_json(
                http,
                &format!("{session}/model"),
                &directory,
                model.to_string(),
            ),
            "select the OpenCode model",
        )
        .await?;
        let (route, body) = if crate::providers::inputs::is_compact_command(&input.prompt) {
            ("compact", json!({}))
        } else {
            ("prompt", json!({"text":input.prompt}))
        };
        send(
            post_json(
                http,
                &format!("{session}/{route}"),
                &directory,
                body.to_string(),
            ),
            "send the OpenCode prompt",
        )
        .await?;
        return Ok(());
    }
    if crate::providers::inputs::is_compact_command(&input.prompt) {
        return compact(endpoint, input, native_session_id, gateway).await;
    }
    let body = prompt_body(input, gateway)?;
    let directory = input.workspace_path.to_string_lossy().into_owned();
    send(
        post_json(
            http,
            &format!("{endpoint}/session/{native_session_id}/prompt_async"),
            &directory,
            body.to_string(),
        ),
        "send the OpenCode prompt",
    )
    .await?;
    Ok(())
}

/// OpenCode has no compact slash command over the server API, so `/compact`
/// calls `session/{id}/summarize`. That route holds the request open until the
/// summary is written, which outlasts `HTTP_TIMEOUT`, so it gets its own client.
/// The event stream then reports `session.compacted` and `idle`, which end the
/// turn the same way a prompt does.
async fn compact(
    endpoint: &str,
    input: &ProviderLaunchInput,
    native_session_id: &str,
    gateway: OpencodeGateway,
) -> ArgmaxResult<()> {
    let (provider_id, model_id) = split_model_id(&input.model_id)?;
    let (provider_id, model_id) = gateway.route(&provider_id, &model_id);
    let body = json!({ "providerID": provider_id, "modelID": model_id });
    let http = opencode_client(COMPACT_TIMEOUT)?;
    let directory = input.workspace_path.to_string_lossy().into_owned();
    send(
        post_json(
            &http,
            &format!("{endpoint}/session/{native_session_id}/summarize"),
            &directory,
            body.to_string(),
        ),
        "compact the OpenCode session",
    )
    .await?;
    Ok(())
}

fn prompt_body(input: &ProviderLaunchInput, gateway: OpencodeGateway) -> ArgmaxResult<Value> {
    let (provider_id, model_id) = split_model_id(&input.model_id)?;
    let (provider_id, model_id) = gateway.route(&provider_id, &model_id);
    let mut body = json!({
        "model": { "providerID": provider_id, "modelID": model_id },
        "parts": [{ "type": "text", "text": input.prompt }],
    });
    if let Some(variant) = opencode_variant(input, gateway) {
        body["variant"] = Value::String(variant);
    }
    Ok(body)
}

#[allow(clippy::too_many_arguments)]
async fn run_turn(
    http: &reqwest::Client,
    endpoint: &str,
    input: ProviderLaunchInput,
    native_session_id: String,
    approvals: Arc<ApprovalService>,
    questions: Arc<QuestionService>,
    emit: EventCallback,
    mut child: tokio::process::Child,
    launch_scratch: mcp_injection::LaunchScratch,
    mut event_rx: mpsc::UnboundedReceiver<SseMessage>,
    sse_cancel: Arc<AtomicBool>,
    sse_task: JoinHandle<()>,
    mut cancelled: watch::Receiver<bool>,
    steering: Arc<Steering>,
) {
    let invocation_id = uuid::Uuid::new_v4().to_string();
    let directory = input.workspace_path.to_string_lossy().into_owned();
    let compacting = crate::providers::inputs::is_compact_command(&input.prompt);
    let mut stream = opencode_v2::Stream::default();
    let mut tracked_sessions = HashSet::from([native_session_id.clone()]);
    let mut seen_requests = HashSet::new();
    let mut active_requests = HashSet::new();
    // Permission and question requests each hold an HTTP reply open until
    // the user answers, so both run beside the event loop.
    let mut request_tasks: JoinSet<(String, ArgmaxResult<()>)> = JoinSet::new();
    let mut stream_started = false;
    let mut exit_code = 0;
    let mut was_cancelled = false;
    // When OpenCode reported an idle the turn did not close on, because
    // guidance was still on its way in.
    let mut deferred_idle_at: Option<tokio::time::Instant> = None;
    let mut idle_recheck_at = tokio::time::Instant::now();

    loop {
        tokio::select! {
            _ = cancelled.changed() => {
                was_cancelled = true;
                break;
            }
            _ = tokio::time::sleep_until(idle_recheck_at), if deferred_idle_at.is_some() => {
                let gave_up = deferred_idle_at.is_some_and(|at| at.elapsed() >= STEER_IDLE_LIMIT);
                if steering.try_close(true) || gave_up {
                    break;
                }
                idle_recheck_at = tokio::time::Instant::now() + STEER_IDLE_RECHECK;
            }
            outcome = request_tasks.join_next(), if !request_tasks.is_empty() => {
                match outcome {
                    Some(Ok((request_id, Ok(())))) => { active_requests.remove(&request_id); }
                    Some(Ok((request_id, Err(error)))) => {
                        active_requests.remove(&request_id);
                        emit_runtime(&emit, &input, ProviderRuntimeEventType::Error, ProviderOutputStream::System, error.to_string(), Some(1));
                        exit_code = 1;
                        break;
                    }
                    Some(Err(_)) => {
                        emit_runtime(&emit, &input, ProviderRuntimeEventType::Error, ProviderOutputStream::System, "OpenCode's permission or question response task stopped unexpectedly".to_string(), Some(1));
                        exit_code = 1;
                        break;
                    }
                    None => {}
                }
            }
            message = event_rx.recv() => {
                match message {
                    Some(SseMessage::Event(event)) => {
                        let event=if is_v2(endpoint) {
                            let Some(event)=stream.translate(event,&native_session_id) else {continue;};
                            event
                        }else{event};
                        if steering.observe(&event, &native_session_id) {
                            deferred_idle_at = None;
                        }
                        if let Some(session_id) = untracked_request_session(&event, &tracked_sessions) {
                            match session_lineage(
                                http,
                                endpoint,
                                &directory,
                                &session_id,
                                &tracked_sessions,
                            ).await {
                                Ok(Some(lineage)) => tracked_sessions.extend(lineage),
                                Ok(None) => {}
                                Err(error) => {
                                    emit_runtime(&emit, &input, ProviderRuntimeEventType::Error, ProviderOutputStream::System, error.to_string(), Some(1));
                                    exit_code = 1;
                                    break;
                                }
                            }
                        }
                        match classify_event(&event, &mut tracked_sessions, &native_session_id) {
                        EventAction::Output(line) => {
                            // The summary a compaction writes is for the model:
                            // the chat shows the seam, as it does for Claude.
                            if compacting
                                && matches!(
                                    line["type"].as_str(),
                                    Some("text" | "reasoning" | "step_start" | "step_finish")
                                )
                            {
                                continue;
                            }
                            if !stream_started {
                                stream_started = true;
                                emit_runtime(&emit, &input, ProviderRuntimeEventType::StreamStarted, ProviderOutputStream::Stdout, String::new(), None);
                            }
                            emit_runtime(&emit, &input, ProviderRuntimeEventType::Output, ProviderOutputStream::Stdout, format!("{line}\n"), None);
                        }
                        EventAction::Permission(request) => {
                            if seen_requests.insert(request.id.clone()) {
                                active_requests.insert(request.id.clone());
                                let http = http.clone();
                                let endpoint = endpoint.to_string();
                                let directory = directory.clone();
                                let approval_service = Arc::clone(&approvals);
                                let argmax_session_id = input.session_id.clone();
                                let invocation_id = invocation_id.clone();
                                let request_id = request.id.clone();
                                request_tasks.spawn(async move {
                                    let result = answer_permission(
                                        &http,
                                        &endpoint,
                                        &directory,
                                        &approval_service,
                                        &argmax_session_id,
                                        &invocation_id,
                                        &request,
                                    ).await;
                                    (request_id, result)
                                });
                            }
                        }
                        EventAction::Question(request) => {
                            if seen_requests.insert(request.id.clone()) {
                                let http = http.clone();
                                let endpoint = endpoint.to_string();
                                let directory = directory.clone();
                                let questions = Arc::clone(&questions);
                                let argmax_session_id = input.session_id.clone();
                                let invocation_id = invocation_id.clone();
                                let request_id = request.id.clone();
                                request_tasks.spawn(async move {
                                    let result = answer_question(
                                        &http,
                                        &endpoint,
                                        &directory,
                                        &questions,
                                        &argmax_session_id,
                                        &invocation_id,
                                        &request,
                                    ).await;
                                    (request_id, result)
                                });
                            }
                        }
                        EventAction::Error(line) => {
                            if !stream_started {
                                stream_started = true;
                                emit_runtime(&emit, &input, ProviderRuntimeEventType::StreamStarted, ProviderOutputStream::Stdout, String::new(), None);
                            }
                            emit_runtime(&emit, &input, ProviderRuntimeEventType::Output, ProviderOutputStream::Stdout, format!("{line}\n"), None);
                            exit_code = 1;
                            if is_v2(endpoint){break;}
                        }
                        EventAction::Complete => {
                            if is_v2(endpoint) {
                                // Execution success acknowledges all delivered inbox items.
                                let mut state=steering.lock();
                                if let Some(last)=state.user_message_ids.last().cloned(){
                                    state.answered_user_message_ids.insert(last);
                                }
                            }
                            if steering.try_close(false) {
                                break;
                            }
                            if deferred_idle_at.is_none() {
                                deferred_idle_at = Some(tokio::time::Instant::now());
                                idle_recheck_at = tokio::time::Instant::now() + STEER_IDLE_RECHECK;
                            }
                        }
                            EventAction::Ignore => {}
                        }
                    }
                    Some(SseMessage::Failed(error)) => {
                        emit_runtime(&emit, &input, ProviderRuntimeEventType::Error, ProviderOutputStream::System, error.to_string(), Some(1));
                        exit_code = 1;
                        break;
                    }
                    Some(SseMessage::Closed) | None => {
                        emit_runtime(&emit, &input, ProviderRuntimeEventType::Error, ProviderOutputStream::System, "OpenCode closed its event stream before the turn finished".to_string(), Some(1));
                        exit_code = 1;
                        break;
                    }
                    Some(SseMessage::Connected) => {}
                }
            }
        }
    }

    let steer_unanswered = steering.close();
    if steer_unanswered && !was_cancelled && exit_code == 0 {
        // OpenCode stored the guidance a moment after its loop last checked
        // for new messages, so nothing answered it. Rare, but it must not
        // look delivered.
        let error = json!({
            "name": "UnknownError",
            "data": { "message": "OpenCode finished the turn before it read the steered message. Send it again." },
        });
        emit_runtime(
            &emit,
            &input,
            ProviderRuntimeEventType::Output,
            ProviderOutputStream::Stdout,
            format!(
                "{}\n",
                run_envelope("error", &native_session_id, "error", &error)
            ),
            None,
        );
    }
    // A question left waiting is closed by the session's exit cleanup
    // (`cancel_session_pending`); only permissions need their ids here.
    request_tasks.abort_all();
    for request_id in active_requests {
        let _ = approvals.cancel_native_request(&input.session_id, &invocation_id, &request_id);
    }
    if was_cancelled {
        abort_session(
            http,
            endpoint,
            &input.workspace_path.to_string_lossy(),
            &native_session_id,
        )
        .await;
    }
    sse_cancel.store(true, Ordering::SeqCst);
    let _ = crate::util::process_control::terminate_process_group_with_escalation(&mut child).await;
    let _ = tokio::time::timeout(Duration::from_secs(1), sse_task).await;
    launch_scratch.restore();
    emit_runtime(
        &emit,
        &input,
        ProviderRuntimeEventType::Exit,
        ProviderOutputStream::System,
        String::new(),
        Some(exit_code),
    );
}

async fn answer_permission(
    http: &reqwest::Client,
    endpoint: &str,
    directory: &str,
    approvals: &ApprovalService,
    argmax_session_id: &str,
    invocation_id: &str,
    request: &PermissionRequest,
) -> ArgmaxResult<()> {
    let cwd = if request.cwd.is_empty() {
        directory
    } else {
        &request.cwd
    };
    let allowed = approvals
        .request_native(
            argmax_session_id,
            invocation_id,
            &request.id,
            &request.command,
            cwd,
            "opencode",
        )
        .await?;
    if is_v2(endpoint) {
        validate_provider_id(&request.session_id, "session")?;
        validate_provider_id(&request.id, "permission")?;
        let url = format!(
            "{endpoint}/session/{}/permission/{}/reply",
            request.session_id, request.id
        );
        send(
            post_json(
                http,
                &url,
                directory,
                json!({"decision":if allowed{"once"}else{"reject"}}).to_string(),
            ),
            "answer the OpenCode permission",
        )
        .await?;
        return Ok(());
    }
    reply_permission(
        http,
        endpoint,
        directory,
        &request.id,
        if allowed { "once" } else { "reject" },
    )
    .await
}

async fn reply_permission(
    http: &reqwest::Client,
    endpoint: &str,
    directory: &str,
    request_id: &str,
    reply: &'static str,
) -> ArgmaxResult<()> {
    validate_provider_id(request_id, "permission")?;
    send(
        post_json(
            http,
            &format!("{endpoint}/permission/{request_id}/reply"),
            directory,
            json!({ "reply": reply }).to_string(),
        ),
        "answer the OpenCode permission",
    )
    .await?;
    Ok(())
}

async fn answer_question(
    http: &reqwest::Client,
    endpoint: &str,
    directory: &str,
    questions: &QuestionService,
    argmax_session_id: &str,
    invocation_id: &str,
    request: &QuestionRequest,
) -> ArgmaxResult<()> {
    validate_provider_id(&request.id, "question")?;
    let result = questions
        .request_native(
            argmax_session_id,
            invocation_id,
            &request.id,
            &request.params,
        )
        .await;
    let answers = match result {
        Ok(response) => question_answers(&request.params, &response),
        // Too many questions or options for the card. Answer every question
        // with the reason, as Cursor's path does, so the turn goes on in prose
        // rather than failing.
        Err(ArgmaxError::ServiceError { sub_code, message })
            if sub_code == "QUESTION_REQUEST_INVALID" =>
        {
            let reason =
                format!("Argmax could not show this question ({message}). Ask in prose instead.");
            let count = request
                .params
                .get("questions")
                .and_then(Value::as_array)
                .map_or(1, Vec::len);
            Some(vec![vec![reason]; count])
        }
        Err(error) => {
            // The tool is blocked on this request. Rejecting it ends OpenCode's
            // run instead of leaving it waiting on a card that never appeared.
            let _ = reply_question(http, endpoint, directory, request, None).await;
            return Err(error);
        }
    };
    reply_question(http, endpoint, directory, request, answers).await
}

/// The service answers `{answers: {q1: {answers: [...]}}}` keyed by the ids
/// `question_request` assigned; OpenCode wants one label list per question, in
/// order. `None` is a dismissal, which OpenCode takes as a rejection.
fn question_answers(params: &Value, response: &Value) -> Option<Vec<Vec<String>>> {
    let answers = response.get("answers").and_then(Value::as_object)?;
    if answers.is_empty() {
        return None;
    }
    params
        .get("questions")
        .and_then(Value::as_array)?
        .iter()
        .map(|question| {
            let id = question.get("id").and_then(Value::as_str)?;
            answers
                .get(id)?
                .get("answers")
                .and_then(Value::as_array)?
                .iter()
                .map(|answer| {
                    answer
                        .as_str()
                        .map(|text| typed_answer_text(text).to_string())
                })
                .collect()
        })
        .collect()
}

async fn reply_question(
    http: &reqwest::Client,
    endpoint: &str,
    directory: &str,
    request: &QuestionRequest,
    answers: Option<Vec<Vec<String>>>,
) -> ArgmaxResult<()> {
    let request_id = &request.id;
    if is_v2(endpoint) {
        let sid = request.params["threadId"]
            .as_str()
            .ok_or_else(|| invalid_response("identify the form session"))?;
        validate_provider_id(sid, "session")?;
        let url = format!("{endpoint}/session/{sid}/form/{request_id}");
        let reply = answers.and_then(|a| opencode_v2::form_answer(request.fields.as_ref()?, a));
        let req = match reply {
            Some(body) => post_json(http, &format!("{url}/reply"), directory, body.to_string()),
            None => http.delete(url),
        };
        send(req, "answer the OpenCode form").await?;
        return Ok(());
    }
    let (url, body) = match answers {
        Some(answers) => (
            format!("{endpoint}/question/{request_id}/reply"),
            json!({ "answers": answers }).to_string(),
        ),
        None => (
            format!("{endpoint}/question/{request_id}/reject"),
            "{}".to_string(),
        ),
    };
    send(
        post_json(http, &url, directory, body),
        "answer the OpenCode question",
    )
    .await?;
    Ok(())
}

/// A permission or question from a session this turn does not track yet, such
/// as a child the stream reported before its `session.created`.
fn untracked_request_session(event: &Value, tracked_sessions: &HashSet<String>) -> Option<String> {
    matches!(
        event.get("type").and_then(Value::as_str),
        Some("permission.asked" | "question.asked")
    )
    .then(|| {
        event
            .pointer("/properties/sessionID")
            .and_then(Value::as_str)
    })
    .flatten()
    .filter(|session_id| !tracked_sessions.contains(*session_id))
    .map(str::to_string)
}

async fn session_lineage(
    http: &reqwest::Client,
    endpoint: &str,
    directory: &str,
    session_id: &str,
    tracked_sessions: &HashSet<String>,
) -> ArgmaxResult<Option<Vec<String>>> {
    validate_provider_id(session_id, "session")?;
    let mut lineage = Vec::new();
    let mut visited = HashSet::new();
    let mut current_id = session_id.to_string();
    for _ in 0..MAX_SESSION_LINEAGE_DEPTH {
        if tracked_sessions.contains(&current_id) {
            return Ok(Some(lineage));
        }
        if !visited.insert(current_id.clone()) {
            return Err(invalid_response("verify the OpenCode session lineage"));
        }

        let response = send(
            http.get(format!("{endpoint}/session/{current_id}"))
                .query(&[("directory", directory)]),
            "verify the OpenCode session lineage",
        )
        .await?;
        let session = response_json(response, "verify the OpenCode session lineage").await?;
        let session = session.get("data").unwrap_or(&session);
        let returned_id = session
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid_response("verify the OpenCode session lineage"))?;
        validate_provider_id(returned_id, "session")?;
        if returned_id != current_id {
            return Err(invalid_response("verify the OpenCode session lineage"));
        }
        lineage.push(current_id);

        match session.get("parentID") {
            Some(Value::String(parent_id)) => {
                validate_provider_id(parent_id, "session")?;
                current_id = parent_id.clone();
            }
            None | Some(Value::Null) => return Ok(None),
            Some(_) => {
                return Err(invalid_response("verify the OpenCode session lineage"));
            }
        }
    }
    if tracked_sessions.contains(&current_id) {
        return Ok(Some(lineage));
    }
    Err(server_error(
        "OPENCODE_SERVER_RESPONSE",
        "Could not verify the OpenCode session lineage: the lineage was too deep",
    ))
}

async fn abort_session(http: &reqwest::Client, endpoint: &str, directory: &str, session_id: &str) {
    let route = if is_v2(endpoint) {
        "interrupt"
    } else {
        "abort"
    };
    let _ = http
        .post(format!("{endpoint}/session/{session_id}/{route}"))
        .query(&[("directory", directory)])
        .send()
        .await;
}

fn subscribe(
    endpoint: String,
    directory: String,
    cancel: Arc<AtomicBool>,
    sender: mpsc::UnboundedSender<SseMessage>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        crate::util::tls::install_crypto_provider();
        let stream_http = match reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .build()
        {
            Ok(client) => client,
            Err(_) => {
                let _ = sender.send(SseMessage::Failed(unavailable(
                    "subscribe to OpenCode events",
                )));
                return;
            }
        };
        // The authenticated URL's userinfo becomes a Basic authorization
        // header. Errors are sanitized before leaving this module.
        // The health check can pass just before the listener drops a first
        // connection, so a transport failure gets a few quick retries. The
        // caller waits 5s for `Connected`, so stay inside that.
        let mut attempts_left = SSE_CONNECT_RETRIES;
        let mut response = loop {
            match stream_http
                .get(format!("{endpoint}/event"))
                .query(&[("directory", &directory)])
                .header("Accept", "text/event-stream")
                .send()
                .await
            {
                Ok(response) if is_error_status(&response) => {
                    let _ = sender.send(SseMessage::Failed(status_error(
                        "subscribe to OpenCode events",
                        response.status().as_u16(),
                    )));
                    return;
                }
                Ok(response) => break response,
                Err(_) if attempts_left > 0 && !cancel.load(Ordering::SeqCst) => {
                    attempts_left -= 1;
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
                Err(_) => {
                    let _ = sender.send(SseMessage::Failed(unavailable(
                        "subscribe to OpenCode events",
                    )));
                    return;
                }
            }
        };
        let _ = sender.send(SseMessage::Connected);
        let mut buffer = Vec::new();
        let mut data = Vec::new();
        loop {
            if cancel.load(Ordering::SeqCst) {
                return;
            }
            // The timeout only wakes the loop to look at `cancel`; a chunk that
            // was not ready yet is read on the next pass.
            let chunk = match tokio::time::timeout(SSE_READ_TIMEOUT, response.chunk()).await {
                Err(_) => {
                    if buffer.len() > SSE_LINE_LIMIT {
                        let _ = sender.send(SseMessage::Failed(sse_too_large()));
                        return;
                    }
                    continue;
                }
                Ok(Err(_)) => {
                    let _ = sender.send(SseMessage::Failed(server_error(
                        "OPENCODE_SSE_READ",
                        "Could not read OpenCode's event stream",
                    )));
                    return;
                }
                Ok(Ok(chunk)) => chunk,
            };
            let at_end = chunk.is_none();
            if let Some(chunk) = chunk {
                buffer.extend_from_slice(&chunk);
            }
            while let Some(newline) = buffer.iter().position(|&byte| byte == b'\n') {
                let line: Vec<u8> = buffer.drain(..=newline).collect();
                if let Err(error) = read_sse_line(&line, &mut data, &sender) {
                    let _ = sender.send(SseMessage::Failed(error));
                    return;
                }
            }
            if buffer.len() > SSE_LINE_LIMIT {
                let _ = sender.send(SseMessage::Failed(sse_too_large()));
                return;
            }
            if at_end {
                if !buffer.is_empty() {
                    let line = std::mem::take(&mut buffer);
                    if let Err(error) = read_sse_line(&line, &mut data, &sender) {
                        let _ = sender.send(SseMessage::Failed(error));
                        return;
                    }
                }
                let _ = sender.send(SseMessage::Closed);
                return;
            }
        }
    })
}

/// One line of the event stream: a `data:` field adds to the pending event,
/// and a blank line sends it.
fn read_sse_line(
    line: &[u8],
    data: &mut Vec<String>,
    sender: &mpsc::UnboundedSender<SseMessage>,
) -> ArgmaxResult<()> {
    if line.len() > SSE_LINE_LIMIT {
        return Err(sse_too_large());
    }
    let text = std::str::from_utf8(line)
        .map_err(|_| server_error("OPENCODE_SSE_PARSE", "OpenCode sent non-UTF-8 event data"))?;
    let text = text.trim_end_matches(['\r', '\n']);
    if text.is_empty() {
        if !data.is_empty() {
            let payload = data.join("\n");
            data.clear();
            let event = serde_json::from_str(&payload).map_err(|_| {
                server_error("OPENCODE_SSE_PARSE", "OpenCode sent an invalid JSON event")
            })?;
            let _ = sender.send(SseMessage::Event(event));
        }
    } else if let Some(value) = text.strip_prefix("data:") {
        data.push(value.strip_prefix(' ').unwrap_or(value).to_string());
    }
    Ok(())
}

fn sse_too_large() -> ArgmaxError {
    server_error(
        "OPENCODE_SSE_PARSE",
        "OpenCode sent an event that exceeded the size limit",
    )
}

enum SseMessage {
    Connected,
    Event(Value),
    Failed(ArgmaxError),
    Closed,
}

#[derive(Debug, PartialEq)]
struct PermissionRequest {
    session_id: String,
    id: String,
    command: String,
    cwd: String,
}

/// An OpenCode `question.asked` request, carried in the question service's
/// request shape.
#[derive(Debug, PartialEq)]
struct QuestionRequest {
    fields: Option<Value>,
    id: String,
    params: Value,
}

#[derive(Debug, PartialEq)]
enum EventAction {
    Output(Value),
    Permission(PermissionRequest),
    Question(QuestionRequest),
    Error(Value),
    Complete,
    Ignore,
}

fn classify_event(
    event: &Value,
    tracked_sessions: &mut HashSet<String>,
    root_session_id: &str,
) -> EventAction {
    let event_type = event.get("type").and_then(Value::as_str);
    let properties = event.get("properties").and_then(Value::as_object);
    match event_type {
        Some("session.created") => {
            let info = properties.and_then(|value| value.get("info"));
            let parent_id = info
                .and_then(|value| value.get("parentID"))
                .and_then(Value::as_str);
            let session_id = info
                .and_then(|value| value.get("id"))
                .and_then(Value::as_str);
            if parent_id.is_some_and(|id| tracked_sessions.contains(id)) {
                if let Some(id) = session_id {
                    tracked_sessions.insert(id.to_string());
                }
            }
            EventAction::Ignore
        }
        Some("message.part.updated") => {
            let Some(part) = properties.and_then(|value| value.get("part")) else {
                return EventAction::Ignore;
            };
            if part.get("sessionID").and_then(Value::as_str) != Some(root_session_id) {
                return EventAction::Ignore;
            }
            let part_type = part.get("type").and_then(Value::as_str);
            let status = part.pointer("/state/status").and_then(Value::as_str);
            let is_native_task = part.get("tool").and_then(Value::as_str) == Some("task");
            let output_type = match part_type {
                // A native `task` call also reports through its running state,
                // which carries the child session identity, so the launch can
                // surface while the subagent works. The terminal envelope
                // arrives later and closes the row; everything between is
                // normalizer bookkeeping. Quick tools keep arriving once,
                // completed.
                Some("tool")
                    if matches!(status, Some("completed" | "error"))
                        || (is_native_task && status == Some("running")) =>
                {
                    Some("tool_use")
                }
                Some("step-start") => Some("step_start"),
                Some("step-finish") => Some("step_finish"),
                Some("text") if part.pointer("/time/end").is_some() => Some("text"),
                Some("reasoning") if part.pointer("/time/end").is_some() => Some("reasoning"),
                _ => None,
            };
            output_type
                .map(|kind| EventAction::Output(run_envelope(kind, root_session_id, "part", part)))
                .unwrap_or(EventAction::Ignore)
        }
        Some("session.error") => {
            let session_id = properties
                .and_then(|value| value.get("sessionID"))
                .and_then(Value::as_str);
            if session_id != Some(root_session_id) {
                return EventAction::Ignore;
            }
            let Some(error) = properties.and_then(|value| value.get("error")) else {
                return EventAction::Ignore;
            };
            EventAction::Error(run_envelope("error", root_session_id, "error", error))
        }
        Some("session.compacted") => {
            let session_id = properties
                .and_then(|value| value.get("sessionID"))
                .and_then(Value::as_str);
            if session_id == Some(root_session_id) {
                EventAction::Output(run_envelope(
                    "compacted",
                    root_session_id,
                    "compaction",
                    &json!({}),
                ))
            } else {
                EventAction::Ignore
            }
        }
        Some("session.status") => {
            let session_id = properties
                .and_then(|value| value.get("sessionID"))
                .and_then(Value::as_str);
            let status = properties
                .and_then(|value| value.get("status"))
                .and_then(|value| value.get("type"))
                .and_then(Value::as_str);
            if session_id == Some(root_session_id) && status == Some("idle") {
                EventAction::Complete
            } else {
                EventAction::Ignore
            }
        }
        Some("permission.asked") => {
            let Some(properties) = properties else {
                return EventAction::Ignore;
            };
            let native_session_id = properties.get("sessionID").and_then(Value::as_str);
            if !native_session_id.is_some_and(|id| tracked_sessions.contains(id)) {
                return EventAction::Ignore;
            }
            let Some(id) = properties.get("id").and_then(Value::as_str) else {
                return EventAction::Ignore;
            };
            let cwd = properties
                .get("metadata")
                .and_then(Value::as_object)
                .and_then(|metadata| metadata.get("cwd"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            EventAction::Permission(PermissionRequest {
                id: id.to_string(),
                session_id: native_session_id.unwrap_or_default().to_owned(),
                command: permission_command(properties),
                cwd,
            })
        }
        Some("question.asked") => {
            let Some(properties) = properties else {
                return EventAction::Ignore;
            };
            let native_session_id = properties.get("sessionID").and_then(Value::as_str);
            if !native_session_id.is_some_and(|id| tracked_sessions.contains(id)) {
                return EventAction::Ignore;
            }
            question_request(properties)
                .map(EventAction::Question)
                .unwrap_or(EventAction::Ignore)
        }
        _ => EventAction::Ignore,
    }
}

/// Translate OpenCode's question into the request the question service
/// validates. OpenCode's questions have no ids, so position names them, and
/// its `custom` (default true) is the card's free-text "Other" choice.
fn question_request(properties: &Map<String, Value>) -> Option<QuestionRequest> {
    let id = properties.get("id").and_then(Value::as_str)?;
    let session_id = properties.get("sessionID").and_then(Value::as_str)?;
    let questions = properties
        .get("questions")
        .and_then(Value::as_array)?
        .iter()
        .enumerate()
        .map(|(index, question)| {
            json!({
                "id": format!("q{}", index + 1),
                "header": question.get("header").cloned().unwrap_or(Value::Null),
                "question": question.get("question").cloned().unwrap_or(Value::Null),
                "options": question.get("options").cloned().unwrap_or(Value::Null),
                "multiSelect": question.get("multiple").and_then(Value::as_bool).unwrap_or(false),
                "isOther": question.get("custom").and_then(Value::as_bool).unwrap_or(true),
            })
        })
        .collect::<Vec<_>>();
    Some(QuestionRequest {
        fields: properties.get("fields").cloned(),
        id: id.to_string(),
        params: json!({
            "provider": "opencode",
            "isBlocking": true,
            "itemId": id,
            "threadId": session_id,
            "turnId": properties
                .get("tool")
                .and_then(|tool| tool.get("messageID"))
                .and_then(Value::as_str)
                .unwrap_or(id),
            "questions": questions,
        }),
    })
}

fn run_envelope(kind: &str, session_id: &str, key: &str, value: &Value) -> Value {
    json!({
        "type": kind,
        "timestamp": chrono::Utc::now().timestamp_millis(),
        "sessionID": session_id,
        key: value,
    })
}

fn permission_command(properties: &Map<String, Value>) -> String {
    properties
        .get("metadata")
        .and_then(Value::as_object)
        .and_then(|metadata| metadata.get("command"))
        .and_then(Value::as_str)
        .filter(|command| !command.trim().is_empty())
        .map(str::to_string)
        .or_else(|| {
            properties
                .get("patterns")
                .and_then(Value::as_array)
                .map(|patterns| {
                    patterns
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .filter(|patterns| !patterns.is_empty())
        })
        .or_else(|| {
            properties
                .get("permission")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| "OpenCode permission request".to_string())
}

// Keep permissions scoped to the server process. Patching the session
// itself would leave a full-access grant behind after this turn.
fn apply_v2_permissions(
    environment: &mut Vec<(String, String)>,
    input: &ProviderLaunchInput,
) -> ArgmaxResult<()> {
    let effect = match input.permission_mode {
        PermissionMode::ProviderDefaults => return Ok(()),
        PermissionMode::AutoApprove => "allow",
        PermissionMode::AskEachTime => "ask",
    };
    let config = json!({"permissions":[{"action":"*","resource":"*","effect":effect}]});
    merge_launch_environment(
        environment,
        vec![(OPENCODE_CONFIG_CONTENT.into(), config.to_string())],
    )
}

fn apply_permission_override(
    environment: &mut Vec<(String, String)>,
    input: &ProviderLaunchInput,
) -> ArgmaxResult<()> {
    let permission = match input.permission_mode {
        PermissionMode::ProviderDefaults => return Ok(()),
        PermissionMode::AutoApprove => "allow",
        PermissionMode::AskEachTime => "ask",
    };
    let config = environment
        .iter_mut()
        .find(|(name, _)| name == OPENCODE_CONFIG_CONTENT);
    if let Some((_, body)) = config {
        let mut value = parse_inline_config(body)?;
        value
            .as_object_mut()
            .expect("parse_inline_config returned a non-object")
            .insert(
                "permission".to_string(),
                Value::String(permission.to_string()),
            );
        *body = value.to_string();
    } else {
        environment.push((
            OPENCODE_CONFIG_CONTENT.to_string(),
            json!({ "permission": permission }).to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn merge_launch_environment(
    environment: &mut Vec<(String, String)>,
    launch_environment: Vec<(String, String)>,
) -> ArgmaxResult<()> {
    for (name, body) in launch_environment {
        if name != OPENCODE_CONFIG_CONTENT {
            if let Some((_, existing)) = environment
                .iter_mut()
                .find(|(existing_name, _)| existing_name == &name)
            {
                *existing = body;
            } else {
                environment.push((name, body));
            }
            continue;
        }

        let launch_config = parse_inline_config(&body)?;
        if let Some((_, inherited_body)) = environment
            .iter_mut()
            .find(|(existing_name, _)| existing_name == OPENCODE_CONFIG_CONTENT)
        {
            let mut inherited_config = parse_inline_config(inherited_body)?;
            deep_merge(&mut inherited_config, launch_config);
            *inherited_body = inherited_config.to_string();
        } else {
            environment.push((name, launch_config.to_string()));
        }
    }
    Ok(())
}

fn parse_inline_config(body: &str) -> ArgmaxResult<Value> {
    let value: Value = serde_json::from_str(body).map_err(|_| {
        server_error(
            "OPENCODE_CONFIG",
            "OpenCode's inline launch config is not valid JSON",
        )
    })?;
    if value.is_object() {
        Ok(value)
    } else {
        Err(server_error(
            "OPENCODE_CONFIG",
            "OpenCode's inline launch config must be a JSON object",
        ))
    }
}

fn deep_merge(target: &mut Value, incoming: Value) {
    match (target, incoming) {
        (Value::Object(target), Value::Object(incoming)) => {
            for (key, value) in incoming {
                if let Some(existing) = target.get_mut(&key) {
                    deep_merge(existing, value);
                } else {
                    target.insert(key, value);
                }
            }
        }
        (target, incoming) => *target = incoming,
    }
}

fn opencode_variant(input: &ProviderLaunchInput, gateway: OpencodeGateway) -> Option<String> {
    let args = opencode_variant_args_on(&input.model_id, input.reasoning_effort, gateway);
    args.windows(2)
        .find(|pair| pair[0] == "--variant")
        .map(|pair| pair[1].clone())
}

fn split_model_id(model_id: &str) -> ArgmaxResult<(String, String)> {
    let (provider, model) = model_id.split_once('/').ok_or_else(|| {
        server_error(
            "OPENCODE_MODEL",
            "OpenCode model ids must include a provider and model",
        )
    })?;
    if provider.is_empty() || model.is_empty() {
        return Err(server_error(
            "OPENCODE_MODEL",
            "OpenCode model ids must include a provider and model",
        ));
    }
    Ok((provider.to_string(), model.to_string()))
}

fn available_loopback_port() -> ArgmaxResult<u16> {
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .map_err(|_| {
            server_error(
                "OPENCODE_SERVER_PORT",
                "Could not reserve a local port for OpenCode",
            )
        })
}

fn validate_provider_id(id: &str, kind: &str) -> ArgmaxResult<()> {
    if !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        Ok(())
    } else {
        Err(server_error(
            "OPENCODE_RESPONSE",
            format!("OpenCode returned an invalid {kind} id"),
        ))
    }
}

/// Loopback client for the OpenCode server. `read_timeout` bounds each read,
/// not the whole request, so a long reply that keeps sending still lands.
fn opencode_client(read_timeout: Duration) -> ArgmaxResult<reqwest::Client> {
    crate::util::tls::install_crypto_provider();
    reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(250))
        .read_timeout(read_timeout)
        .build()
        .map_err(|_| unavailable("start the OpenCode client"))
}

fn post_json(
    http: &reqwest::Client,
    url: &str,
    directory: &str,
    body: impl Into<reqwest::Body>,
) -> reqwest::RequestBuilder {
    http.post(url)
        .query(&[("directory", directory)])
        .header("Content-Type", "application/json")
        .body(body)
}

/// Sends the request and turns a transport failure or an HTTP error status
/// into the sanitized error this module reports.
async fn send(request: reqwest::RequestBuilder, action: &str) -> ArgmaxResult<reqwest::Response> {
    let response = request.send().await.map_err(|_| unavailable(action))?;
    if is_error_status(&response) {
        return Err(status_error(action, response.status().as_u16()));
    }
    Ok(response)
}

fn is_error_status(response: &reqwest::Response) -> bool {
    response.status().is_client_error() || response.status().is_server_error()
}

fn status_error(action: &str, status: u16) -> ArgmaxError {
    server_error(
        "OPENCODE_SERVER_HTTP",
        format!("Could not {action}: OpenCode returned HTTP {status}"),
    )
}

fn unavailable(action: &str) -> ArgmaxError {
    server_error(
        "OPENCODE_SERVER_HTTP",
        format!("Could not {action}: OpenCode was unavailable"),
    )
}

fn invalid_response(action: &str) -> ArgmaxError {
    server_error(
        "OPENCODE_SERVER_RESPONSE",
        format!("Could not {action}: OpenCode returned an invalid response"),
    )
}

async fn response_json(response: reqwest::Response, action: &str) -> ArgmaxResult<Value> {
    let body = response
        .text()
        .await
        .map_err(|_| invalid_response(action))?;
    serde_json::from_str(&body).map_err(|_| invalid_response(action))
}

fn server_error(code: &'static str, message: impl Into<String>) -> ArgmaxError {
    ArgmaxError::service(code, message.into())
}

fn emit_runtime(
    emit: &EventCallback,
    input: &ProviderLaunchInput,
    kind: ProviderRuntimeEventType,
    stream: ProviderOutputStream,
    message: String,
    exit_code: Option<i32>,
) {
    emit(ProviderRuntimeEvent {
        session_id: input.session_id.clone(),
        r#type: kind,
        stream,
        message,
        exit_code,
        created_at: now_iso(),
    });
}

/// Guidance sent into a running turn, shared by the handle that sends it and
/// the loop that decides when the turn is over.
///
/// OpenCode takes a `prompt_async` for a busy session into the run already
/// going: the message is stored and the loop reads it at its next step, after
/// the current tool call. The HTTP 204 comes back before that store happens,
/// so an idle can arrive for a run that has not seen the message yet. OpenCode
/// then starts a fresh run for it, and the turn has to stay open for that run
/// instead of shutting the server down under it.
#[derive(Default)]
struct Steering {
    state: Mutex<SteeringState>,
}

#[derive(Default)]
struct SteeringState {
    closed: bool,
    /// The root session has been busy, so the turn's own prompt is stored and
    /// counted; a steer before that could be mistaken for it.
    started: bool,
    in_flight: usize,
    acknowledged: usize,
    /// How many root user messages must be seen before the turn may close.
    required_user_messages: usize,
    user_message_ids: Vec<String>,
    answered_user_message_ids: HashSet<String>,
}

impl SteeringState {
    /// Guidance was acknowledged and the newest user message has no finished
    /// answer. OpenCode's loop only goes idle once its newest message is
    /// answered, so this means the guidance arrived after it last looked.
    fn steer_unanswered(&self) -> bool {
        self.acknowledged > 0
            && self
                .user_message_ids
                .last()
                .is_some_and(|id| !self.answered_user_message_ids.contains(id))
    }
}

impl Steering {
    fn lock(&self) -> std::sync::MutexGuard<'_, SteeringState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Records the root session's user messages and the ones its assistant
    /// messages answered. True when the root session reports it is running.
    fn observe(&self, event: &Value, root_session_id: &str) -> bool {
        let Some(properties) = event.get("properties") else {
            return false;
        };
        match event.get("type").and_then(Value::as_str) {
            Some("message.updated") => {
                let Some(info) = properties.get("info").filter(|info| {
                    info.get("sessionID").and_then(Value::as_str) == Some(root_session_id)
                }) else {
                    return false;
                };
                let mut state = self.lock();
                match info.get("role").and_then(Value::as_str) {
                    Some("user") => {
                        if let Some(id) = info.get("id").and_then(Value::as_str) {
                            if !state.user_message_ids.iter().any(|seen| seen == id) {
                                state.user_message_ids.push(id.to_string());
                            }
                        }
                    }
                    Some("assistant") => {
                        let finished = info
                            .get("finish")
                            .and_then(Value::as_str)
                            .is_some_and(|finish| !matches!(finish, "tool-calls" | "unknown"));
                        if finished || info.get("error").is_some_and(|error| !error.is_null()) {
                            if let Some(parent) = info.get("parentID").and_then(Value::as_str) {
                                state.answered_user_message_ids.insert(parent.to_string());
                            }
                        }
                    }
                    _ => {}
                }
                false
            }
            Some("session.status") => {
                let busy = properties.get("sessionID").and_then(Value::as_str)
                    == Some(root_session_id)
                    && properties
                        .pointer("/status/type")
                        .and_then(Value::as_str)
                        .is_some_and(|status| status != "idle");
                if busy {
                    self.lock().started = true;
                }
                busy
            }
            _ => false,
        }
    }

    /// Closes the turn to further guidance once OpenCode has seen everything
    /// it acknowledged. `waited` is a re-check after [`STEER_IDLE_RECHECK`]:
    /// a message seen by then with no new run following was stored as the old
    /// run ended, and waiting longer will not answer it.
    fn try_close(&self, waited: bool) -> bool {
        let mut state = self.lock();
        if state.in_flight > 0 || state.user_message_ids.len() < state.required_user_messages {
            return false;
        }
        if !waited && state.steer_unanswered() {
            return false;
        }
        state.closed = true;
        true
    }

    /// Closes unconditionally, reporting whether acknowledged guidance was
    /// left unanswered.
    fn close(&self) -> bool {
        let mut state = self.lock();
        state.closed = true;
        state.steer_unanswered()
    }

    fn begin_steer(&self) -> ArgmaxResult<()> {
        let mut state = self.lock();
        if state.closed {
            return Err(ArgmaxError::service(
                "STEER_NOT_RUNNING",
                "The OpenCode turn has finished. This follow-up is still queued.",
            ));
        }
        if !state.started {
            return Err(ArgmaxError::service(
                "STEER_NOT_READY",
                "OpenCode has not started the turn yet. This follow-up is still queued.",
            ));
        }
        state.in_flight += 1;
        state.required_user_messages = state
            .required_user_messages
            .max(state.user_message_ids.len())
            + 1;
        Ok(())
    }

    fn finish_steer(&self, delivered: bool) {
        let mut state = self.lock();
        state.in_flight -= 1;
        if delivered {
            state.acknowledged += 1;
        } else {
            state.required_user_messages -= 1;
        }
    }
}

fn steer_unconfirmed() -> ArgmaxError {
    ArgmaxError::service(
        "STEER_DELIVERY_UNKNOWN",
        "OpenCode did not confirm the guidance. Check the chat before sending again.",
    )
}

struct OpencodeServerHandle {
    cancel: watch::Sender<bool>,
    done: watch::Receiver<bool>,
    disposed: Arc<AtomicBool>,
    steering: Arc<Steering>,
    http: reqwest::Client,
    endpoint: String,
    directory: String,
    native_session_id: String,
    /// The turn's own prompt body — model and variant — for guidance to reuse.
    steer_body: Value,
}

impl ProviderRuntimeHandle for OpencodeServerHandle {
    fn accepts_input(&self) -> bool {
        false
    }

    fn disposed(&self) -> bool {
        self.disposed.load(Ordering::SeqCst)
    }

    fn supports_steering(&self) -> bool {
        true
    }

    fn steer<'a>(&'a self, prompt: &'a str) -> BoxFuture<'a, ArgmaxResult<()>> {
        Box::pin(async move {
            self.steering.begin_steer()?;
            let mut body = self.steer_body.clone();
            body["parts"] = json!([{ "type": "text", "text": prompt }]);
            let route = if is_v2(&self.endpoint) {
                body = json!({"delivery":"steer","text":prompt});
                "prompt"
            } else {
                "prompt_async"
            };
            let url = format!(
                "{}/session/{}/{route}",
                self.endpoint, self.native_session_id
            );
            let result = match post_json(&self.http, &url, &self.directory, body.to_string())
                .send()
                .await
            {
                Ok(response) if is_error_status(&response) => Err(ArgmaxError::service(
                    "STEER_REJECTED",
                    format!(
                        "OpenCode refused the guidance with HTTP {}.",
                        response.status().as_u16()
                    ),
                )),
                Ok(_) => Ok(()),
                Err(error) if error.is_connect() => Err(ArgmaxError::service(
                    "STEER_NOT_RUNNING",
                    "The OpenCode turn has finished. This follow-up is still queued.",
                )),
                // A timeout may have reached the server; resending could
                // deliver the same guidance twice.
                Err(_) => Err(steer_unconfirmed()),
            };
            self.steering.finish_steer(result.is_ok());
            result
        })
    }

    fn send_input(&self, _input: &str) {}

    fn resize(&self, _cols: u16, _rows: u16) {}

    fn terminate(&self) -> BoxFuture<'_, ArgmaxResult<()>> {
        Box::pin(async move {
            let _ = self.cancel.send(true);
            let mut done = self.done.clone();
            if !*done.borrow() {
                tokio::time::timeout(Duration::from_secs(5), done.changed())
                    .await
                    .map_err(|_| {
                        server_error(
                            "OPENCODE_SERVER_STOP",
                            "OpenCode did not stop its turn in time",
                        )
                    })?
                    .map_err(|_| {
                        server_error(
                            "OPENCODE_SERVER_STOP",
                            "OpenCode's turn stopped unexpectedly",
                        )
                    })?;
            }
            Ok(())
        })
    }
}

impl Drop for OpencodeServerHandle {
    fn drop(&mut self) {
        let _ = self.cancel.send(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::model_catalogue::ModelId;
    use axum::{
        body::Body,
        extract::{Path, State},
        http::{header, HeaderMap},
        response::Response,
        routing::{get, post},
        Json, Router,
    };
    use std::{collections::HashMap, sync::Mutex};

    fn input(permission_mode: PermissionMode, agent_mode: AgentMode) -> ProviderLaunchInput {
        ProviderLaunchInput {
            provider: ProviderId::Opencode,
            session_id: "argmax-session".to_string(),
            workspace_path: "/workspace".into(),
            prompt: "Do the work".to_string(),
            model_label: "GLM".to_string(),
            model_id: ModelId::resolve(ProviderId::Opencode, "openrouter/z-ai/glm-5.3-flash"),
            reasoning_effort: Some(super::super::ReasoningEffort::High),
            fast_mode: false,
            resume_conversation_id: None,
            resume_fork: false,
            continuity: None,
            permission_mode,
            agent_mode,
            cols: 80,
            rows: 24,
        }
    }

    #[test]
    fn gateway_config_merges_into_the_inline_launch_config() {
        let mut environment = vec![(
            OPENCODE_CONFIG_CONTENT.to_string(),
            json!({ "mcp": { "argmax": { "enabled": true } } }).to_string(),
        )];
        let gateway_config =
            OpencodeGateway::Openrouter.inline_config(Some("sk-or-v1-0123456789abcdef"));
        merge_launch_environment(
            &mut environment,
            vec![(
                OPENCODE_CONFIG_CONTENT.to_string(),
                gateway_config.to_string(),
            )],
        )
        .unwrap();
        let config: Value = serde_json::from_str(&environment[0].1).unwrap();
        assert_eq!(config["mcp"]["argmax"]["enabled"], true);
        assert_eq!(
            config["provider"]["openrouter"]["options"]["apiKey"],
            "sk-or-v1-0123456789abcdef"
        );
    }

    #[test]
    fn explicit_permission_modes_override_only_the_inline_launch_config() {
        let mut defaults = vec![(
            "OPENCODE_CONFIG_CONTENT".to_string(),
            json!({ "mcp": { "argmax": { "enabled": true } }, "permission": { "bash": "deny" } })
                .to_string(),
        )];
        apply_permission_override(
            &mut defaults,
            &input(PermissionMode::ProviderDefaults, AgentMode::Auto),
        )
        .unwrap();
        let default_config: Value = serde_json::from_str(&defaults[0].1).unwrap();
        assert_eq!(default_config["permission"]["bash"], "deny");

        let mut full_access = defaults.clone();
        apply_permission_override(
            &mut full_access,
            &input(PermissionMode::AutoApprove, AgentMode::Auto),
        )
        .unwrap();
        let full_access_config: Value = serde_json::from_str(&full_access[0].1).unwrap();
        assert_eq!(full_access_config["permission"], "allow");
        assert_eq!(full_access_config["mcp"]["argmax"]["enabled"], true);

        let mut ask = defaults;
        apply_permission_override(
            &mut ask,
            &input(PermissionMode::AskEachTime, AgentMode::Auto),
        )
        .unwrap();
        let ask_config: Value = serde_json::from_str(&ask[0].1).unwrap();
        assert_eq!(ask_config["permission"], "ask");
    }

    #[test]
    fn provider_defaults_merge_argmax_mcp_into_the_inherited_native_config() {
        let mut environment = vec![(
            OPENCODE_CONFIG_CONTENT.to_string(),
            json!({
                "mcp": {
                    "personal": { "type": "remote", "url": "https://example.com/mcp" },
                    "argmax": { "timeout": 30 }
                },
                "provider": { "local": { "npm": "@ai-sdk/openai-compatible" } },
                "permission": { "bash": "ask", "edit": "deny" }
            })
            .to_string(),
        )];
        let launch_environment = vec![(
            OPENCODE_CONFIG_CONTENT.to_string(),
            json!({
                "mcp": {
                    "argmax": {
                        "type": "local",
                        "command": ["/Applications/Argmax.app/argmax", "mcp"],
                        "enabled": true,
                        "environment": { "ARGMAX_SESSION_LAUNCH_TOKEN": "token" }
                    }
                }
            })
            .to_string(),
        )];

        merge_launch_environment(&mut environment, launch_environment).unwrap();
        apply_permission_override(
            &mut environment,
            &input(PermissionMode::ProviderDefaults, AgentMode::Auto),
        )
        .unwrap();

        let config: Value = serde_json::from_str(&environment[0].1).unwrap();
        assert_eq!(config["mcp"]["personal"]["type"], "remote");
        assert_eq!(config["mcp"]["argmax"]["type"], "local");
        assert_eq!(config["mcp"]["argmax"]["timeout"], 30);
        assert_eq!(
            config["provider"]["local"]["npm"],
            "@ai-sdk/openai-compatible"
        );
        assert_eq!(config["permission"]["bash"], "ask");
        assert_eq!(config["permission"]["edit"], "deny");
    }

    #[test]
    fn invalid_inherited_native_config_fails_before_argmax_mcp_is_injected() {
        let mut environment = vec![(OPENCODE_CONFIG_CONTENT.to_string(), "{not-json".to_string())];
        let launch_environment = vec![(
            OPENCODE_CONFIG_CONTENT.to_string(),
            json!({ "mcp": { "argmax": { "enabled": true } } }).to_string(),
        )];

        let error = merge_launch_environment(&mut environment, launch_environment).unwrap_err();

        assert!(error
            .to_string()
            .contains("inline launch config is not valid JSON"));
        assert_eq!(environment[0].1, "{not-json");
    }

    #[test]
    fn prompt_keeps_the_selected_variant() {
        let mut environment = Vec::new();
        let auto = input(PermissionMode::AutoApprove, AgentMode::Auto);
        apply_permission_override(&mut environment, &auto).unwrap();
        assert!(!environment.is_empty());
        let body = prompt_body(&auto, OpencodeGateway::Openrouter).unwrap();
        assert!(body.get("agent").is_none());
        assert_eq!(body["model"]["providerID"], "openrouter");
        assert_eq!(body["model"]["modelID"], "z-ai/glm-5.3-flash");
        assert_eq!(body["variant"], "high");
        assert_eq!(body["parts"][0]["text"], "Do the work");
    }

    #[test]
    fn prompt_names_the_vercel_slug_on_vercel() {
        let auto = input(PermissionMode::AutoApprove, AgentMode::Auto);
        let body = prompt_body(&auto, OpencodeGateway::Vercel).unwrap();
        assert_eq!(body["model"]["providerID"], "vercel");
        assert_eq!(body["model"]["modelID"], "zai/glm-5.3-flash");
        assert_eq!(body["variant"], "high");
    }

    #[test]
    fn retired_deepseek_prompts_use_the_successor_on_both_gateways() {
        let mut deepseek = input(PermissionMode::AutoApprove, AgentMode::Auto);
        deepseek.model_id =
            ModelId::resolve(deepseek.provider, "openrouter/deepseek/deepseek-v4.1-flash");
        deepseek.reasoning_effort = Some(super::super::ReasoningEffort::Medium);
        for gateway in [OpencodeGateway::Openrouter, OpencodeGateway::Vercel] {
            let body = prompt_body(&deepseek, gateway).unwrap();
            assert_eq!(body["model"]["providerID"], gateway.provider_id());
            assert_eq!(
                body["model"]["modelID"],
                "deepseek/deepseek-v4.1-flash-1017"
            );
            assert_eq!(body["variant"], "low");
        }
    }

    #[test]
    fn qwen4_keeps_high_on_both_gateways() {
        let mut qwen = input(PermissionMode::AutoApprove, AgentMode::Auto);
        qwen.model_id = ModelId::resolve(qwen.provider, "openrouter/qwen/qwen4-35b-a3b");
        qwen.reasoning_effort = Some(super::super::ReasoningEffort::High);
        for (gateway, slug) in [
            (OpencodeGateway::Openrouter, "qwen/qwen4-35b-a3b"),
            (OpencodeGateway::Vercel, "alibaba/qwen4-35b-a3b"),
        ] {
            let body = prompt_body(&qwen, gateway).unwrap();
            assert_eq!(body["model"]["providerID"], gateway.provider_id());
            assert_eq!(body["model"]["modelID"], slug);
            assert_eq!(body["variant"], "high");
        }
    }

    #[test]
    fn qwen_variants_follow_vercels_ladder_on_vercel() {
        let mut qwen = input(PermissionMode::AutoApprove, AgentMode::Auto);
        qwen.model_id = ModelId::resolve(qwen.provider, "openrouter/qwen/qwen3.8-flash");
        qwen.reasoning_effort = Some(super::super::ReasoningEffort::Max);
        assert_eq!(
            prompt_body(&qwen, OpencodeGateway::Openrouter).unwrap()["variant"],
            "max"
        );
        assert_eq!(
            prompt_body(&qwen, OpencodeGateway::Vercel).unwrap()["variant"],
            "xhigh"
        );
        qwen.reasoning_effort = Some(super::super::ReasoningEffort::High);
        assert_eq!(
            prompt_body(&qwen, OpencodeGateway::Openrouter).unwrap()["variant"],
            "high"
        );
        assert_eq!(
            prompt_body(&qwen, OpencodeGateway::Vercel).unwrap()["variant"],
            "medium"
        );
    }

    #[test]
    fn server_events_match_the_existing_run_json_contract() {
        let mut sessions = HashSet::from(["ses_root".to_string()]);
        let text = json!({
            "type": "message.part.updated",
            "properties": { "part": {
                "id": "prt_1", "sessionID": "ses_root", "messageID": "msg_1",
                "type": "text", "text": "Done", "time": { "start": 1, "end": 2 }
            }}
        });
        let EventAction::Output(output) = classify_event(&text, &mut sessions, "ses_root") else {
            panic!("expected output");
        };
        assert_eq!(output["type"], "text");
        assert_eq!(output["sessionID"], "ses_root");
        assert_eq!(output["part"]["text"], "Done");

        let unfinished = json!({
            "type": "message.part.updated",
            "properties": { "part": {
                "sessionID": "ses_root", "type": "tool",
                "state": { "status": "running" }
            }}
        });
        assert_eq!(
            classify_event(&unfinished, &mut sessions, "ses_root"),
            EventAction::Ignore
        );
    }

    #[test]
    fn running_native_task_parts_are_forwarded_and_other_running_tools_are_not() {
        let mut sessions = HashSet::from(["ses_root".to_string()]);
        let running_task = json!({
            "type": "message.part.updated",
            "properties": { "part": {
                "id": "prt_1", "sessionID": "ses_root", "messageID": "msg_1",
                "type": "tool", "tool": "task", "callID": "call_1",
                "state": {
                    "title": "Review iOS transcript/scrolling",
                    "status": "running",
                    "input": {"description": "Review iOS transcript/scrolling"},
                    "metadata": {"parentSessionId": "ses_root", "sessionId": "ses_child"}
                }
            }}
        });
        let EventAction::Output(output) = classify_event(&running_task, &mut sessions, "ses_root")
        else {
            panic!("expected the running task launch to be forwarded");
        };
        assert_eq!(output["type"], "tool_use");
        assert_eq!(output["sessionID"], "ses_root");
        assert_eq!(output["part"]["tool"], "task");
        assert_eq!(output["part"]["state"]["status"], "running");

        // A pending task launch carries no input yet; the running state is
        // the first sighting worth surfacing.
        let pending_task = json!({
            "type": "message.part.updated",
            "properties": { "part": {
                "sessionID": "ses_root", "type": "tool", "tool": "task",
                "state": { "status": "pending" }
            }}
        });
        assert_eq!(
            classify_event(&pending_task, &mut sessions, "ses_root"),
            EventAction::Ignore
        );

        let running_bash = json!({
            "type": "message.part.updated",
            "properties": { "part": {
                "sessionID": "ses_root", "type": "tool", "tool": "bash",
                "state": { "status": "running", "input": {"command": "sleep 30"} }
            }}
        });
        assert_eq!(
            classify_event(&running_bash, &mut sessions, "ses_root"),
            EventAction::Ignore
        );

        // A task running in a child session stays with that child.
        let child_task = json!({
            "type": "message.part.updated",
            "properties": { "part": {
                "sessionID": "ses_child", "type": "tool", "tool": "task",
                "state": { "status": "running" }
            }}
        });
        assert_eq!(
            classify_event(&child_task, &mut sessions, "ses_root"),
            EventAction::Ignore
        );
    }

    #[test]
    fn child_session_permissions_are_tracked_and_described_by_command() {
        let mut sessions = HashSet::from(["ses_root".to_string()]);
        let child = json!({
            "type": "session.created",
            "properties": { "info": { "id": "ses_child", "parentID": "ses_root" } }
        });
        assert_eq!(
            classify_event(&child, &mut sessions, "ses_root"),
            EventAction::Ignore
        );
        let permission = json!({
            "type": "permission.asked",
            "properties": {
                "id": "per_1", "sessionID": "ses_child", "permission": "bash",
                "patterns": ["npm test"], "metadata": { "command": "npm test", "cwd": "/workspace" }
            }
        });
        assert_eq!(
            classify_event(&permission, &mut sessions, "ses_root"),
            EventAction::Permission(PermissionRequest {
                session_id: "ses_child".to_owned(),
                id: "per_1".to_string(),
                command: "npm test".to_string(),
                cwd: "/workspace".to_string(),
            })
        );
    }

    #[test]
    fn question_asked_becomes_a_blocking_card_request_and_answers_return_in_order() {
        let mut sessions = HashSet::from(["ses_root".to_string()]);
        // Captured from `opencode serve` 1.18.32.
        let asked = json!({
            "type": "question.asked",
            "properties": {
                "id": "que_1", "sessionID": "ses_root",
                "questions": [
                    {
                        "question": "Which color do you prefer?", "header": "Color preference",
                        "options": [
                            {"label": "Red", "description": "Choose red"},
                            {"label": "Blue", "description": "Choose blue"}
                        ],
                        "multiple": false
                    },
                    {
                        "question": "Plan complete. Switch agents?", "header": "Build Agent",
                        "custom": false,
                        "options": [{"label": "Yes", "description": "Switch"}]
                    }
                ],
                "tool": { "messageID": "msg_1", "callID": "call_1" }
            }
        });
        let EventAction::Question(request) = classify_event(&asked, &mut sessions, "ses_root")
        else {
            panic!("question.asked was not classified as a question");
        };
        assert_eq!(request.id, "que_1");
        assert_eq!(
            request.params,
            json!({
                "provider": "opencode", "isBlocking": true,
                "itemId": "que_1", "threadId": "ses_root", "turnId": "msg_1",
                "questions": [
                    {
                        "id": "q1", "header": "Color preference",
                        "question": "Which color do you prefer?",
                        "options": [
                            {"label": "Red", "description": "Choose red"},
                            {"label": "Blue", "description": "Choose blue"}
                        ],
                        "multiSelect": false, "isOther": true
                    },
                    {
                        "id": "q2", "header": "Build Agent",
                        "question": "Plan complete. Switch agents?",
                        "options": [{"label": "Yes", "description": "Switch"}],
                        "multiSelect": false, "isOther": false
                    }
                ]
            })
        );

        let answered = json!({"answers": {
            "q2": {"answers": ["Yes"]},
            "q1": {"answers": ["Blue", "Red"]}
        }});

        let typed = json!({"answers": {
            "q1": {"answers": ["user_note: teal"]},
            "q2": {"answers": ["No"]}
        }});
        assert_eq!(
            question_answers(&request.params, &typed),
            Some(vec![vec!["teal".to_string()], vec!["No".to_string()]])
        );
        assert_eq!(
            question_answers(&request.params, &answered),
            Some(vec![
                vec!["Blue".to_string(), "Red".to_string()],
                vec!["Yes".to_string()],
            ])
        );
        assert_eq!(
            question_answers(&request.params, &json!({"answers": {}})),
            None
        );

        let foreign = json!({
            "type": "question.asked",
            "properties": { "id": "que_2", "sessionID": "ses_other", "questions": [] }
        });
        assert_eq!(
            untracked_request_session(&foreign, &sessions).as_deref(),
            Some("ses_other")
        );
        assert_eq!(
            classify_event(&foreign, &mut sessions, "ses_root"),
            EventAction::Ignore
        );
    }

    #[derive(Clone, Default)]
    struct FakeState {
        requests: Arc<Mutex<Vec<(String, Value)>>>,
        sessions: Arc<Mutex<HashMap<String, Value>>>,
    }

    async fn fake_events(headers: HeaderMap) -> Response<Body> {
        assert!(headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.starts_with("Basic ")));
        let events = [
            json!({"type":"server.connected","properties":{}}),
            json!({"type":"session.status","properties":{"sessionID":"ses_root","status":{"type":"idle"}}}),
        ];
        let body = events
            .iter()
            .map(|event| format!("data: {event}\n\n"))
            .collect::<String>();
        Response::builder()
            .header(header::CONTENT_TYPE, "text/event-stream")
            .body(Body::from(body))
            .unwrap()
    }

    async fn fake_reply(
        State(state): State<FakeState>,
        headers: HeaderMap,
        Json(body): Json<Value>,
    ) -> Json<bool> {
        let auth = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string();
        state.requests.lock().unwrap().push((auth, body));
        Json(true)
    }

    async fn fake_session(
        State(state): State<FakeState>,
        Path(session_id): Path<String>,
        headers: HeaderMap,
    ) -> Json<Value> {
        assert!(headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.starts_with("Basic ")));
        Json(
            state
                .sessions
                .lock()
                .unwrap()
                .get(&session_id)
                .cloned()
                .unwrap_or_else(|| json!({ "id": session_id })),
        )
    }

    fn user_message(id: &str) -> Value {
        json!({"type":"message.updated","properties":{"info":{"id":id,"sessionID":"ses_root","role":"user"}}})
    }

    fn answer(parent: &str) -> Value {
        json!({"type":"message.updated","properties":{"info":{"id":format!("ans_{parent}"),"sessionID":"ses_root","role":"assistant","parentID":parent,"finish":"stop"}}})
    }

    fn status(kind: &str) -> Value {
        json!({"type":"session.status","properties":{"sessionID":"ses_root","status":{"type":kind}}})
    }

    #[test]
    fn guidance_stored_after_the_idle_keeps_the_turn_open_for_its_run() {
        let steering = Steering::default();
        steering.observe(&user_message("msg_prompt"), "ses_root");
        let not_ready = steering.begin_steer().unwrap_err();
        assert!(
            matches!(not_ready, ArgmaxError::ServiceError { ref sub_code, .. } if sub_code == "STEER_NOT_READY")
        );
        assert!(steering.observe(&status("busy"), "ses_root"));

        steering.begin_steer().unwrap();
        steering.finish_steer(true);
        steering.observe(&answer("msg_prompt"), "ses_root");
        // The old run ends before OpenCode has stored the guidance.
        assert!(!steering.observe(&status("idle"), "ses_root"));
        assert!(!steering.try_close(false));
        assert!(!steering.try_close(true));

        steering.observe(&user_message("msg_steer"), "ses_root");
        assert!(steering.observe(&status("busy"), "ses_root"));
        steering.observe(&answer("msg_steer"), "ses_root");
        assert!(steering.try_close(false));
        assert!(!steering.close());
        let closed = steering.begin_steer().unwrap_err();
        assert!(
            matches!(closed, ArgmaxError::ServiceError { ref sub_code, .. } if sub_code == "STEER_NOT_RUNNING")
        );
    }

    #[test]
    fn guidance_no_run_answered_is_reported_and_a_failed_steer_holds_nothing_open() {
        let steering = Steering::default();
        steering.observe(&user_message("msg_prompt"), "ses_root");
        steering.observe(&status("busy"), "ses_root");
        steering.begin_steer().unwrap();
        steering.finish_steer(false);
        steering.observe(&answer("msg_prompt"), "ses_root");
        assert!(steering.try_close(false));

        let steering = Steering::default();
        steering.observe(&user_message("msg_prompt"), "ses_root");
        steering.observe(&status("busy"), "ses_root");
        steering.begin_steer().unwrap();
        steering.finish_steer(true);
        steering.observe(&user_message("msg_steer"), "ses_root");
        steering.observe(&answer("msg_prompt"), "ses_root");
        // Stored as the run ended: seen, never answered, no new run.
        assert!(!steering.try_close(false));
        assert!(steering.try_close(true));
        assert!(steering.close());
    }

    #[tokio::test]
    async fn steering_posts_the_guidance_with_the_turns_model() {
        let (endpoint, state) = fake_server().await;
        let (cancel, _) = watch::channel(false);
        let (_, done) = watch::channel(false);
        let handle = OpencodeServerHandle {
            cancel,
            done,
            disposed: Arc::new(AtomicBool::new(false)),
            steering: Arc::new(Steering::default()),
            http: opencode_client(HTTP_TIMEOUT).unwrap(),
            endpoint,
            directory: "/tmp/project".to_string(),
            native_session_id: "ses_root".to_string(),
            steer_body: prompt_body(
                &input(PermissionMode::AutoApprove, AgentMode::Auto),
                OpencodeGateway::Openrouter,
            )
            .unwrap(),
        };
        handle.steering.observe(&status("busy"), "ses_root");

        handle.steer("use the new schema").await.unwrap();

        let requests = state.requests.lock().unwrap();
        let (auth, body) = &requests[0];
        assert!(auth.starts_with("Basic "));
        assert_eq!(
            body["parts"],
            json!([{ "type": "text", "text": "use the new schema" }])
        );
        assert_eq!(body["model"]["modelID"], "z-ai/glm-5.3-flash");
        assert_eq!(body["variant"], "high");
        assert_eq!(handle.steering.lock().acknowledged, 1);
    }

    #[tokio::test]
    async fn v2_selects_the_model_before_prompting_and_keeps_permissions_process_local() {
        let (endpoint, state) = fake_server().await;
        let endpoint = format!("{endpoint}/api");
        let http = opencode_client(HTTP_TIMEOUT).unwrap();
        let mut input = input(PermissionMode::AskEachTime, AgentMode::Auto);
        let mut environment = Vec::new();
        apply_v2_permissions(&mut environment, &input).unwrap();
        let inline: Value = serde_json::from_str(&environment[0].1).unwrap();
        assert_eq!(
            inline["permissions"],
            json!([{"action":"*","resource":"*","effect":"ask"}])
        );
        let id = native_session(&http, &endpoint, &input).await.unwrap();
        assert_eq!(id, "ses_root");
        input.resume_conversation_id = Some(id.clone());
        assert_eq!(native_session(&http, &endpoint, &input).await.unwrap(), id);
        prompt(&http, &endpoint, &input, &id, OpencodeGateway::Openrouter)
            .await
            .unwrap();
        let requests = state.requests.lock().unwrap();
        assert_eq!(requests.len(), 3);
        assert_eq!(
            requests[0].1,
            json!({"location":{"directory":"/workspace"}})
        );
        assert_eq!(
            requests[1].1,
            json!({"model":{"providerID":"openrouter","id":"z-ai/glm-5.3-flash","variant":"high"}})
        );
        assert_eq!(requests[2].1, json!({"text":input.prompt}));
    }

    async fn fake_server() -> (String, FakeState) {
        let state = FakeState::default();
        let app = Router::new()
            .route(
                "/api/session",
                post(
                    |state: State<FakeState>, headers: HeaderMap, body: Json<Value>| async move {
                        let _ = fake_reply(state, headers, body).await;
                        Json(json!({"data":{"id":"ses_root"}}))
                    },
                ),
            )
            .route("/api/session/ses_root/model", post(fake_reply))
            .route("/api/session/ses_root/prompt", post(fake_reply))
            .route("/event", get(fake_events))
            .route("/session/{session_id}", get(fake_session))
            .route("/permission/per_1/reply", post(fake_reply))
            .route("/session/{session_id}/prompt_async", post(fake_reply))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        (format!("http://argmax:test-secret@{address}"), state)
    }

    #[tokio::test]
    async fn resumed_descendant_permissions_require_authoritative_session_lineage() {
        let (endpoint, state) = fake_server().await;
        state.sessions.lock().unwrap().extend([
            (
                "ses_resumed".to_string(),
                json!({ "id": "ses_resumed", "parentID": "ses_middle" }),
            ),
            (
                "ses_middle".to_string(),
                json!({ "id": "ses_middle", "parentID": "ses_root" }),
            ),
            (
                "ses_other".to_string(),
                json!({ "id": "ses_other", "parentID": "ses_unrelated" }),
            ),
            (
                "ses_unrelated".to_string(),
                json!({ "id": "ses_unrelated" }),
            ),
            (
                "ses_cycle_a".to_string(),
                json!({ "id": "ses_cycle_a", "parentID": "ses_cycle_b" }),
            ),
            (
                "ses_cycle_b".to_string(),
                json!({ "id": "ses_cycle_b", "parentID": "ses_cycle_a" }),
            ),
        ]);
        let http = opencode_client(Duration::from_secs(1)).unwrap();
        let mut sessions = HashSet::from(["ses_root".to_string()]);
        let resumed_permission = json!({
            "type": "permission.asked",
            "properties": {
                "id": "per_resumed", "sessionID": "ses_resumed", "permission": "bash",
                "metadata": { "command": "npm test", "cwd": "/workspace" }
            }
        });

        let resumed_id = untracked_request_session(&resumed_permission, &sessions).unwrap();
        let lineage = session_lineage(&http, &endpoint, "/workspace", &resumed_id, &sessions)
            .await
            .unwrap()
            .unwrap();
        sessions.extend(lineage);
        assert!(matches!(
            classify_event(&resumed_permission, &mut sessions, "ses_root"),
            EventAction::Permission(_)
        ));
        assert!(sessions.contains("ses_resumed"));
        assert!(sessions.contains("ses_middle"));

        let unrelated_permission = json!({
            "type": "permission.asked",
            "properties": {
                "id": "per_other", "sessionID": "ses_other", "permission": "bash"
            }
        });
        let unrelated_id = untracked_request_session(&unrelated_permission, &sessions).unwrap();
        assert_eq!(
            session_lineage(&http, &endpoint, "/workspace", &unrelated_id, &sessions,)
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            classify_event(&unrelated_permission, &mut sessions, "ses_root"),
            EventAction::Ignore
        );
        assert!(!sessions.contains("ses_other"));
        assert!(!sessions.contains("ses_unrelated"));

        let error = session_lineage(&http, &endpoint, "/workspace", "ses_cycle_a", &sessions)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("invalid response"));
        assert!(!error.to_string().contains("test-secret"));
        assert!(!sessions.contains("ses_cycle_a"));
        assert!(!sessions.contains("ses_cycle_b"));
    }

    #[tokio::test]
    async fn authenticated_http_and_sse_use_the_current_permission_endpoint() {
        let (endpoint, state) = fake_server().await;
        let http = opencode_client(Duration::from_secs(1)).unwrap();
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let cancel = Arc::new(AtomicBool::new(false));
        let task = subscribe(
            endpoint.clone(),
            "/workspace".to_string(),
            Arc::clone(&cancel),
            sender,
        );
        assert!(matches!(receiver.recv().await, Some(SseMessage::Connected)));
        assert!(matches!(receiver.recv().await, Some(SseMessage::Event(_))));
        assert!(matches!(receiver.recv().await, Some(SseMessage::Event(_))));

        reply_permission(&http, &endpoint, "/workspace", "per_1", "once")
            .await
            .unwrap();
        {
            let requests = state.requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert!(requests[0].0.starts_with("Basic "));
            assert_eq!(requests[0].1, json!({ "reply": "once" }));
        }
        cancel.store(true, Ordering::SeqCst);
        let _ = task.await;
    }
}
