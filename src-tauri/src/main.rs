// Argmax — Rust/Tauri entrypoint.
//
// The lib crate holds the actual app construction so that tests under
// `src-tauri/tests/` can drive the same builder without spawning a window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(exit_code) = argmax_lib::mcp::try_reject_removed_session_cli(std::env::args_os()) {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = argmax_lib::mcp::try_run_mcp_cli(std::env::args_os()) {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = argmax_lib::inbox_hook::try_run_inbox_hook_cli(std::env::args_os()) {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = argmax_lib::usage::cli::try_run_usage_cli(std::env::args_os()) {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = argmax_lib::providers::cursor_cloud::try_cli(std::env::args_os()) {
        std::process::exit(exit_code);
    }
    argmax_lib::run();
}
