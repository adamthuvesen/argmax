use super::approvals::{
    find_pending_approval, persist_approval, resolve_approval, FindPendingApprovalInput,
    PersistApprovalInput,
};
use super::checks::{persist_check, update_check, PersistCheckInput, UpdateCheckInput};
use super::database::Database;
use super::events::{
    has_current_native_agent_identity, latest_agent_message, list_session_agent_events,
    list_session_agent_events_for_identity, list_session_events_since, persist_raw_output,
    persist_timeline_event, PersistRawOutputInput, PersistTimelineEventInput,
    SESSION_AGENT_EVENT_SCAN_LIMIT,
};
use super::gh::{
    list_gh_pr_for_session, list_open_gh_pr_session_ids, mark_gh_pr_notified, upsert_gh_pr,
    GhPrRecord,
};
use super::learnings::{
    delete_learning, insert_learning, list_learnings, search_events, update_learning,
    InsertLearningInput, UpdateLearningInput,
};
use super::projects::{
    delete_project, get_project_remote, persist_project, require_project, update_project_branch,
    update_project_remote, update_project_settings, PersistProjectInput, ProjectRemote,
    ProjectSettings,
};
use super::sessions::{
    list_session_ids_for_workspace, persist_session, session_resume_fork, set_session_resume_fork,
    update_session_agent_mode, update_session_last_activity, update_session_model,
    update_session_provider, update_session_provider_conversation_id, update_session_state,
    PersistSessionInput, SessionAgentModeInput, SessionModelInput, SessionProviderInput,
    SessionStateInput, UsageCounts,
};
use super::usage::{get_session_cost_summary, insert_usage_event, InsertUsageEventInput};
use super::workspaces::{
    find_workspace_by_id, mark_workspaces_viewed, persist_workspace, set_workspace_icon,
    set_workspace_label, set_workspace_label_auto, set_workspace_pinned,
    set_workspace_priority_added, set_workspace_priority_dismissed, update_workspace_state,
    update_workspace_status, PersistWorkspaceInput, WorkspaceStatusInput,
    WorkspaceViewedObservation,
};
use argmax_contracts::error::ArgmaxError;
use argmax_contracts::routing::{AutoTier, RouteDecision, RouteDecisionKind};
use argmax_contracts::sessions::state::SessionState;
use argmax_contracts::validation::ProviderId;

#[test]
fn project_workspace_and_session_repositories_round_trip() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();

    let project = persist_project(&connection, &project_input()).expect("persist project");
    assert_eq!(project.repo_path, "/tmp/repo");
    assert_eq!(project.settings.check_commands, vec!["npm test"]);

    let updated_settings = ProjectSettings {
        merge_cleanup: Default::default(),
        worktree_location: "~/.argmax/worktrees".to_owned(),
        setup_command: "npm install".to_owned(),
        check_commands: vec!["npm test".to_owned(), "npm run lint".to_owned()],
    };
    let updated = update_project_settings(&connection, "p1", &updated_settings)
        .expect("update project settings");
    assert_eq!(updated.settings.setup_command, "npm install");
    assert_eq!(updated.settings.check_commands.len(), 2);

    let branched =
        update_project_branch(&connection, "p1", "feature/rust").expect("update project branch");
    assert_eq!(branched.current_branch, "feature/rust");

    update_project_remote(
        &connection,
        "p1",
        Some(&ProjectRemote {
            owner: "acme".to_owned(),
            name: "argmax".to_owned(),
        }),
    )
    .expect("update remote");
    assert_eq!(
        get_project_remote(&connection, "p1").expect("get remote"),
        Some(ProjectRemote {
            owner: "acme".to_owned(),
            name: "argmax".to_owned(),
        })
    );

    let workspace = persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    assert_eq!(workspace.project_id, "p1");
    assert!(!workspace.pinned);
    assert_eq!(
        workspace.last_viewed_at.as_deref(),
        Some(workspace.last_activity_at.as_str())
    );

    let status = update_workspace_status(
        &connection,
        "w1",
        &WorkspaceStatusInput {
            branch: "feature/rust".to_owned(),
            dirty: true,
            changed_files: 3,
            last_activity_at: Some("2026-05-24T10:00:00.000Z".to_owned()),
        },
    )
    .expect("update workspace status");
    assert!(status.dirty);
    assert_eq!(status.changed_files, 3);

    let activity_before_observation = status.last_activity_at.clone();
    let observed = update_workspace_status(
        &connection,
        "w1",
        &WorkspaceStatusInput {
            branch: "feature/rust".to_owned(),
            dirty: true,
            changed_files: 3,
            last_activity_at: None,
        },
    )
    .expect("observe workspace status");
    assert_eq!(
        observed.last_activity_at, activity_before_observation,
        "status observations must not manufacture recency"
    );

    assert!(
        set_workspace_pinned(&connection, "w1", true)
            .expect("pin workspace")
            .pinned
    );
    assert_eq!(
        update_workspace_state(&connection, "w1", "kept")
            .expect("keep workspace")
            .state,
        "kept"
    );

    let session = persist_session(&connection, &session_input()).expect("persist session");
    assert_eq!(session.permission_mode, "provider-defaults");
    assert_eq!(session.agent_mode.as_deref(), Some("auto"));

    let modeled = update_session_model(
        &connection,
        "s1",
        &SessionModelInput {
            model_label: "GPT-5.5".to_owned(),
            model_id: "gpt-5.5".to_owned(),
            reasoning_effort: Some("medium".to_owned()),
        },
    )
    .expect("update model");
    assert_eq!(modeled.model_id, "gpt-5.5");
    assert_eq!(modeled.reasoning_effort.as_deref(), Some("medium"));

    let agent_mode = update_session_agent_mode(
        &connection,
        "s1",
        &SessionAgentModeInput {
            agent_mode: "plan".to_owned(),
        },
    )
    .expect("update agent mode");
    // Legacy persisted Plan mode is normalized at the repository boundary.
    assert_eq!(agent_mode.agent_mode.as_deref(), Some("auto"));

    let resumed = update_session_provider_conversation_id(&connection, "s1", "provider-thread-1")
        .expect("update provider conversation");
    assert_eq!(
        resumed.provider_conversation_id.as_deref(),
        Some("provider-thread-1")
    );

    connection
        .execute(
            "UPDATE sessions SET context_tokens = 42 WHERE id = 's1'",
            [],
        )
        .expect("seed occupancy");
    let cleared =
        crate::sessions::clear_session_conversation(&connection, "s1").expect("clear conversation");
    assert_eq!(cleared.provider_conversation_id, None);
    assert_eq!(cleared.context_tokens, 0);

    let waiting = update_session_state(
        &connection,
        "s1",
        &SessionStateInput::transition(SessionState::Waiting)
            .active_at("2026-05-24T10:02:00.000Z".to_owned()),
    )
    .expect("update session state");
    assert_eq!(waiting.state, SessionState::Waiting);

    let ticked = update_session_last_activity(&connection, "s1", "2026-05-24T10:03:00.000Z")
        .expect("update last activity");
    assert_eq!(ticked.last_activity_at, "2026-05-24T10:03:00.000Z");

    assert_eq!(
        list_session_ids_for_workspace(&connection, "w1").expect("list sessions"),
        vec!["s1"]
    );

    let missing = find_workspace_by_id(&connection, "missing").expect_err("missing workspace");
    assert!(matches!(missing, ArgmaxError::RecordNotFound { .. }));

    delete_project(&connection, "p1").expect("delete project");
    let deleted = require_project(&connection, "p1").expect_err("project deleted");
    assert!(matches!(deleted, ArgmaxError::RecordNotFound { .. }));
}

#[test]
fn workspace_read_state_is_observation_bound_and_monotonic() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");

    connection
        .execute(
            "UPDATE workspaces SET last_activity_at = '2026-09-12T10:02:00.000Z', last_viewed_at = '2026-09-12T10:00:00.000Z' WHERE id = 'w1'",
            [],
        )
        .expect("seed unread activity");

    // The client saw 10:01, then another response landed before its
    // acknowledgement. Only the observed activity becomes read.
    let changed = mark_workspaces_viewed(
        &connection,
        &[WorkspaceViewedObservation {
            workspace_id: "w1".to_owned(),
            observed_activity_at: "2026-09-12T10:01:00.000Z".to_owned(),
        }],
    )
    .expect("mark observed activity");
    assert_eq!(changed.len(), 1);
    assert_eq!(
        changed[0].last_viewed_at.as_deref(),
        Some("2026-09-12T10:01:00.000Z")
    );
    assert_eq!(changed[0].last_activity_at, "2026-09-12T10:02:00.000Z");

    // A delayed client cannot move the watermark backward.
    let unchanged = mark_workspaces_viewed(
        &connection,
        &[WorkspaceViewedObservation {
            workspace_id: "w1".to_owned(),
            observed_activity_at: "2026-09-12T10:00:30.000Z".to_owned(),
        }],
    )
    .expect("ignore stale observation");
    assert!(unchanged.is_empty());
    assert_eq!(
        find_workspace_by_id(&connection, "w1")
            .expect("workspace")
            .last_viewed_at
            .as_deref(),
        Some("2026-09-12T10:01:00.000Z")
    );

    let ahead = mark_workspaces_viewed(
        &connection,
        &[WorkspaceViewedObservation {
            workspace_id: "w1".to_owned(),
            observed_activity_at: "2026-09-12T10:03:00.000Z".to_owned(),
        }],
    );
    assert!(matches!(ahead, Err(ArgmaxError::InvalidInput { .. })));
}

#[test]
fn switching_provider_or_model_clears_the_reported_context_window() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");
    connection
        .execute(
            "UPDATE sessions SET context_tokens = 320000, context_window = 258400 WHERE id = 's1'",
            [],
        )
        .expect("seed codex window");

    let same_model = update_session_model(
        &connection,
        "s1",
        &SessionModelInput {
            model_label: "GPT-5.5".to_owned(),
            model_id: "gpt-5.5".to_owned(),
            reasoning_effort: Some("medium".to_owned()),
        },
    )
    .expect("same-model write");
    assert_eq!(same_model.context_window, Some(258_400));
    assert_eq!(same_model.context_tokens, 320_000);

    let switched = update_session_provider(
        &connection,
        "s1",
        &SessionProviderInput {
            provider: "claude".to_owned(),
            model_label: "Fable 5.1".to_owned(),
            model_id: "claude-fable-5-1".to_owned(),
            reasoning_effort: Some("medium".to_owned()),
        },
    )
    .expect("switch provider");
    assert_eq!(switched.provider, "claude");
    assert_eq!(switched.model_id, "claude-fable-5-1");
    assert_eq!(switched.context_window, None);
    assert_eq!(
        switched.context_tokens, 320_000,
        "occupancy stays until the new provider reports"
    );

    connection
        .execute(
            "UPDATE sessions SET context_window = 200000 WHERE id = 's1'",
            [],
        )
        .expect("seed leftover window");
    let remodeled = update_session_model(
        &connection,
        "s1",
        &SessionModelInput {
            model_label: "Opus 5".to_owned(),
            model_id: "claude-opus-5".to_owned(),
            reasoning_effort: Some("medium".to_owned()),
        },
    )
    .expect("switch model");
    assert_eq!(remodeled.model_id, "claude-opus-5");
    assert_eq!(remodeled.context_window, None);
}

#[test]
fn workspace_auto_label_updates_until_manual_rename() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");

    let generated = set_workspace_label_auto(&connection, "w1", "Generated Session Title")
        .expect("auto label")
        .expect("workspace updated");
    assert_eq!(generated.task_label, "Generated Session Title");

    let manual = set_workspace_label(&connection, "w1", "My Manual Title").expect("manual label");
    assert_eq!(manual.task_label, "My Manual Title");

    let skipped = set_workspace_label_auto(&connection, "w1", "Late Generated Title")
        .expect("late auto label");
    assert!(skipped.is_none());
    assert_eq!(
        find_workspace_by_id(&connection, "w1")
            .expect("workspace")
            .task_label,
        "My Manual Title"
    );
}

#[test]
fn workspace_custom_icon_persists_and_clears() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    let fresh = persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    assert_eq!(fresh.icon, None);
    assert_eq!(fresh.icon_color, None);

    let decorated = set_workspace_icon(&connection, "w1", Some("brain"), Some("violet"))
        .expect("set workspace icon");
    assert_eq!(decorated.icon.as_deref(), Some("brain"));
    assert_eq!(decorated.icon_color.as_deref(), Some("violet"));

    let reread = find_workspace_by_id(&connection, "w1").expect("reread workspace");
    assert_eq!(reread.icon.as_deref(), Some("brain"));
    assert_eq!(reread.icon_color.as_deref(), Some("violet"));

    let cleared = set_workspace_icon(&connection, "w1", None, None).expect("clear workspace icon");
    assert_eq!(cleared.icon, None);
    assert_eq!(cleared.icon_color, None);

    let missing = set_workspace_icon(&connection, "missing", Some("flag"), Some("blue"))
        .expect_err("missing workspace");
    assert!(matches!(missing, ArgmaxError::RecordNotFound { .. }));
}

#[test]
fn latest_agent_message_skips_subagent_prose() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    assert_eq!(latest_agent_message(&connection, "s1").expect("read"), None);

    let persist = |id: &str, message: &str, payload: serde_json::Value| {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: "message.completed".to_owned(),
                message: message.to_owned(),
                payload,
                created_at: None,
            },
        )
        .expect("persist event");
    };
    persist("e1", "Done, tests pass.", serde_json::json!({}));
    // A child agent's own answer never reaches the visible transcript, so it is
    // not what the user is replying to either.
    persist(
        "e2",
        "child agent summary",
        serde_json::json!({ "parent_tool_use_id": "toolu_1" }),
    );

    assert_eq!(
        latest_agent_message(&connection, "s1").expect("read"),
        Some("Done, tests pass.".to_owned())
    );
}

#[test]
fn event_approval_check_and_usage_repositories_round_trip() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    let event = persist_timeline_event(
        &connection,
        &PersistTimelineEventInput {
            id: "e1".to_owned(),
            session_id: "s1".to_owned(),
            r#type: "message.delta".to_owned(),
            message: "hello".to_owned(),
            payload: serde_json::json!({ "role": "assistant" }),
            created_at: Some("2026-05-24T10:00:00.000Z".to_owned()),
        },
    )
    .expect("persist event");
    let raw = persist_raw_output(
        &connection,
        &PersistRawOutputInput {
            id: "r1".to_owned(),
            session_id: "s1".to_owned(),
            stream: "stdout".to_owned(),
            content: "{\"type\":\"assistant\"}".to_owned(),
            created_at: Some("2026-05-24T10:00:00.000Z".to_owned()),
        },
    )
    .expect("persist raw");
    assert!(event.row_cursor.unwrap() > 0);
    assert!(raw.row_cursor.unwrap() > 0);

    let tail = list_session_events_since(&connection, "s1", None, None).expect("read tail");
    assert_eq!(tail.events[0].payload["role"], "assistant");
    assert_eq!(tail.raw_outputs[0].content, "{\"type\":\"assistant\"}");

    connection
        .execute(
            "INSERT INTO events (id, session_id, type, message, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (
                "e-bad",
                "s1",
                "message.delta",
                "corrupt payload",
                "{not valid json",
                "2026-05-24T10:00:01.000Z",
            ),
        )
        .expect("insert corrupt payload");
    let tail = list_session_events_since(&connection, "s1", None, None).expect("read corrupt tail");
    let corrupt = tail
        .events
        .iter()
        .find(|event| event.id == "e-bad")
        .expect("corrupt event returned");
    assert_eq!(corrupt.payload["parseError"], true);
    assert_eq!(corrupt.payload["rawPayload"], "{not valid json");

    let approval = persist_approval(
        &connection,
        &PersistApprovalInput {
            id: "a1".to_owned(),
            session_id: "s1".to_owned(),
            command: "git push".to_owned(),
            cwd: "/tmp/repo".to_owned(),
            provider: "codex".to_owned(),
            provider_invocation_id: None,
            provider_request_id: None,
            risk_level: "medium".to_owned(),
            status: "pending".to_owned(),
            created_at: Some("2026-05-24T10:01:00.000Z".to_owned()),
        },
    )
    .expect("persist approval");
    assert_eq!(approval.status, "pending");
    assert!(find_pending_approval(
        &connection,
        &FindPendingApprovalInput {
            session_id: "s1".to_owned(),
            command: "git push".to_owned(),
            cwd: "/tmp/repo".to_owned(),
            provider: "codex".to_owned(),
        },
    )
    .expect("find pending")
    .is_some());
    assert_eq!(
        resolve_approval(&connection, "a1", "approved")
            .expect("resolve approval")
            .status,
        "approved"
    );

    let check = persist_check(
        &connection,
        &PersistCheckInput {
            id: "c1".to_owned(),
            workspace_id: "w1".to_owned(),
            command: "npm test".to_owned(),
            status: "running".to_owned(),
            started_at: Some("2026-05-24T10:02:00.000Z".to_owned()),
        },
    )
    .expect("persist check");
    assert_eq!(check.status, "running");
    let completed = update_check(
        &connection,
        "c1",
        &UpdateCheckInput {
            status: "passed".to_owned(),
            exit_code: Some(0),
            summary: Some("green".to_owned()),
            completed_at: Some("2026-05-24T10:03:00.000Z".to_owned()),
        },
    )
    .expect("update check");
    assert_eq!(completed.exit_code, Some(0));

    insert_usage_event(
        &connection,
        &InsertUsageEventInput {
            session_id: "s1".to_owned(),
            event_id: Some("e1".to_owned()),
            model_id: "gpt-5.5".to_owned(),
            tokens: UsageCounts {
                input: 10,
                output: 20,
                cache_read: 3,
                cache_write: 4,
            },
            cost_usd: 0.42,
            context_tokens: Some(17),
            context_window: Some(272_000),
            created_at: Some("2026-05-24T10:05:00.000Z".to_owned()),
        },
    )
    .expect("insert usage");
    let summary = get_session_cost_summary(&connection, "s1").expect("cost summary");
    assert_eq!(summary.model_id.as_deref(), Some("gpt-5.5"));
    assert_eq!(summary.tokens.output, 20);
    assert_eq!(summary.cost_usd, 0.42);

    // Context occupancy and window size are stored from reported values.
    let (context_tokens, context_window): (i64, Option<i64>) = connection
        .query_row(
            "SELECT context_tokens, context_window FROM sessions WHERE id = 's1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("session context");
    assert_eq!(context_tokens, 17);
    assert_eq!(context_window, Some(272_000));

    // Cumulative billing totals still advance when an event does not report
    // current context occupancy or window size.
    insert_usage_event(
        &connection,
        &InsertUsageEventInput {
            session_id: "s1".to_owned(),
            event_id: Some("e2".to_owned()),
            model_id: "gpt-5.5".to_owned(),
            tokens: UsageCounts {
                input: 5,
                output: 6,
                cache_read: 1,
                cache_write: 0,
            },
            cost_usd: 0.10,
            context_tokens: None,
            context_window: None,
            created_at: Some("2026-05-24T10:06:00.000Z".to_owned()),
        },
    )
    .expect("insert second usage");
    let after = get_session_cost_summary(&connection, "s1").expect("cost summary");
    assert_eq!(after.tokens.input, 15); // 10 + 5 accumulated
    assert_eq!(after.tokens.output, 26); // 20 + 6 accumulated
    assert_eq!(after.tokens.cache_read, 4);
    assert_eq!(after.tokens.cache_write, 4);
    assert!((after.cost_usd - 0.52).abs() < f64::EPSILON);
    let (context_tokens, context_window): (i64, Option<i64>) = connection
        .query_row(
            "SELECT context_tokens, context_window FROM sessions WHERE id = 's1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("session context");
    assert_eq!(context_tokens, 17);
    assert_eq!(context_window, Some(272_000));
}

#[test]
fn event_search_excludes_stream_deltas_and_breaks_relevance_ties_by_recency() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    for (id, event_type, message, created_at) in [
        (
            "stream-delta",
            "message.delta",
            "stream duplicate sentinel",
            "2026-05-24T10:00:00.000Z",
        ),
        (
            "stream-completed",
            "message.completed",
            "stream duplicate sentinel",
            "2026-05-24T10:00:01.000Z",
        ),
        (
            "older",
            "message.completed",
            "recency tie sentinel",
            "2026-05-24T10:01:00.000Z",
        ),
        (
            "newer",
            "message.completed",
            "recency tie sentinel",
            "2026-05-24T10:02:00.000Z",
        ),
        (
            "same-time-first",
            "message.completed",
            "rowid tie sentinel",
            "2026-05-24T10:03:00.000Z",
        ),
        (
            "same-time-second",
            "message.completed",
            "rowid tie sentinel",
            "2026-05-24T10:03:00.000Z",
        ),
        (
            "activity-label",
            "command.completed",
            "rankedsignal",
            "2026-05-24T10:05:00.000Z",
        ),
        (
            "user-question",
            "user.message",
            "Please explain the rankedsignal results in this project",
            "2026-05-24T10:04:00.000Z",
        ),
    ] {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: event_type.to_owned(),
                message: message.to_owned(),
                payload: serde_json::json!({}),
                created_at: Some(created_at.to_owned()),
            },
        )
        .expect("persist searchable event");
    }

    let stream = search_events(&connection, "stream duplicate sentinel", 10)
        .expect("search streaming answer");
    assert_eq!(
        stream
            .iter()
            .map(|result| result.event_id.as_str())
            .collect::<Vec<_>>(),
        vec!["stream-completed"]
    );

    let recency =
        search_events(&connection, "recency tie sentinel", 10).expect("search equal-rank events");
    assert_eq!(recency[0].event_id, "newer");
    assert_eq!(recency[1].event_id, "older");

    let rowid =
        search_events(&connection, "rowid tie sentinel", 10).expect("search equal-time events");
    assert_eq!(rowid[0].event_id, "same-time-second");
    assert_eq!(rowid[1].event_id, "same-time-first");

    let activity =
        search_events(&connection, "rankedsignal", 10).expect("search messages and activity");
    assert_eq!(activity[0].event_id, "user-question");
    assert_eq!(activity[1].event_id, "activity-label");
}

#[test]
fn event_search_accepts_unicode_words() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");
    persist_timeline_event(
        &connection,
        &PersistTimelineEventInput {
            id: "unicode".to_owned(),
            session_id: "s1".to_owned(),
            r#type: "message.completed".to_owned(),
            message: "Meet Søren in München before 東京 station".to_owned(),
            payload: serde_json::json!({}),
            created_at: Some("2026-05-24T10:00:00.000Z".to_owned()),
        },
    )
    .expect("persist Unicode event");

    for query in ["Søren", "München", "東京"] {
        assert_eq!(
            search_events(&connection, query, 10)
                .unwrap_or_else(|error| panic!("search {query:?}: {error}"))[0]
                .event_id,
            "unicode"
        );
    }
}

#[test]
fn list_session_agent_events_returns_parent_child_and_thread_rows() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    for (id, event_type, message, payload) in [
        (
            "parent-start",
            "command.started",
            "Task",
            serde_json::json!({
                "id": "toolu_parent",
                "name": "Task",
                "input": {
                    "description": "Map renderer",
                    "receiver_thread_ids": ["thread-child"]
                }
            }),
        ),
        (
            "other-parent",
            "command.started",
            "Task",
            serde_json::json!({ "id": "toolu_other", "name": "Task" }),
        ),
        (
            "child-message",
            "message.completed",
            "I checked the renderer.",
            serde_json::json!({ "parent_tool_use_id": "toolu_parent" }),
        ),
        (
            "child-tool-start",
            "command.started",
            "Read",
            serde_json::json!({
                "id": "toolu_child_read",
                "name": "Read",
                "parent_tool_use_id": "toolu_parent",
                "input": { "file_path": "src/renderer/App.tsx" }
            }),
        ),
        (
            "child-tool-complete",
            "command.completed",
            "tool_result",
            serde_json::json!({ "tool_use_id": "toolu_child_read", "content": "app" }),
        ),
        (
            "codex-agent-message",
            "message.completed",
            "Codex child update",
            serde_json::json!({
                "item_type": "agent_message",
                "thread_id": "thread-child",
                "item": { "type": "agent_message", "thread_id": "thread-child" }
            }),
        ),
        (
            "unrelated-message",
            "message.completed",
            "noise",
            serde_json::json!({ "parent_tool_use_id": "toolu_other" }),
        ),
    ] {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: event_type.to_owned(),
                message: message.to_owned(),
                payload,
                created_at: Some("2026-05-24T10:00:00.000Z".to_owned()),
            },
        )
        .expect("persist event");
    }

    let tail = list_session_agent_events(&connection, "s1", "toolu_parent").expect("agent events");
    assert_eq!(
        tail.events
            .iter()
            .map(|event| event.id.as_str())
            .collect::<Vec<_>>(),
        vec![
            "parent-start",
            "child-message",
            "child-tool-start",
            "child-tool-complete",
            "codex-agent-message"
        ]
    );
    assert!(tail.raw_outputs.is_empty());
}

#[test]
fn native_claude_agent_history_links_continuations_without_hiding_them() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    let mut session = session_input();
    session.provider = "claude".to_owned();
    persist_session(&connection, &session).expect("persist session");
    update_session_provider_conversation_id(&connection, "s1", "parent-6b")
        .expect("set parent conversation");

    let rows = [
        (
            "task",
            "command.started",
            serde_json::json!({"id":"toolu_task","name":"Task","providerInvocationId":"invoke-1"}),
        ),
        (
            "agent-start",
            "agent.started",
            serde_json::json!({
                "providerChildSessionId":"agent-a7", "providerParentConversationId":"parent-6b",
                "agentRunId":"toolu_task", "providerInvocationId":"invoke-1"
            }),
        ),
        (
            "child-first",
            "message.completed",
            serde_json::json!({"parent_tool_use_id":"toolu_task","providerInvocationId":"invoke-1"}),
        ),
        (
            "agent-first-done",
            "agent.completed",
            serde_json::json!({
                "providerChildSessionId":"agent-a7", "providerParentConversationId":"parent-6b",
                "agentRunId":"toolu_task", "providerInvocationId":"invoke-1", "status":"completed"
            }),
        ),
        (
            "task-result",
            "command.completed",
            serde_json::json!({"tool_use_id":"toolu_task","content":"initial answer","providerInvocationId":"invoke-1"}),
        ),
        (
            "send",
            "command.started",
            serde_json::json!({"id":"toolu_send","name":"SendMessage","input":{"to":"agent-a7"},"providerInvocationId":"invoke-2"}),
        ),
        (
            "agent-restart",
            "agent.started",
            serde_json::json!({
                "providerChildSessionId":"agent-a7", "providerParentConversationId":"parent-6b",
                "agentRunId":"toolu_send", "providerInvocationId":"invoke-2"
            }),
        ),
        (
            "child-followup",
            "message.completed",
            serde_json::json!({"parent_tool_use_id":"toolu_task","providerInvocationId":"invoke-2"}),
        ),
        (
            "child-tool-followup",
            "command.started",
            serde_json::json!({"id":"toolu_child_read","name":"Read","parent_tool_use_id":"toolu_task","providerInvocationId":"invoke-2"}),
        ),
        (
            "child-tool-followup-result",
            "command.completed",
            serde_json::json!({"tool_use_id":"toolu_child_read","parent_tool_use_id":"toolu_task","providerInvocationId":"invoke-2"}),
        ),
        (
            "agent-done",
            "agent.completed",
            serde_json::json!({
                "providerChildSessionId":"agent-a7", "providerParentConversationId":"parent-6b",
                "agentRunId":"toolu_send", "providerInvocationId":"invoke-2", "status":"completed"
            }),
        ),
        (
            "send-result",
            "command.completed",
            serde_json::json!({"tool_use_id":"toolu_send","content":"delivered","providerInvocationId":"invoke-2"}),
        ),
    ];
    for (id, event_type, payload) in rows {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: event_type.to_owned(),
                message: id.to_owned(),
                payload,
                created_at: None,
            },
        )
        .expect("persist native agent event");
    }
    let durable =
        list_session_events_since(&connection, "s1", None, None).expect("durable session events");
    for (id, expected_run) in [
        ("child-first", "toolu_task"),
        ("child-followup", "toolu_send"),
        ("child-tool-followup", "toolu_send"),
        ("child-tool-followup-result", "toolu_send"),
    ] {
        let event = durable.events.iter().find(|event| event.id == id).unwrap();
        assert_eq!(event.payload["agentRunId"], expected_run, "persisted {id}");
        assert_eq!(event.payload["providerChildSessionId"], "agent-a7");
        assert!(event.payload["agentCodename"].is_string());
    }
    let before_limit = list_session_agent_events_for_identity(
        &connection,
        "s1",
        "toolu_task",
        Some("parent-6b"),
        Some("agent-a7"),
    )
    .expect("unbounded fixture history");
    for (id, expected_run) in [
        ("child-first", "toolu_task"),
        ("child-followup", "toolu_send"),
        ("child-tool-followup", "toolu_send"),
        ("child-tool-followup-result", "toolu_send"),
    ] {
        let event = before_limit
            .events
            .iter()
            .find(|event| event.id == id)
            .unwrap();
        assert_eq!(event.payload["agentRunId"], expected_run, "{id}");
    }
    let initial_name = before_limit
        .events
        .iter()
        .find(|event| event.id == "agent-start")
        .unwrap()
        .payload["agentCodename"]
        .clone();
    assert_eq!(
        before_limit
            .events
            .iter()
            .find(|event| event.id == "agent-restart")
            .unwrap()
            .payload["agentCodename"],
        initial_name
    );
    // Reuse the real enriched followup for the filler rows. Resolving the
    // same identity against a growing history for every row is quadratic.
    // Resolve it again at the far boundary to exercise the long-history path.
    let followup = durable
        .events
        .iter()
        .find(|event| event.id == "child-followup")
        .unwrap();
    for index in 0..=SESSION_AGENT_EVENT_SCAN_LIMIT {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: format!("later-child-{index}"),
                session_id: "s1".to_owned(),
                r#type: "message.completed".to_owned(),
                message: format!("later activity {index}"),
                payload: if index == SESSION_AGENT_EVENT_SCAN_LIMIT {
                    serde_json::json!({
                        "parent_tool_use_id":"toolu_task", "providerInvocationId":"invoke-2"
                    })
                } else {
                    followup.payload.clone()
                },
                created_at: None,
            },
        )
        .expect("persist later activity");
    }

    let history = list_session_agent_events_for_identity(
        &connection,
        "s1",
        "toolu_task",
        Some("parent-6b"),
        Some("agent-a7"),
    )
    .expect("history");
    let ids = history
        .events
        .iter()
        .map(|event| event.id.as_str())
        .collect::<Vec<_>>();
    assert!(ids.contains(&"send"));
    assert!(ids.contains(&"send-result"));
    assert!(ids.contains(&"agent-first-done"));
    assert!(ids.contains(&"task-result"));
    assert!(history.has_more);
    assert_eq!(history.events.len(), SESSION_AGENT_EVENT_SCAN_LIMIT);
    let newest = history.events.last().expect("latest followup");
    assert_eq!(
        newest.id,
        format!("later-child-{SESSION_AGENT_EVENT_SCAN_LIMIT}")
    );
    assert_eq!(newest.payload["agentRunId"], "toolu_send");
    let continuation = history
        .events
        .iter()
        .find(|event| event.id == "agent-restart")
        .unwrap();
    assert_eq!(continuation.payload["agentRootToolUseId"], "toolu_task");
    assert_eq!(continuation.payload["agentRunId"], "toolu_send");
    assert!(
        has_current_native_agent_identity(&connection, "s1", "parent-6b", "agent-a7")
            .expect("validate identity")
    );
    update_session_provider_conversation_id(&connection, "s1", "parent-cleared")
        .expect("clear boundary");
    assert!(
        !has_current_native_agent_identity(&connection, "s1", "parent-6b", "agent-a7")
            .expect("reject stale identity")
    );
}

#[test]
fn native_claude_agent_codenames_probe_collisions_and_persist() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    let mut session = session_input();
    session.provider = "claude".to_owned();
    persist_session(&connection, &session).expect("persist session");
    update_session_provider_conversation_id(&connection, "s1", "parent-1").unwrap();

    let persist_agent = |id: &str, event_type: &str, child: &str, run: &str| {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: event_type.to_owned(),
                message: id.to_owned(),
                payload: serde_json::json!({
                    "providerChildSessionId": child,
                    "providerParentConversationId": "parent-1",
                    "agentRunId": run,
                    "providerInvocationId": id,
                }),
                created_at: None,
            },
        )
        .unwrap()
    };
    let first = persist_agent("first", "agent.started", "child-1", "toolu_0");
    let second = persist_agent("second", "agent.started", "child-2", "toolu_22");
    assert_ne!(
        first.payload["agentCodename"],
        second.payload["agentCodename"]
    );
    let continued = persist_agent("continued", "agent.started", "child-1", "toolu_continue");
    assert_eq!(
        continued.payload["agentCodename"],
        first.payload["agentCodename"]
    );
    assert_eq!(continued.payload["agentRootToolUseId"], "toolu_0");
}

#[test]
fn native_codex_agent_identity_enriches_child_rows_and_rejects_other_providers() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");
    update_session_provider_conversation_id(&connection, "s1", "parent-codex")
        .expect("set parent conversation");

    let lifecycle = persist_timeline_event(
        &connection,
        &PersistTimelineEventInput {
            id: "codex-agent-start".to_owned(),
            session_id: "s1".to_owned(),
            r#type: "agent.started".to_owned(),
            message: "Inspect persistence".to_owned(),
            payload: serde_json::json!({
                "providerChildSessionId": "child-codex",
                "providerParentConversationId": "parent-codex",
                "agentRunId": "spawn-codex",
                "providerInvocationId": "invoke-codex",
            }),
            created_at: None,
        },
    )
    .expect("persist lifecycle");
    assert_eq!(lifecycle.payload["agentRootToolUseId"], "spawn-codex");
    assert!(lifecycle.payload["agentCodename"].is_string());

    let child = persist_timeline_event(
        &connection,
        &PersistTimelineEventInput {
            id: "codex-child-message".to_owned(),
            session_id: "s1".to_owned(),
            r#type: "message.completed".to_owned(),
            message: "Persistence mapped.".to_owned(),
            payload: serde_json::json!({
                "parent_tool_use_id": "spawn-codex",
                "providerInvocationId": "invoke-codex",
            }),
            created_at: None,
        },
    )
    .expect("persist child row");
    assert_eq!(child.payload["providerChildSessionId"], "child-codex");
    assert_eq!(
        child.payload["providerParentConversationId"],
        "parent-codex"
    );
    assert_eq!(child.payload["agentRunId"], "spawn-codex");
    assert_eq!(child.payload["agentRootToolUseId"], "spawn-codex");

    persist_timeline_event(
        &connection,
        &PersistTimelineEventInput {
            id: "codex-agent-start-2".to_owned(),
            session_id: "s1".to_owned(),
            r#type: "agent.started".to_owned(),
            message: "Continue persistence".to_owned(),
            payload: serde_json::json!({
                "providerChildSessionId": "child-codex",
                "providerParentConversationId": "parent-codex",
                "agentRunId": "send-codex",
                "providerInvocationId": "invoke-codex",
            }),
            created_at: None,
        },
    )
    .expect("persist second lifecycle");
    let first_run_trace = persist_timeline_event(
        &connection,
        &PersistTimelineEventInput {
            id: "codex-first-run-trace".to_owned(),
            session_id: "s1".to_owned(),
            r#type: "message.completed".to_owned(),
            message: "First run".to_owned(),
            payload: serde_json::json!({
                "parent_tool_use_id": "spawn-codex",
                "providerChildSessionId": "child-codex",
                "providerParentConversationId": "parent-codex",
                "agentRunId": "spawn-codex",
                "agentRootToolUseId": "spawn-codex",
                "providerInvocationId": "invoke-codex",
                "traceImported": true,
            }),
            created_at: None,
        },
    )
    .expect("persist first-run trace after second start");
    assert_eq!(first_run_trace.payload["agentRunId"], "spawn-codex");
    assert!(
        has_current_native_agent_identity(&connection, "s1", "parent-codex", "child-codex")
            .expect("validate Codex identity")
    );

    for provider in ["claude", "cursor", "opencode"] {
        connection
            .execute(
                "UPDATE sessions SET provider = ?1 WHERE id = 's1'",
                [provider],
            )
            .expect("switch provider");
        assert!(
            has_current_native_agent_identity(&connection, "s1", "parent-codex", "child-codex")
                .expect("supported provider"),
            "{provider} launches native agents"
        );
    }

    connection
        .execute("UPDATE sessions SET provider = 'grok' WHERE id = 's1'", [])
        .expect("switch to unsupported provider");
    assert!(
        !has_current_native_agent_identity(&connection, "s1", "parent-codex", "child-codex")
            .expect("reject unsupported provider")
    );
}

#[test]
fn gh_and_learning_repositories_round_trip() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    let gh = upsert_gh_pr(
        &connection,
        &GhPrRecord {
            session_id: "s1".to_owned(),
            pr_number: 7,
            head_sha: "abc".to_owned(),
            last_seen_check_state: "PENDING".to_owned(),
            updated_at: "2026-05-24T10:00:00.000Z".to_owned(),
            pr_state: Some("OPEN".to_owned()),
            notified_at: None,
            pr_created_at: Some("2026-05-24T09:00:00.000Z".to_owned()),
            pr_merged_at: None,
            head_ref_name: Some("feature/rust".to_owned()),
        },
    )
    .expect("upsert gh pr");
    assert_eq!(gh.pr_number, 7);
    assert_eq!(
        gh.pr_created_at.as_deref(),
        Some("2026-05-24T09:00:00.000Z")
    );
    assert_eq!(gh.pr_merged_at, None);
    mark_gh_pr_notified(&connection, "s1", 7, "abc", "2026-05-24T10:01:00.000Z")
        .expect("mark notified");
    assert_eq!(
        list_gh_pr_for_session(&connection, "s1").expect("list prs")[0]
            .notified_at
            .as_deref(),
        Some("2026-05-24T10:01:00.000Z")
    );
    assert_eq!(
        list_open_gh_pr_session_ids(&connection).expect("open prs"),
        vec!["s1"]
    );

    persist_timeline_event(
        &connection,
        &PersistTimelineEventInput {
            id: "e-search".to_owned(),
            session_id: "s1".to_owned(),
            r#type: "message.completed".to_owned(),
            message: "FTS search can find this peculiar phrase".to_owned(),
            payload: serde_json::json!({}),
            created_at: Some("2026-05-24T10:02:00.000Z".to_owned()),
        },
    )
    .expect("persist searchable event");
    let learning = insert_learning(
        &connection,
        &InsertLearningInput {
            id: Some("l1".to_owned()),
            project_id: "p1".to_owned(),
            kind: "convention".to_owned(),
            summary: "Use rowid cursors for tails".to_owned(),
            evidence_session_id: Some("s1".to_owned()),
            evidence_event_id: Some("e-search".to_owned()),
        },
    )
    .expect("insert learning");
    assert_eq!(learning.kind, "convention");
    let verified = update_learning(
        &connection,
        &UpdateLearningInput {
            id: "l1".to_owned(),
            summary: None,
            verified: Some(true),
        },
    )
    .expect("update learning");
    assert!(verified.verified);
    assert_eq!(
        list_learnings(&connection, "p1", 10).expect("list learnings")[0].id,
        "l1"
    );
    assert_eq!(
        search_events(&connection, "peculiar phrase", 10).expect("search events")[0].event_id,
        "e-search"
    );
    assert_eq!(
        search_events(&connection, "pecu phr", 10).expect("search prefix events")[0].event_id,
        "e-search"
    );
    assert!(search_events(&connection, "\"peculiar\" OR nope", 10)
        .expect("search escapes query syntax")
        .is_empty());

    delete_learning(&connection, "l1").expect("delete learning");
    assert!(list_learnings(&connection, "p1", 10)
        .expect("list after delete")
        .is_empty());
}

#[test]
fn workspace_summaries_carry_session_primary_pr_on_every_read_path() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");
    upsert_gh_pr(
        &connection,
        &GhPrRecord {
            session_id: "s1".to_owned(),
            pr_number: 12,
            head_sha: "abc".to_owned(),
            last_seen_check_state: "PENDING".to_owned(),
            updated_at: "2026-05-24T10:00:00.000Z".to_owned(),
            pr_state: Some("OPEN".to_owned()),
            notified_at: None,
            pr_created_at: None,
            pr_merged_at: None,
            head_ref_name: Some("feature/rust".to_owned()),
        },
    )
    .expect("upsert gh pr");

    super::gh::record_session_pr_evidence(
        &connection,
        "s1",
        12,
        "worked",
        "created-pr-12",
        "2026-05-24T10:00:00.000Z",
    )
    .expect("record session work");

    // Regression: delta publishers (state flips, pin toggles, watcher status
    // refreshes) build their WorkspaceSummary from these read paths, and the
    // renderer merges workspace deltas by whole-object replacement — a summary
    // with pr_state = None here erased the sidebar PR marker.
    let after_state = update_workspace_state(&connection, "w1", "complete").expect("update state");
    assert_eq!(after_state.pr_state.as_deref(), Some("OPEN"));
    assert_eq!(after_state.pr_number, Some(12));

    let found = find_workspace_by_id(&connection, "w1").expect("find workspace");
    assert_eq!(found.pr_state.as_deref(), Some("OPEN"));
    assert_eq!(found.pr_number, Some(12));
}

#[test]
fn resume_fork_is_spent_by_a_new_provider_conversation_id() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    // Fork creation order: conversation id first, then the flag — setting the
    // id clears the flag, so the reverse order would silently lose the fork.
    update_session_provider_conversation_id(&connection, "s1", "conv-original")
        .expect("set conversation id");
    set_session_resume_fork(&connection, "s1").expect("flag fork");
    assert!(session_resume_fork(&connection, "s1").expect("read flag"));

    // The forked launch reports its NEW conversation id → the flag is spent,
    // and later resumes continue the fork's own conversation without forking.
    update_session_provider_conversation_id(&connection, "s1", "conv-forked")
        .expect("store forked conversation id");
    assert!(!session_resume_fork(&connection, "s1").expect("flag cleared"));
}

#[test]
fn an_unanswered_question_outranks_a_finished_turn() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    let persist = |id: &str, r#type: &str, payload: serde_json::Value| {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: r#type.to_owned(),
                message: String::new(),
                payload,
                created_at: None,
            },
        )
        .expect("persist event");
    };

    let settle = |at: &str| {
        update_session_state(
            &connection,
            "s1",
            &SessionStateInput::transition(SessionState::Complete).finished_at(at.to_owned()),
        )
        .expect("update session state")
    };

    // A turn that just ended is review-ready like any other.
    persist(
        "e1",
        "command.started",
        serde_json::json!({ "name": "Bash" }),
    );
    assert_eq!(
        settle("2026-05-24T10:00:00.000Z").attention.as_str(),
        "review-ready"
    );

    // A payload that merely mentions the tool (an agent reading the file that
    // defines it) is not an ask. The SQL prefilter catches it; the name check
    // throws it out.
    persist(
        "e2",
        "command.started",
        serde_json::json!({ "name": "Read", "input": { "file_path": "turnInteractiveCards.ts" },
                            "output": "isAskUserQuestionToolName" }),
    );
    assert_eq!(
        settle("2026-05-24T10:01:00.000Z").attention.as_str(),
        "review-ready"
    );

    // A question tool with nothing to choose between draws no card.
    persist(
        "e3",
        "command.started",
        serde_json::json!({ "name": "AskUserQuestion", "input": { "questions": [] } }),
    );
    assert_eq!(
        settle("2026-05-24T10:02:00.000Z").attention.as_str(),
        "review-ready"
    );

    // A real one does, and the session says so instead of claiming it is done.
    persist(
        "e4",
        "command.started",
        serde_json::json!({
            "name": "AskUserQuestion",
            "input": { "questions": [{ "question": "Which database?", "header": "DB" }] }
        }),
    );
    assert_eq!(
        settle("2026-05-24T10:03:00.000Z").attention.as_str(),
        "question-asked"
    );

    // Answering it is what clears it: the ask is now older than what the user
    // last said.
    persist("e5", "user.message", serde_json::json!({}));
    assert_eq!(
        settle("2026-05-24T10:04:00.000Z").attention.as_str(),
        "review-ready"
    );
}

#[test]
fn priority_dismissal_tracks_attention_changes() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");

    // A fresh session stamps attention_changed_at.
    let session = persist_session(&connection, &session_input()).expect("persist session");
    assert!(session.attention_changed_at.is_some());

    // Same attention value → the stamp does not advance.
    let unchanged = update_session_state(
        &connection,
        "s1",
        &SessionStateInput::transition(SessionState::Running)
            .active_at("2026-05-24T10:05:00.000Z".to_owned()),
    )
    .expect("update session state");
    assert_eq!(unchanged.attention_changed_at, session.attention_changed_at);

    // Attention flips → the stamp advances to that update's activity time.
    let flipped = update_session_state(
        &connection,
        "s1",
        &SessionStateInput::transition(SessionState::Complete)
            .finished_at("2026-05-24T10:06:00.000Z".to_owned()),
    )
    .expect("update session state");
    assert_eq!(
        flipped.attention_changed_at.as_deref(),
        Some("2026-05-24T10:06:00.000Z")
    );

    // Dismiss stamps the workspace; undo clears it.
    let dismissed =
        set_workspace_priority_dismissed(&connection, "w1", true).expect("dismiss workspace");
    let dismissed_at = dismissed
        .priority_dismissed_at
        .expect("dismissed_at stamped");
    assert!(dismissed_at.as_str() >= flipped.attention_changed_at.as_deref().unwrap());
    let restored =
        set_workspace_priority_dismissed(&connection, "w1", false).expect("restore workspace");
    assert!(restored.priority_dismissed_at.is_none());

    // Unknown workspace surfaces a not-found error rather than a silent no-op.
    let missing = set_workspace_priority_dismissed(&connection, "nope", true);
    assert!(matches!(missing, Err(ArgmaxError::RecordNotFound { .. })));
}

#[test]
fn manual_priority_add_and_dismissal_clear_each_other() {
    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");

    // Adding while dismissed clears the dismissal so the row actually shows.
    set_workspace_priority_dismissed(&connection, "w1", true).expect("dismiss");
    let added = set_workspace_priority_added(&connection, "w1", true).expect("add");
    assert!(added.priority_added_at.is_some());
    assert!(added.priority_dismissed_at.is_none());

    // Dismissing clears the manual add — removed is removed.
    let dismissed = set_workspace_priority_dismissed(&connection, "w1", true).expect("dismiss");
    assert!(dismissed.priority_added_at.is_none());
    assert!(dismissed.priority_dismissed_at.is_some());

    // Explicit un-add leaves the dismissal alone.
    let removed = set_workspace_priority_added(&connection, "w1", false).expect("remove");
    assert!(removed.priority_added_at.is_none());
    assert!(removed.priority_dismissed_at.is_some());
}

/// The goal repository, including the invariant the schema owns rather than
/// the service: at most one active goal per chat.
#[test]
fn goal_repository_round_trips_and_allows_one_active_goal_per_session() {
    use super::goals::{
        find_active_goal_for_session, find_goal, insert_goal, list_goals, settle_goal,
        update_goal_progress,
    };
    use argmax_contracts::goals::{Goal, GoalState};

    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    let goal = |id: &str| Goal {
        id: id.to_owned(),
        workspace_id: "w1".to_owned(),
        session_id: "s1".to_owned(),
        condition: "every test passes".to_owned(),
        state: GoalState::Active,
        turns: 0,
        max_turns: 20,
        last_reason: None,
        created_at: "2026-09-08T10:00:00.000Z".to_owned(),
        updated_at: "2026-09-08T10:00:00.000Z".to_owned(),
    };

    let stored = insert_goal(&connection, &goal("g1")).expect("insert goal");
    assert_eq!(stored.condition, "every test passes");
    assert_eq!(
        find_active_goal_for_session(&connection, "s1")
            .expect("find active")
            .map(|found| found.id),
        Some("g1".to_owned())
    );

    // A second active goal on the same chat is refused by the partial unique
    // index, so no service code has to check for one.
    insert_goal(&connection, &goal("g2")).expect_err("second active goal on one session");

    let progressed = update_goal_progress(&connection, "g1", 3, Some("Two tests still fail."))
        .expect("update progress")
        .expect("goal still active");
    assert_eq!(progressed.turns, 3);
    assert_eq!(
        progressed.last_reason.as_deref(),
        Some("Two tests still fail.")
    );

    let settled = settle_goal(&connection, "g1", GoalState::Achieved, Some("All green."))
        .expect("settle")
        .expect("goal was active");
    assert_eq!(settled.state, GoalState::Achieved);
    assert_eq!(find_goal(&connection, "g1").expect("find").turns, 3);

    // Settled, so the chat is free to take another goal, and reads for an
    // active one come back empty.
    assert!(find_active_goal_for_session(&connection, "s1")
        .expect("find active")
        .is_none());
    insert_goal(&connection, &goal("g2")).expect("goal after the first settled");

    // Settling twice must not resurrect or re-report a finished goal.
    assert!(settle_goal(&connection, "g1", GoalState::Stopped, None)
        .expect("settle again")
        .is_none());
    assert!(update_goal_progress(&connection, "g1", 9, None)
        .expect("progress on a settled goal")
        .is_none());

    assert_eq!(list_goals(&connection, Some("w1")).expect("list").len(), 2);
    assert!(list_goals(&connection, Some("other"))
        .expect("list")
        .is_empty());
}

fn project_input() -> PersistProjectInput {
    PersistProjectInput {
        id: "p1".to_owned(),
        name: "Argmax".to_owned(),
        repo_path: "/tmp/repo".to_owned(),
        current_branch: "main".to_owned(),
        default_branch: Some("main".to_owned()),
        settings: ProjectSettings {
            merge_cleanup: Default::default(),
            worktree_location: "~/.argmax".to_owned(),
            setup_command: String::new(),
            check_commands: vec!["npm test".to_owned()],
        },
    }
}

fn workspace_input() -> PersistWorkspaceInput {
    PersistWorkspaceInput {
        id: "w1".to_owned(),
        project_id: "p1".to_owned(),
        task_label: "port persistence".to_owned(),
        branch: "feature/rust".to_owned(),
        base_ref: "main".to_owned(),
        path: "/tmp/repo/.worktrees/w1".to_owned(),
        state: "running".to_string(),
        shared_workspace: false,
        kind: "git".to_string(),
        dirty: false,
        changed_files: 0,
    }
}

fn session_input() -> PersistSessionInput {
    PersistSessionInput {
        id: "s1".to_owned(),
        workspace_id: "w1".to_owned(),
        provider: "codex".to_owned(),
        model_label: "GPT-5.5".to_owned(),
        model_id: "gpt-5.5".to_owned(),
        reasoning_effort: None,
        permission_mode: None,
        agent_mode: None,
        prompt: "make it excellent".to_owned(),
        state: SessionState::Running,
    }
}

fn route_fixture(tier: AutoTier) -> RouteDecision {
    RouteDecision {
        tier,
        provider: ProviderId::Claude,
        model_id: "claude-sonnet-5-5".to_owned(),
        model_label: "Sonnet".to_owned(),
        effort: None,
        kind: None,
        difficulty: None,
        kind_confidence: None,
        difficulty_confidence: None,
        decision: RouteDecisionKind::Fallback,
        reason: "unrouted: no key".to_owned(),
        signals: None,
    }
}

#[test]
fn a_route_is_recorded_and_mirrored_onto_the_session_until_pinned() {
    use super::turn_routes::{clear_auto_tier, record_route};
    use argmax_contracts::routing::{Difficulty, TaskKind};

    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    let mut route = route_fixture(AutoTier::Balanced);
    route.decision = RouteDecisionKind::Launch;
    route.kind = Some(TaskKind::Review);
    route.difficulty = Some(Difficulty::Standard);
    route.reason = "review · standard".to_owned();
    record_route(&connection, "s1", &route).expect("record launch route");

    let kept = RouteDecision {
        decision: RouteDecisionKind::Kept,
        reason: "different provider".to_owned(),
        ..route.clone()
    };
    record_route(&connection, "s1", &kept).expect("record kept route");

    let session = super::sessions::find_session_by_id(&connection, "s1").expect("session");
    assert_eq!(session.auto_tier.as_deref(), Some("balanced"));
    // A kept decision explains the retained route, so it refreshes the chip.
    assert_eq!(session.auto_route.as_deref(), Some("different provider"));
    let rows: Vec<(String, Option<String>, String)> = connection
        .prepare(
            "SELECT decision, kind, reason FROM turn_routes WHERE session_id = 's1' ORDER BY id",
        )
        .expect("prepare")
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows");
    assert_eq!(
        rows,
        vec![
            (
                "launch".to_owned(),
                Some("review".to_owned()),
                "review · standard".to_owned()
            ),
            (
                "kept".to_owned(),
                Some("review".to_owned()),
                "different provider".to_owned()
            ),
        ]
    );

    clear_auto_tier(&connection, "s1").expect("pin");
    let pinned = super::sessions::find_session_by_id(&connection, "s1").expect("session");
    assert_eq!(pinned.auto_tier, None);
    assert_eq!(pinned.auto_route, None);
}

#[test]
fn a_pinned_row_is_not_mirrored_and_signals_are_stored() {
    use super::turn_routes::record_route;

    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    let mut launch = route_fixture(AutoTier::Cost);
    launch.decision = RouteDecisionKind::Launch;
    launch.reason = "coding · light".to_owned();
    launch.signals = Some(r#"{"ui":0.97}"#.to_owned());
    record_route(&connection, "s1", &launch).expect("record launch");
    let pin = RouteDecision {
        decision: RouteDecisionKind::Pinned,
        reason: "user picked a model".to_owned(),
        signals: None,
        ..launch
    };
    record_route(&connection, "s1", &pin).expect("the CHECK admits a pinned row");

    let session = super::sessions::find_session_by_id(&connection, "s1").expect("session");
    assert_eq!(session.auto_route.as_deref(), Some("coding · light"));
    let signals: Vec<Option<String>> = connection
        .prepare("SELECT signals_json FROM turn_routes WHERE session_id = 's1' ORDER BY id")
        .expect("prepare")
        .query_map([], |row| row.get(0))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("collect");
    assert_eq!(signals, vec![Some(r#"{"ui":0.97}"#.to_owned()), None]);
}

#[test]
fn last_turn_usage_counts_only_rows_since_the_latest_user_message() {
    use super::turn_routes::last_turn_usage;

    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");

    let usage = |id: &str, at: &str, output: i64| {
        insert_usage_event(
            &connection,
            &InsertUsageEventInput {
                session_id: "s1".to_owned(),
                event_id: Some(id.to_owned()),
                model_id: "claude-opus-5-5".to_owned(),
                tokens: UsageCounts {
                    input: 1,
                    output,
                    cache_read: 100,
                    cache_write: 10,
                },
                cost_usd: 0.0,
                context_tokens: None,
                context_window: None,
                created_at: Some(at.to_owned()),
            },
        )
        .expect("usage");
    };
    let user_message = |id: &str, at: &str| {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: "user.message".to_owned(),
                message: "go".to_owned(),
                payload: serde_json::json!({}),
                created_at: Some(at.to_owned()),
            },
        )
        .expect("user message");
    };
    user_message("m1", "2026-09-27T10:00:00.000Z");
    usage("u1", "2026-09-27T10:00:05.000Z", 1000);
    user_message("m2", "2026-09-27T10:10:00.000Z");
    usage("u2", "2026-09-27T10:10:05.000Z", 20);
    usage("u3", "2026-09-27T10:10:09.000Z", 30);

    let last = last_turn_usage(&connection, "s1").expect("last turn");
    assert_eq!(
        (last.input, last.output, last.cache_read, last.cache_write),
        (2, 50, 200, 20)
    );
}

#[test]
fn a_turn_counts_as_completed_only_after_its_own_user_message() {
    use super::events::turn_completion_recorded;

    let database = Database::open_in_memory().expect("open db");
    let connection = database.connection();
    persist_project(&connection, &project_input()).expect("persist project");
    persist_workspace(&connection, &workspace_input()).expect("persist workspace");
    persist_session(&connection, &session_input()).expect("persist session");
    let event = |id: &str, kind: &str, at: &str| {
        persist_timeline_event(
            &connection,
            &PersistTimelineEventInput {
                id: id.to_owned(),
                session_id: "s1".to_owned(),
                r#type: kind.to_owned(),
                message: String::new(),
                payload: serde_json::json!({}),
                created_at: Some(at.to_owned()),
            },
        )
        .expect("event");
    };

    event("m1", "user.message", "2026-09-27T10:00:00.000Z");
    assert!(!turn_completion_recorded(&connection, "s1").expect("query"));
    event("c1", "session.completed", "2026-09-27T10:00:09.000Z");
    assert!(turn_completion_recorded(&connection, "s1").expect("query"));
    // The next turn starts uncompleted even though an earlier one finished.
    event("m2", "user.message", "2026-09-27T10:01:00.000Z");
    assert!(!turn_completion_recorded(&connection, "s1").expect("query"));
}
