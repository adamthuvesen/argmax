//! The loopback fixture orchestrates restarts and asserts the HTTP request count.
use argmax_lib::state::AppState;
use argmax_store::{
    database::Database,
    projects::{persist_project, PersistProjectInput, ProjectSettings},
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};

#[test]
#[ignore = "run via node scripts/verification/hosted.mjs --desktop"]
fn desktop_receipt() {
    let root = PathBuf::from(std::env::var_os("ARGMAX_VERIFICATION_HOME").unwrap());
    let input: Value = serde_json::from_reader(std::io::stdin()).unwrap();
    let state = AppState::default();
    state.app_data_dir.set(root.clone()).unwrap();
    let database = Database::open_in_memory().unwrap();
    persist_project(
        &database.connection(),
        &PersistProjectInput {
            id: "project-1".into(),
            name: "Hosted fixture".into(),
            repo_path: root.join("checkout").display().to_string(),
            current_branch: "main".into(),
            default_branch: Some("main".into()),
            settings: ProjectSettings {
                worktree_location: root.join("trees").display().to_string(),
                setup_command: String::new(),
                check_commands: Vec::new(),
                merge_cleanup: Default::default(),
            },
        },
    )
    .unwrap();
    assert!(state.db.set(Arc::new(database)).is_ok());
    let app = mock_builder()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            argmax_lib::ipc::cloud::cloud_hosted,
            argmax_lib::ipc::cloud::cloud_prepare
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let response = get_ipc_response(
        &webview,
        tauri::webview::InvokeRequest {
            cmd: if input.get("kind").is_some() {
                "cloud:hosted"
            } else {
                "cloud:prepare"
            }
            .into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: InvokeBody::Json(json!({"input":input})),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    );
    let output = match response {
        Ok(body) => body.deserialize::<Value>().unwrap(),
        Err(error) => json!({"error":error}),
    };
    println!("\nhosted={output}");
}
