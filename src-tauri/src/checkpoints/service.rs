//! Durable, provider-independent workspace checkpoints and safe files-only rewind.
//!
//! A checkpoint pins two trees: the visible working tree (tracked files plus
//! non-ignored untracked files) and the real index. Rewind only materializes
//! those trees. It never moves HEAD, changes branches, or touches ignored
//! files. There is intentionally no claim that filesystem replacement is
//! atomic: each rewind is journaled and creates a recovery checkpoint first.

use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tempfile::tempdir;
use uuid::Uuid;

use super::capture::{
    file_identity, parse_status, reusable, stat_paths, CaptureRecord, CaptureRecords,
    CheckoutState, StatusReport, STATUS_ARGS,
};
use crate::git::{
    ops::checkout_write_lock,
    tree_snapshot::{
        ignored_index_entries, index_tree, resolve_index_path,
        snapshot_visible_worktree_from_status,
    },
};
use argmax_contracts::error::{ArgmaxError, ArgmaxResult};
use argmax_process::git_exec::{run_git_text, run_git_text_with_options, GitExecOptions};
use argmax_store::{
    checkpoints::{
        find_checkpoint, finish_rewind, list_checkpoints, mark_interrupted_rewinds,
        persist_checkpoint, start_rewind, Checkpoint,
    },
    sessions::find_session_by_id,
    time::now_iso,
    workspaces::find_workspace_by_id,
    Database,
};

const GIT_TIMEOUT: Duration = Duration::from_secs(60);

pub struct CheckpointService {
    database: Arc<Database>,
    captures: CaptureRecords,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CreateCheckpointInput {
    pub workspace_id: String,
    pub session_id: Option<String>,
    pub label: String,
    pub turn_boundary: Option<String>,
    pub provider_conversation_id: Option<String>,
    pub recovery_of: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RewindFilesInput {
    pub workspace_id: String,
    pub checkpoint_id: String,
    pub expected_fingerprint: CheckoutFingerprint,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutFingerprint {
    pub head_sha: String,
    pub branch: String,
    pub worktree_tree: String,
    pub index_tree: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RewindPreview {
    pub checkpoint: Checkpoint,
    pub current_fingerprint: CheckoutFingerprint,
    pub changed_paths: Vec<String>,
    pub deleted_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RewindFilesResult {
    pub checkpoint: Checkpoint,
    pub recovery_checkpoint: Checkpoint,
    pub restored_paths: Vec<String>,
}

impl CheckpointService {
    pub fn new(database: Arc<Database>) -> Arc<Self> {
        Arc::new(Self {
            database,
            captures: CaptureRecords::default(),
        })
    }

    pub async fn create_checkpoint(
        &self,
        input: CreateCheckpointInput,
    ) -> ArgmaxResult<Checkpoint> {
        let workspace_path = self.workspace_path(&input.workspace_id)?;
        let lock = checkout_write_lock(&workspace_path).await?;
        let _guard = lock.lock().await;
        self.capture_locked(input, &workspace_path).await
    }

    /// [`Self::create_checkpoint`] that gives up while it waits for the
    /// checkout lock, which a running check holds for its whole command.
    /// `Ok(None)` when `abandon` finished first. Once the lock is held the
    /// capture runs to the end, so no ref is left half written.
    pub async fn create_checkpoint_unless(
        &self,
        input: CreateCheckpointInput,
        abandon: impl std::future::Future<Output = ()>,
    ) -> ArgmaxResult<Option<Checkpoint>> {
        let workspace_path = self.workspace_path(&input.workspace_id)?;
        let lock = checkout_write_lock(&workspace_path).await?;
        let _guard = tokio::select! {
            guard = lock.lock() => guard,
            () = abandon => return Ok(None),
        };
        self.capture_locked(input, &workspace_path).await.map(Some)
    }

    pub async fn create_recovery_checkpoint(
        &self,
        workspace_id: String,
        session_id: Option<String>,
        label: String,
    ) -> ArgmaxResult<Checkpoint> {
        self.create_checkpoint(CreateCheckpointInput {
            workspace_id,
            session_id,
            label,
            turn_boundary: None,
            provider_conversation_id: None,
            recovery_of: None,
        })
        .await
    }

    pub fn list(&self, workspace_id: &str, limit: usize) -> ArgmaxResult<Vec<Checkpoint>> {
        list_checkpoints(&self.database.read_connection(), workspace_id, limit)
    }

    pub fn recover_interrupted_rewinds(&self) -> ArgmaxResult<usize> {
        mark_interrupted_rewinds(&self.database.connection())
    }

    pub async fn preview_rewind(
        &self,
        workspace_id: &str,
        checkpoint_id: &str,
    ) -> ArgmaxResult<RewindPreview> {
        let checkpoint = self.checkpoint_for_workspace(workspace_id, checkpoint_id)?;
        let workspace_path = self.workspace_path(workspace_id)?;
        let lock = checkout_write_lock(&workspace_path).await?;
        let _guard = lock.lock().await;
        let current_fingerprint = self.read_checkout(&workspace_path).await?.fingerprint;
        // The worktree-tree diff and the index-tree diff read two independent
        // pinned trees against the checkout; neither writes anything, so they
        // run concurrently instead of back to back.
        let ((mut changed_paths, deleted_paths), (index_paths, removed_index_paths)) = tokio::try_join!(
            tree_changes(
                &workspace_path,
                &checkpoint.worktree_tree,
                &current_fingerprint.worktree_tree,
            ),
            tree_changes(
                &workspace_path,
                &checkpoint.index_tree,
                &current_fingerprint.index_tree,
            ),
        )?;
        changed_paths.extend(index_paths);
        changed_paths.extend(removed_index_paths);
        changed_paths.sort();
        changed_paths.dedup();
        Ok(RewindPreview {
            checkpoint,
            current_fingerprint,
            changed_paths,
            deleted_paths,
        })
    }

    pub async fn rewind_files(&self, input: RewindFilesInput) -> ArgmaxResult<RewindFilesResult> {
        let checkpoint =
            self.checkpoint_for_workspace(&input.workspace_id, &input.checkpoint_id)?;
        let workspace_path = self.workspace_path(&input.workspace_id)?;
        let lock = checkout_write_lock(&workspace_path).await?;
        let _guard = lock.lock().await;
        self.ensure_no_active_writers(&workspace_path)?;

        let current_state = self.read_checkout(&workspace_path).await?;
        let current = &current_state.fingerprint;
        if *current != input.expected_fingerprint {
            return Err(ArgmaxError::service(
                "CHECKPOINT_REWIND_STALE_PREVIEW",
                "The checkout changed since this rewind was previewed. Preview it again before restoring files.",
            ));
        }
        if checkpoint.head_sha.is_empty()
            || checkpoint.head_sha != current.head_sha
            || !same_branch(&workspace_path, &checkpoint.branch, &current.branch).await?
        {
            return Err(ArgmaxError::service(
                "CHECKPOINT_REWIND_REVISION_CHANGED",
                "The checkpoint was made on a different HEAD or branch. Files-only rewind never crosses revisions.",
            ));
        }
        let (restored_paths, deleted_paths) = tree_changes(
            &workspace_path,
            &checkpoint.worktree_tree,
            &current.worktree_tree,
        )
        .await?;

        // `current_state` was read above under the write lock taken at the
        // top of this function, and the lock is still held here, so nothing
        // could have changed the checkout in between: reuse it instead of
        // having the recovery capture read the checkout again. This is only
        // sound because the lock is continuous from that read to this
        // capture; do not reorder `ensure_no_active_writers` around it.
        let recovery_checkpoint = self
            .capture_with_state(
                CreateCheckpointInput {
                    workspace_id: input.workspace_id.clone(),
                    session_id: None,
                    label: format!("Recovery before rewind to {}", checkpoint.label),
                    turn_boundary: None,
                    provider_conversation_id: None,
                    recovery_of: Some(checkpoint.id.clone()),
                },
                &workspace_path,
                current_state,
            )
            .await?;
        let rewind_id = Uuid::new_v4().to_string();
        {
            let connection = self.database.connection();
            start_rewind(
                &connection,
                &rewind_id,
                &checkpoint.id,
                &recovery_checkpoint.id,
                &input.workspace_id,
            )?;
        }

        let restore_result = match materialize_tree(
            &workspace_path,
            &checkpoint.worktree_tree,
            &deleted_paths,
        )
        .await
        {
            Ok(()) => git_text(&workspace_path, ["read-tree", &checkpoint.index_tree])
                .await
                .map(|_| ()),
            Err(error) => Err(error),
        };
        match restore_result {
            Ok(()) => {
                let connection = self.database.connection();
                finish_rewind(&connection, &rewind_id, None)?;
                Ok(RewindFilesResult {
                    checkpoint,
                    recovery_checkpoint,
                    restored_paths,
                })
            }
            Err(error) => {
                let failure = error.to_string();
                let connection = self.database.connection();
                // Preserve the original restore error even if journaling it
                // fails: the recovery checkpoint still tells the user what to
                // restore, while a false success would be much worse.
                if let Err(journal_error) = finish_rewind(&connection, &rewind_id, Some(&failure)) {
                    tracing::error!(%journal_error, rewind_id, "could not mark failed checkpoint rewind");
                }
                Err(error)
            }
        }
    }

    fn workspace_path(&self, workspace_id: &str) -> ArgmaxResult<PathBuf> {
        let connection = self.database.read_connection();
        let workspace = find_workspace_by_id(&connection, workspace_id)?;
        if workspace.kind != "git" || workspace.path.is_empty() {
            return Err(ArgmaxError::service(
                "CHECKPOINT_WORKSPACE_UNSUPPORTED",
                "Checkpoints require a workspace backed by a Git checkout.",
            ));
        }
        Ok(PathBuf::from(workspace.path))
    }

    fn checkpoint_for_workspace(
        &self,
        workspace_id: &str,
        checkpoint_id: &str,
    ) -> ArgmaxResult<Checkpoint> {
        let checkpoint = find_checkpoint(&self.database.read_connection(), checkpoint_id)?;
        if checkpoint.workspace_id != workspace_id {
            return Err(ArgmaxError::service(
                "CHECKPOINT_WORKSPACE_MISMATCH",
                "The checkpoint belongs to a different workspace.",
            ));
        }
        Ok(checkpoint)
    }

    async fn capture_locked(
        &self,
        input: CreateCheckpointInput,
        workspace_path: &Path,
    ) -> ArgmaxResult<Checkpoint> {
        let state = self.read_checkout(workspace_path).await?;
        self.capture_with_state(input, workspace_path, state).await
    }

    /// Persist a checkpoint from a checkout state the caller already read.
    ///
    /// Callers that hold the checkout write lock continuously from their own
    /// [`Self::read_checkout`] through this call (see `rewind_files`) can pass
    /// that state straight through: the lock rules out anything changing the
    /// checkout in between. `capture_locked` is the normal path and reads its
    /// own.
    async fn capture_with_state(
        &self,
        input: CreateCheckpointInput,
        workspace_path: &Path,
        state: CheckoutState,
    ) -> ArgmaxResult<Checkpoint> {
        let CheckoutState {
            fingerprint,
            untracked_paths,
        } = state;
        let provider_conversation_id = self.session_conversation_for_checkpoint(&input)?;
        let checkpoint = Checkpoint {
            id: Uuid::new_v4().to_string(),
            workspace_id: input.workspace_id,
            session_id: input.session_id,
            label: input.label,
            branch: fingerprint.branch,
            head_sha: fingerprint.head_sha,
            worktree_tree: fingerprint.worktree_tree,
            index_tree: fingerprint.index_tree,
            untracked_paths,
            turn_boundary: input.turn_boundary,
            provider_conversation_id,
            recovery_of: input.recovery_of,
            created_at: now_iso(),
        };
        pin_checkpoint_trees(workspace_path, &checkpoint).await?;
        let connection = self.database.connection();
        persist_checkpoint(&connection, &checkpoint)
    }

    fn session_conversation_for_checkpoint(
        &self,
        input: &CreateCheckpointInput,
    ) -> ArgmaxResult<Option<String>> {
        let Some(session_id) = input.session_id.as_deref() else {
            return Ok(None);
        };
        let connection = self.database.read_connection();
        let session = find_session_by_id(&connection, session_id)?;
        if session.workspace_id != input.workspace_id {
            return Err(ArgmaxError::service(
                "CHECKPOINT_SESSION_WORKSPACE_MISMATCH",
                "The session does not belong to this workspace.",
            ));
        }
        // Provider identity is a durable session property. A renderer-supplied
        // value could identify a different native conversation after a clear.
        Ok(session.provider_conversation_id)
    }

    /// Read what a checkpoint records about the checkout, refusing a checkout
    /// a checkpoint cannot restore. Callers hold the checkout write lock.
    ///
    /// One `git status` decides the work. When it, and the stat of every path
    /// it names, match the last read of this checkout, the last read's trees
    /// are returned without staging anything: see `checkpoints/capture.rs`.
    async fn read_checkout(&self, workspace_path: &Path) -> ArgmaxResult<CheckoutState> {
        let index_path = resolve_index_path(workspace_path).await?;
        // Stat the index before anything copies it: a rewrite after this
        // moves the stat, so it cannot pass for the index read below.
        let index_identity = file_identity(&index_path)?;
        let previous = self.captures.get(workspace_path);
        let known_index_tree = previous
            .as_ref()
            .filter(|record| index_identity.is_some() && record.index_identity == index_identity)
            .map(|record| record.state.fingerprint.index_tree.clone());
        let (status, index_read) = tokio::join!(
            run_git_text(workspace_path, STATUS_ARGS, GIT_TIMEOUT),
            async {
                match known_index_tree {
                    Some(tree) => ArgmaxResult::Ok(tree),
                    None => {
                        let (tree, ()) = tokio::try_join!(
                            index_tree(workspace_path),
                            ensure_no_submodules(workspace_path),
                        )?;
                        Ok(tree)
                    }
                }
            },
        );
        let report = parse_status(&status?)?;
        if report.unmerged {
            return Err(ArgmaxError::service(
                "CHECKPOINT_UNMERGED_INDEX",
                "Checkpoints cannot capture or restore an unresolved merge index.",
            ));
        }
        let index_tree = index_read?;
        let (Some(head_sha), Some(branch)) = (report.head_sha.clone(), report.branch.clone())
        else {
            return Err(ArgmaxError::service(
                "CHECKPOINT_HEAD_UNSUPPORTED",
                "Checkpoints need a commit checked out on a branch.",
            ));
        };
        validate_relative_paths(&report.untracked)?;
        validate_relative_paths(&report.worktree_changes)?;

        let changed = report
            .worktree_changes
            .iter()
            .chain(&report.untracked)
            .cloned()
            .collect::<Vec<_>>();
        let (path_stats, racy) = stat_paths(workspace_path, &changed)?;

        // A rewritten index was written to a tree beside status, so a reuse
        // checks that tree too: it catches an index change status cannot show.
        if let Some(previous) = previous.filter(|record| {
            record.matches(&report, &path_stats)
                && record.state.fingerprint.index_tree == index_tree
        }) {
            let ignore_rule_holds = previous.added_in_index.is_empty()
                || ignored_index_entries(workspace_path, &previous.added_in_index).await?
                    == previous.dropped;
            if ignore_rule_holds {
                let state = previous.state.clone();
                self.captures.put(
                    workspace_path,
                    CaptureRecord {
                        index_identity,
                        ..previous
                    },
                );
                return Ok(state);
            }
        }

        // An untracked file that is gone since status ran has nothing left
        // to stage, and naming it would fail the whole `add`.
        let untracked = report.untracked.iter().collect::<HashSet<_>>();
        let stageable = path_stats
            .iter()
            .filter(|(path, identity)| identity.is_some() || !untracked.contains(path))
            .map(|(path, _)| path.clone())
            .collect::<Vec<_>>();
        let (worktree_tree, dropped) = if stageable.is_empty() && report.added_in_index.is_empty() {
            // Nothing differs from the index, so the worktree is the index.
            (index_tree.clone(), Vec::new())
        } else {
            snapshot_visible_worktree_from_status(
                workspace_path,
                &stageable,
                &report.added_in_index,
            )
            .await?
        };
        let state = CheckoutState {
            fingerprint: CheckoutFingerprint {
                head_sha,
                branch,
                worktree_tree,
                index_tree,
            },
            untracked_paths: report.untracked.clone(),
        };
        let reusable = reusable(&report, racy);
        let StatusReport {
            records,
            added_in_index,
            ..
        } = report;
        self.captures.put(
            workspace_path,
            CaptureRecord {
                records,
                path_stats,
                reusable,
                index_identity,
                added_in_index,
                dropped,
                state: state.clone(),
            },
        );
        Ok(state)
    }

    /// Refuse a rewind while any session is mid-turn in this checkout. A rewind
    /// overwrites the working tree from a snapshot, so it would destroy edits an
    /// agent is making right now. Capturing a checkpoint takes no such risk, and
    /// sharing a checkout between running sessions is the normal case.
    fn ensure_no_active_writers(&self, workspace_path: &Path) -> ArgmaxResult<()> {
        let canonical = std::fs::canonicalize(workspace_path).map_err(|error| {
            ArgmaxError::service(
                "GIT_WORKSPACE_PATH_INVALID",
                format!("could not resolve workspace checkout: {error}"),
            )
        })?;
        let connection = self.database.read_connection();
        let paths = argmax_store::workspaces::checkouts_with_live_turn(&connection)?;
        if paths
            .iter()
            .any(|path| std::fs::canonicalize(path).ok().as_ref() == Some(&canonical))
        {
            return Err(ArgmaxError::service(
                "CHECKPOINT_ACTIVE_WRITERS",
                "Pause every active session using this checkout before rewinding files.",
            ));
        }
        Ok(())
    }
}

async fn git_text<I, S>(workspace_path: &Path, args: I) -> ArgmaxResult<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    Ok(run_git_text(workspace_path, args, GIT_TIMEOUT)
        .await?
        .trim()
        .to_string())
}

async fn ensure_no_submodules(workspace_path: &Path) -> ArgmaxResult<()> {
    let stage = run_git_text(workspace_path, ["ls-files", "--stage", "-z"], GIT_TIMEOUT).await?;
    if stage.split('\0').any(|entry| entry.starts_with("160000 ")) {
        return Err(ArgmaxError::service(
            "CHECKPOINT_SUBMODULE_UNSUPPORTED",
            "Checkpoints do not support checkouts containing submodules.",
        ));
    }
    Ok(())
}

/// Pin both trees in one ref transaction: both refs land or neither does.
async fn pin_checkpoint_trees(workspace_path: &Path, checkpoint: &Checkpoint) -> ArgmaxResult<()> {
    let updates = [
        ("worktree", &checkpoint.worktree_tree),
        ("index", &checkpoint.index_tree),
    ]
    .iter()
    .map(|(kind, tree)| {
        format!(
            "update refs/argmax/checkpoints/{}/{kind} {tree}\n",
            checkpoint.id
        )
    })
    .collect::<String>();
    let mut options = GitExecOptions::default().with_stdin(updates);
    options.timeout = GIT_TIMEOUT;
    run_git_text_with_options(workspace_path, ["update-ref", "--stdin"], options).await?;
    Ok(())
}

async fn tree_changes(
    workspace_path: &Path,
    target_tree: &str,
    current_tree: &str,
) -> ArgmaxResult<(Vec<String>, Vec<String>)> {
    let raw = run_git_text(
        workspace_path,
        [
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            target_tree,
            current_tree,
        ],
        GIT_TIMEOUT,
    )
    .await?;
    let mut changed = Vec::new();
    let mut deleted = Vec::new();
    let mut fields = raw.split('\0').filter(|field| !field.is_empty());
    while let Some(status) = fields.next() {
        let path = fields.next().ok_or_else(|| {
            ArgmaxError::service(
                "CHECKPOINT_DIFF_MALFORMED",
                "git returned a pathless tree diff",
            )
        })?;
        validate_relative_paths(&[path.to_string()])?;
        if status == "A" {
            deleted.push(path.to_string());
        } else {
            changed.push(path.to_string());
        }
    }
    Ok((changed, deleted))
}

async fn materialize_tree(
    workspace_path: &Path,
    target_tree: &str,
    delete_paths: &[String],
) -> ArgmaxResult<()> {
    validate_relative_paths(delete_paths)?;
    let targets = git_text(
        workspace_path,
        ["ls-tree", "-r", "--name-only", "-z", target_tree],
    )
    .await?;
    let target_paths = targets
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(str::to_string)
        .collect::<Vec<_>>();
    validate_relative_paths(&target_paths)?;
    // `matching` reports a directory ignored as a whole as one `dir/` entry.
    // Listing every file of a `node_modules` or `target` outgrows git's stdout
    // cap, and `ls-files --directory` leaves out ignored files whose parent is
    // merely untracked.
    let status = git_text(
        workspace_path,
        [
            "status",
            "--porcelain=v1",
            "--no-renames",
            "--untracked-files=all",
            "--ignored=matching",
            "-z",
        ],
    )
    .await?;
    for entry in status
        .split('\0')
        .filter_map(|entry| entry.strip_prefix("!! "))
    {
        let ignored_path = Path::new(entry);
        if target_paths.iter().chain(delete_paths).any(|path| {
            let affected = Path::new(path);
            ignored_path.starts_with(affected)
                || (affected.starts_with(ignored_path)
                    && (!entry.ends_with('/') || is_occupied(&workspace_path.join(affected))))
        }) {
            return Err(ArgmaxError::service(
                "CHECKPOINT_IGNORED_PATH_CONFLICT",
                format!("Rewind would overwrite ignored content at {}. Move it out of the checkout before restoring.", ignored_path.display()),
            ));
        }
    }
    let scratch = tempdir().map_err(|error| {
        ArgmaxError::service(
            "GIT_TEMP_INDEX_FAILED",
            format!("could not create temp git index: {error}"),
        )
    })?;
    let index = scratch.path().join("index");
    let options = || GitExecOptions::default().with_env("GIT_INDEX_FILE", index.as_os_str());
    run_git_text_with_options(workspace_path, ["read-tree", target_tree], options()).await?;
    for relative in delete_paths {
        let path = workspace_path.join(relative);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.file_type().is_dir() => std::fs::remove_dir(&path),
            Ok(_) => std::fs::remove_file(&path),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => Err(error),
        }
        .map_err(|error| {
            ArgmaxError::service(
                "CHECKPOINT_RESTORE_DELETE_FAILED",
                format!("could not remove {}: {error}", path.display()),
            )
        })?;
    }
    run_git_text_with_options(
        workspace_path,
        ["checkout-index", "--all", "--force"],
        options(),
    )
    .await?;
    Ok(())
}

/// Whether something already stands at `path`, or a file stands where one of
/// its parent directories would go.
fn is_occupied(path: &Path) -> bool {
    !matches!(
        std::fs::symlink_metadata(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound
    )
}

/// Checkpoints stored before the status-based capture read the branch with
/// `symbolic-ref --short`, which writes `heads/foo` when a tag `foo` also
/// exists. Status always writes the full name, so a stored `heads/foo` names
/// the current `foo` only while no branch is literally called `heads/foo`.
async fn same_branch(workspace_path: &Path, stored: &str, current: &str) -> ArgmaxResult<bool> {
    if stored == current {
        return Ok(true);
    }
    if stored.strip_prefix("heads/") != Some(current) {
        return Ok(false);
    }
    let literal = format!("refs/heads/{stored}");
    let refs = run_git_text(
        workspace_path,
        ["for-each-ref", "--format=%(refname)", literal.as_str()],
        GIT_TIMEOUT,
    )
    .await?;
    Ok(!refs.lines().any(|name| name == literal))
}

fn validate_relative_paths(paths: &[String]) -> ArgmaxResult<()> {
    for raw in paths {
        let path = Path::new(raw);
        if path.is_absolute()
            || path.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(ArgmaxError::service(
                "CHECKPOINT_PATH_ESCAPE",
                format!("checkpoint path escapes its checkout: {raw}"),
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use argmax_contracts::sessions::state::SessionState;
    use argmax_store::{
        projects::{persist_project, PersistProjectInput, ProjectSettings},
        sessions::{persist_session, PersistSessionInput},
        workspaces::{persist_workspace, PersistWorkspaceInput},
        Database,
    };

    async fn git(path: &Path, args: &[&str]) {
        run_git_text(path, args, GIT_TIMEOUT)
            .await
            .unwrap_or_else(|error| panic!("git {args:?} failed: {error}"));
    }

    async fn service_with_workspace() -> (tempfile::TempDir, Arc<CheckpointService>) {
        let repo = tempfile::tempdir().expect("temp repo");
        let path = repo.path();
        git(path, &["init", "--initial-branch=main"]).await;
        git(path, &["config", "user.email", "test@example.com"]).await;
        git(path, &["config", "user.name", "Test User"]).await;
        fs::write(path.join("tracked.txt"), "base\n").expect("tracked");
        fs::write(path.join("staged.txt"), "base\n").expect("staged");
        git(path, &["add", "-A"]).await;
        git(path, &["commit", "-m", "base"]).await;

        let database = Arc::new(Database::open_in_memory().expect("database"));
        let connection = database.connection();
        persist_project(
            &connection,
            &PersistProjectInput {
                id: "project".into(),
                name: "project".into(),
                repo_path: path.display().to_string(),
                current_branch: "main".into(),
                default_branch: Some("main".into()),
                settings: ProjectSettings {
                    worktree_location: String::new(),
                    setup_command: String::new(),
                    check_commands: vec![],
                    merge_cleanup: Default::default(),
                },
            },
        )
        .expect("project");
        persist_workspace(
            &connection,
            &PersistWorkspaceInput {
                id: "workspace".into(),
                project_id: "project".into(),
                task_label: "task".into(),
                branch: "main".into(),
                base_ref: "main".into(),
                path: path.display().to_string(),
                state: "created".into(),
                shared_workspace: false,
                kind: "git".into(),
                dirty: false,
                changed_files: 0,
            },
        )
        .expect("workspace");
        drop(connection);
        (repo, CheckpointService::new(database))
    }

    #[tokio::test]
    async fn rewind_restores_staged_unstaged_untracked_and_deleted_files() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join("staged.txt"), "staged checkpoint\n").expect("stage edit");
        git(path, &["add", "staged.txt"]).await;
        fs::write(path.join("tracked.txt"), "unstaged checkpoint\n").expect("unstaged edit");
        fs::write(path.join("new.txt"), "checkpoint untracked\n").expect("untracked");
        let checkpoint = service
            .create_checkpoint(CreateCheckpointInput {
                workspace_id: "workspace".into(),
                session_id: None,
                label: "before".into(),
                turn_boundary: None,
                provider_conversation_id: None,
                recovery_of: None,
            })
            .await
            .expect("checkpoint");
        assert!(checkpoint.untracked_paths.contains(&"new.txt".to_string()));
        assert!(!git_text(
            path,
            [
                "show-ref",
                "--verify",
                &format!("refs/argmax/checkpoints/{}/worktree", checkpoint.id)
            ]
        )
        .await
        .expect("pinned ref")
        .is_empty());

        fs::remove_file(path.join("tracked.txt")).expect("delete tracked");
        fs::write(path.join("staged.txt"), "later\n").expect("later stage");
        git(path, &["add", "staged.txt"]).await;
        fs::remove_file(path.join("new.txt")).expect("delete untracked");
        fs::write(path.join("later.txt"), "later untracked\n").expect("later untracked");
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .expect("preview");
        service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .expect("rewind");
        assert_eq!(
            fs::read_to_string(path.join("tracked.txt")).unwrap(),
            "unstaged checkpoint\n"
        );
        assert_eq!(
            fs::read_to_string(path.join("new.txt")).unwrap(),
            "checkpoint untracked\n"
        );
        assert!(!path.join("later.txt").exists());
        assert!(git_text(path, ["diff", "--cached", "--", "staged.txt"])
            .await
            .expect("staged diff")
            .contains("staged checkpoint"));
    }

    #[tokio::test]
    async fn rewind_preview_includes_index_only_changes() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join("staged.txt"), "checkpoint contents\n").unwrap();
        git(path, &["add", "staged.txt"]).await;
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "staged".into())
            .await
            .unwrap();
        git(path, &["restore", "--staged", "staged.txt"]).await;
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .unwrap();
        assert_eq!(preview.changed_paths, vec!["staged.txt"]);
        assert_eq!(
            preview.current_fingerprint.worktree_tree,
            checkpoint.worktree_tree
        );
        assert_ne!(
            preview.current_fingerprint.index_tree,
            checkpoint.index_tree
        );
    }

    #[tokio::test]
    async fn provider_launch_observes_a_durable_before_turn_checkpoint() {
        use crate::providers::{
            runtime::{BoxFuture, EventCallback, ProviderProcessLauncher, ProviderRuntimeHandle},
            ProviderLaunchInput,
        };
        struct CheckpointObservingLauncher {
            database: Arc<Database>,
            observed: tokio::sync::Notify,
        }
        impl ProviderProcessLauncher for CheckpointObservingLauncher {
            fn launch<'a>(
                &'a self,
                input: ProviderLaunchInput,
                _: EventCallback,
            ) -> BoxFuture<'a, ArgmaxResult<Arc<dyn ProviderRuntimeHandle>>> {
                Box::pin(async move {
                    let rows = list_checkpoints(&self.database.read_connection(), "workspace", 10)?;
                    assert_eq!(rows.len(), 1);
                    assert_eq!(
                        rows[0].session_id.as_deref(),
                        Some(input.session_id.as_str())
                    );
                    assert_eq!(rows[0].label, "Before turn");
                    assert!(!rows[0].worktree_tree.is_empty());
                    self.observed.notify_one();
                    Err(ArgmaxError::service(
                        "TEST_LAUNCH_FINISHED",
                        "Checkpoint observed",
                    ))
                })
            }
        }
        let (_repo, checkpoints) = service_with_workspace().await;
        let launcher = Arc::new(CheckpointObservingLauncher {
            database: Arc::clone(&checkpoints.database),
            observed: tokio::sync::Notify::new(),
        });
        let providers = crate::providers::session_service::ProviderSessionService::builder(
            Arc::clone(&checkpoints.database),
        )
        .launcher(launcher.clone())
        .build();
        providers.set_checkpoint_service(checkpoints);
        providers
            .launch(
                serde_json::from_value(serde_json::json!({
                    "workspaceId": "workspace", "provider": "codex", "prompt": "Test capture order",
                    "modelLabel": "Test", "modelId": "test", "cols": 80, "rows": 24
                }))
                .unwrap(),
            )
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), launcher.observed.notified())
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn rewind_rejects_a_stale_preview() {
        let (repo, service) = service_with_workspace().await;
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "before".into())
            .await
            .expect("checkpoint");
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .expect("preview");
        fs::write(repo.path().join("tracked.txt"), "changed after preview\n").expect("edit");
        let error = service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .expect_err("stale preview");
        assert!(error
            .to_string()
            .contains("changed since this rewind was previewed"));
    }

    #[tokio::test]
    async fn review_hunks_preserve_partial_index_and_expanded_context() {
        use crate::review::git_review::{
            load_diff_at_path, revert_unstaged_hunk, update_hunk_index, ReviewBaseline,
        };
        use crate::workspaces::WorkspaceTargetKind;
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        let original = (1..=40)
            .map(|line| format!("line {line}\n"))
            .collect::<String>();
        fs::write(path.join("tracked.txt"), &original).unwrap();
        git(path, &["add", "tracked.txt"]).await;
        git(path, &["commit", "-m", "numbered lines"]).await;
        let modified = original
            .replace("line 5\n", "edited 5\n")
            .replace("line 25\n", "edited 25\n");
        fs::write(path.join("tracked.txt"), &modified).unwrap();
        let expanded = load_diff_at_path(
            path,
            "workspace",
            Some("tracked.txt"),
            ReviewBaseline::WorkingTree,
            Some(20),
        )
        .await
        .unwrap();
        assert_eq!(
            expanded
                .content
                .lines()
                .filter(|line| line.starts_with("@@"))
                .count(),
            1
        );
        update_hunk_index(
            &service.database,
            WorkspaceTargetKind::Workspace,
            "workspace",
            "tracked.txt",
            &expanded.revision,
            0,
            Some(20),
            true,
        )
        .await
        .unwrap();
        assert!(git_text(path, ["diff", "--", "tracked.txt"])
            .await
            .unwrap()
            .is_empty());
        git(path, &["restore", "--staged", "tracked.txt"]).await;
        fs::write(path.join("tracked.txt"), format!("inserted\n{original}")).unwrap();
        git(path, &["add", "tracked.txt"]).await;
        fs::write(
            path.join("tracked.txt"),
            format!(
                "inserted\n{}",
                original.replace("line 25\n", "unstaged edit\n")
            ),
        )
        .unwrap();
        git(path, &["config", "diff.context", "20"]).await;
        let partial = load_diff_at_path(
            path,
            "workspace",
            Some("tracked.txt"),
            ReviewBaseline::WorkingTree,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            partial
                .content
                .lines()
                .filter(|line| line.starts_with("@@"))
                .count(),
            2
        );
        let mixed_error = update_hunk_index(
            &service.database,
            WorkspaceTargetKind::Workspace,
            "workspace",
            "tracked.txt",
            &partial.revision,
            0,
            None,
            false,
        )
        .await
        .expect_err("combined staged and unstaged patches are not index actions");
        assert!(mixed_error.to_string().contains("both staged and unstaged"));
        revert_unstaged_hunk(
            &service.database,
            "workspace",
            "tracked.txt",
            &partial.revision,
            1,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            fs::read_to_string(path.join("tracked.txt")).unwrap(),
            format!("inserted\n{original}")
        );
        assert!(git_text(path, ["diff", "--cached"])
            .await
            .unwrap()
            .contains("+inserted"));
    }

    #[tokio::test]
    async fn review_rejects_untracked_placeholder_hunks_and_stale_untracked_files() {
        use crate::review::git_review::{
            load_diff_at_path, update_file_index, update_hunk_index, ReviewBaseline,
        };
        use crate::workspaces::WorkspaceTargetKind;
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join("large.bin"), vec![0_u8; 1_049_600]).unwrap();
        let preview = load_diff_at_path(
            path,
            "workspace",
            Some("large.bin"),
            ReviewBaseline::WorkingTree,
            None,
        )
        .await
        .unwrap();
        assert!(update_hunk_index(
            &service.database,
            WorkspaceTargetKind::Workspace,
            "workspace",
            "large.bin",
            &preview.revision,
            0,
            None,
            true
        )
        .await
        .is_err());
        assert!(git_text(path, ["diff", "--cached"])
            .await
            .unwrap()
            .is_empty());
        fs::write(path.join("large.bin"), "new contents").unwrap();
        assert!(update_file_index(
            &service.database,
            WorkspaceTargetKind::Workspace,
            "workspace",
            "large.bin",
            &preview.revision,
            true
        )
        .await
        .is_err());
        let current = load_diff_at_path(
            path,
            "workspace",
            Some("large.bin"),
            ReviewBaseline::WorkingTree,
            None,
        )
        .await
        .unwrap();
        update_file_index(
            &service.database,
            WorkspaceTargetKind::Workspace,
            "workspace",
            "large.bin",
            &current.revision,
            true,
        )
        .await
        .unwrap();
        assert_eq!(
            git_text(path, ["show", ":large.bin"]).await.unwrap(),
            "new contents"
        );
    }

    #[tokio::test]
    async fn review_unstages_both_sides_of_a_rename() {
        use crate::review::git_review::{load_diff_at_path, update_file_index, ReviewBaseline};
        use crate::workspaces::WorkspaceTargetKind;
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        git(path, &["mv", "tracked.txt", "renamed.txt"]).await;
        let preview = load_diff_at_path(
            path,
            "workspace",
            Some("renamed.txt"),
            ReviewBaseline::WorkingTree,
            None,
        )
        .await
        .unwrap();
        update_file_index(
            &service.database,
            WorkspaceTargetKind::Workspace,
            "workspace",
            "renamed.txt",
            &preview.revision,
            false,
        )
        .await
        .unwrap();
        assert!(git_text(path, ["diff", "--cached"])
            .await
            .unwrap()
            .is_empty());
        assert!(path.join("renamed.txt").exists());
    }

    #[tokio::test]
    async fn rewind_preserves_ignored_files_inside_a_directory_collision() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "before".into())
            .await
            .unwrap();
        fs::remove_file(path.join("tracked.txt")).unwrap();
        fs::create_dir(path.join("tracked.txt")).unwrap();
        fs::write(
            path.join("tracked.txt/cache.bin"),
            "irreplaceable ignored content",
        )
        .unwrap();
        fs::write(path.join(".git/info/exclude"), "tracked.txt/cache.bin\n").unwrap();
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .unwrap();
        let error = service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .unwrap_err();
        assert!(error.to_string().contains("ignored content"));
        assert_eq!(
            fs::read_to_string(path.join("tracked.txt/cache.bin")).unwrap(),
            "irreplaceable ignored content"
        );
    }

    /// `node_modules` and `target` hold tens of thousands of files. Listed one
    /// by one they outgrow git's stdout cap, and no turn could be reverted.
    #[tokio::test]
    async fn rewind_works_beside_an_ignored_directory_too_large_to_list() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join(".git/info/exclude"), "deps/\n").unwrap();
        let segment = "d".repeat(240);
        let deep = path.join("deps").join(&segment).join(&segment);
        fs::create_dir_all(&deep).unwrap();
        let name = "f".repeat(200);
        for index in 0..12_500 {
            fs::File::create(deep.join(format!("{name}{index}"))).unwrap();
        }
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "before".into())
            .await
            .unwrap();
        fs::write(path.join("tracked.txt"), "agent edit\n").unwrap();
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .unwrap();
        service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .unwrap();
        assert_eq!(
            fs::read_to_string(path.join("tracked.txt")).unwrap(),
            "base\n"
        );
        assert!(deep.join(format!("{name}0")).exists());
    }

    /// A checkpoint can hold a tracked file under a directory that is ignored as
    /// a whole. Its ignored neighbours are no conflict, but ignored
    /// content now standing at its own path is.
    #[tokio::test]
    async fn rewind_into_an_ignored_directory_only_refuses_an_occupied_path() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join(".git/info/exclude"), "build/\n").unwrap();
        fs::create_dir(path.join("build")).unwrap();
        fs::write(path.join("build/keep.txt"), "checkpoint\n").unwrap();
        git(path, &["add", "--force", "build/keep.txt"]).await;
        git(path, &["commit", "--quiet", "-m", "keep"]).await;
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "before".into())
            .await
            .unwrap();
        git(path, &["rm", "--cached", "--quiet", "build/keep.txt"]).await;
        fs::write(path.join("build/output.o"), "neighbour").unwrap();
        fs::write(path.join("build/keep.txt"), "ignored now\n").unwrap();

        let rewind = || async {
            let preview = service
                .preview_rewind("workspace", &checkpoint.id)
                .await
                .unwrap();
            service
                .rewind_files(RewindFilesInput {
                    workspace_id: "workspace".into(),
                    checkpoint_id: checkpoint.id.clone(),
                    expected_fingerprint: preview.current_fingerprint,
                })
                .await
        };
        let error = rewind().await.unwrap_err();
        assert!(error.to_string().contains("ignored content"), "{error}");
        assert_eq!(
            fs::read_to_string(path.join("build/keep.txt")).unwrap(),
            "ignored now\n"
        );

        fs::remove_file(path.join("build/keep.txt")).unwrap();
        rewind().await.unwrap();
        assert_eq!(
            fs::read_to_string(path.join("build/keep.txt")).unwrap(),
            "checkpoint\n"
        );
        assert_eq!(
            fs::read_to_string(path.join("build/output.o")).unwrap(),
            "neighbour"
        );
    }

    #[tokio::test]
    async fn rewind_restores_a_directory_over_a_later_file() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::create_dir(path.join("node")).unwrap();
        fs::write(path.join("node/file"), "checkpoint child").unwrap();
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "directory".into())
            .await
            .unwrap();
        fs::remove_file(path.join("node/file")).unwrap();
        fs::remove_dir(path.join("node")).unwrap();
        fs::write(path.join("node"), "later file").unwrap();
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .unwrap();
        service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .unwrap();
        assert_eq!(
            fs::read_to_string(path.join("node/file")).unwrap(),
            "checkpoint child"
        );
    }

    #[tokio::test]
    async fn rewind_rejects_a_checkpoint_from_another_head() {
        let (repo, service) = service_with_workspace().await;
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "before".into())
            .await
            .expect("checkpoint");
        fs::write(repo.path().join("tracked.txt"), "new committed head\n").expect("edit");
        git(repo.path(), &["add", "tracked.txt"]).await;
        git(repo.path(), &["commit", "-m", "new head"]).await;
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .expect("preview");
        let error = service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .expect_err("different revision");
        assert!(error.to_string().contains("different HEAD or branch"));
    }

    #[tokio::test]
    async fn rewind_rejects_an_active_session_sharing_the_checkout() {
        let (_repo, service) = service_with_workspace().await;
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "before".into())
            .await
            .expect("checkpoint");
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .expect("preview");
        {
            let connection = service.database.connection();
            persist_session(
                &connection,
                &PersistSessionInput {
                    id: "writer".into(),
                    workspace_id: "workspace".into(),
                    provider: "codex".into(),
                    model_label: "test".into(),
                    model_id: "test".into(),
                    reasoning_effort: None,
                    permission_mode: None,
                    agent_mode: None,
                    prompt: String::new(),
                    state: SessionState::Running,
                },
            )
            .expect("active session");
        }
        let error = service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .expect_err("active writer");
        assert!(error.to_string().contains("Pause every active session"));
    }

    #[tokio::test]
    async fn capture_succeeds_while_another_session_works_in_the_checkout() {
        let (_repo, service) = service_with_workspace().await;
        {
            let connection = service.database.connection();
            for id in ["mine", "peer"] {
                persist_session(
                    &connection,
                    &PersistSessionInput {
                        id: id.into(),
                        workspace_id: "workspace".into(),
                        provider: "codex".into(),
                        model_label: "test".into(),
                        model_id: "test".into(),
                        reasoning_effort: None,
                        permission_mode: None,
                        agent_mode: None,
                        prompt: String::new(),
                        state: SessionState::Running,
                    },
                )
                .expect("session");
            }
        }
        service
            .create_checkpoint(CreateCheckpointInput {
                workspace_id: "workspace".into(),
                session_id: Some("mine".into()),
                label: "Before turn".into(),
                turn_boundary: None,
                provider_conversation_id: None,
                recovery_of: None,
            })
            .await
            .expect("a peer mid-turn in the same checkout does not block a checkpoint");
    }

    /// Push every mtime in the checkout out of the racy window, as a checkout
    /// no one has written to for a while.
    fn backdate(root: &Path) {
        let past = std::time::SystemTime::now() - Duration::from_secs(30);
        let mut pending = vec![root.to_path_buf()];
        while let Some(dir) = pending.pop() {
            for entry in fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.file_name().is_some_and(|name| name == ".git") {
                    continue;
                }
                if path.is_dir() {
                    pending.push(path);
                } else {
                    fs::File::options()
                        .write(true)
                        .open(&path)
                        .unwrap()
                        .set_times(fs::FileTimes::new().set_modified(past))
                        .unwrap();
                }
            }
        }
    }

    /// The checkout state as the pre-status code read it: one `add --all`
    /// over the whole worktree and a git process per field.
    async fn reference_state(path: &Path) -> CheckoutState {
        use crate::git::tree_snapshot::snapshot_visible_worktree;
        let untracked = run_git_text(
            path,
            ["ls-files", "--others", "--exclude-standard", "-z"],
            GIT_TIMEOUT,
        )
        .await
        .unwrap();
        CheckoutState {
            fingerprint: CheckoutFingerprint {
                head_sha: git_text(path, ["rev-parse", "--verify", "HEAD"])
                    .await
                    .unwrap(),
                branch: git_text(path, ["symbolic-ref", "--quiet", "--short", "HEAD"])
                    .await
                    .unwrap(),
                worktree_tree: snapshot_visible_worktree(path).await.unwrap(),
                index_tree: index_tree(path).await.unwrap(),
            },
            untracked_paths: untracked
                .split('\0')
                .filter(|path| !path.is_empty())
                .map(ToOwned::to_owned)
                .collect(),
        }
    }

    /// Mark the last capture so a reused one is recognisable.
    fn tag_last_capture(service: &CheckpointService, path: &Path) {
        let mut record = service.captures.get(path).expect("a capture to tag");
        record.state.fingerprint.worktree_tree = "reused".into();
        service.captures.put(path, record);
    }

    #[tokio::test]
    async fn status_driven_capture_writes_the_reference_trees() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        // HEAD tracks an ignored file, the index holds a force-staged ignored
        // file HEAD lacks, and every kind of worktree change is present.
        fs::write(path.join(".gitignore"), "out/\nbuilt.log\n").unwrap();
        fs::write(path.join("built.log"), "tracked though ignored\n").unwrap();
        git(path, &["add", "--force", ".gitignore", "built.log"]).await;
        git(path, &["commit", "-m", "ignore rules"]).await;
        fs::write(path.join("built.log"), "edited\n").unwrap();
        fs::create_dir(path.join("out")).unwrap();
        fs::write(path.join("out/forced.bin"), "forced\n").unwrap();
        fs::write(path.join("out/artifact.bin"), "ignored\n").unwrap();
        git(path, &["add", "--force", "out/forced.bin"]).await;
        fs::write(path.join("staged.txt"), "staged\n").unwrap();
        git(path, &["add", "staged.txt"]).await;
        fs::write(path.join("staged.txt"), "staged then edited\n").unwrap();
        fs::write(path.join("added.txt"), "added\n").unwrap();
        git(path, &["add", "added.txt"]).await;
        fs::remove_file(path.join("tracked.txt")).unwrap();
        fs::create_dir_all(path.join("new dir/deep")).unwrap();
        fs::write(path.join("new dir/deep/file one.txt"), "untracked\n").unwrap();
        git(path, &["mv", "added.txt", "moved.txt"]).await;

        let expected = reference_state(path).await;
        let mut captured = service.read_checkout(path).await.unwrap();
        captured.untracked_paths.sort();
        let mut expected_untracked = expected.untracked_paths.clone();
        expected_untracked.sort();
        assert_eq!(captured.fingerprint, expected.fingerprint);
        assert_eq!(captured.untracked_paths, expected_untracked);

        // A clean checkout takes the no-staging shortcut and still agrees.
        git(path, &["add", "--all"]).await;
        git(path, &["commit", "-m", "everything"]).await;
        let expected = reference_state(path).await;
        assert_eq!(
            service.read_checkout(path).await.unwrap().fingerprint,
            expected.fingerprint
        );
    }

    #[tokio::test]
    async fn an_unchanged_checkout_reuses_its_last_capture() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join("tracked.txt"), "dirty\n").unwrap();
        fs::write(path.join("untracked.txt"), "new\n").unwrap();
        // A force-staged ignored file makes reuse re-read the ignore rule.
        fs::write(path.join(".git/info/exclude"), "forced.bin\n").unwrap();
        fs::write(path.join("forced.bin"), "forced\n").unwrap();
        git(path, &["add", "--force", "forced.bin"]).await;
        backdate(path);
        service.read_checkout(path).await.unwrap();
        tag_last_capture(&service, path);
        assert_eq!(
            service
                .read_checkout(path)
                .await
                .unwrap()
                .fingerprint
                .worktree_tree,
            "reused"
        );
    }

    // The turn's checkpoint gates the prompt. Reuse brought a second capture
    // from 13 git processes to `status` and `update-ref --stdin`
    // (docs/performance.md#the-checkpoint-gate).
    #[tokio::test]
    async fn a_second_checkpoint_of_an_unchanged_checkout_runs_two_git_processes() {
        use argmax_process::git_exec::spawn_counts::git_spawns;
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join("tracked.txt"), "dirty\n").unwrap();
        fs::write(path.join("untracked.txt"), "new\n").unwrap();
        backdate(path);
        let checkpoint =
            || service.create_recovery_checkpoint("workspace".into(), None, "before turn".into());

        let start = git_spawns(path);
        let first = checkpoint().await.unwrap();
        let after_first = git_spawns(path);
        let second = checkpoint().await.unwrap();
        let second_spawns = git_spawns(path) - after_first;

        assert!(after_first - start > 2, "the first capture reads in full");
        assert!(
            second_spawns <= 2,
            "a reused capture ran {second_spawns} git processes"
        );
        assert_eq!(second.worktree_tree, first.worktree_tree);
        assert_eq!(second.index_tree, first.index_tree);
    }

    #[tokio::test]
    async fn a_file_written_just_now_is_never_reused() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join("tracked.txt"), "dirty\n").unwrap();
        service.read_checkout(path).await.unwrap();
        tag_last_capture(&service, path);
        assert_ne!(
            service
                .read_checkout(path)
                .await
                .unwrap()
                .fingerprint
                .worktree_tree,
            "reused"
        );
    }

    #[tokio::test]
    async fn any_change_that_moves_a_tree_forces_a_fresh_capture() {
        type Change = fn(&Path) -> Vec<Vec<&'static str>>;
        let changes: [(&str, Change); 5] = [
            ("a new commit", |path| {
                fs::write(path.join("staged.txt"), "committed\n").unwrap();
                vec![vec!["add", "staged.txt"], vec!["commit", "-m", "next"]]
            }),
            ("a staged edit", |_| vec![vec!["add", "tracked.txt"]]),
            ("a tracked file edited again at the same size", |path| {
                fs::write(path.join("tracked.txt"), "DIRTY\n").unwrap();
                vec![]
            }),
            ("a clean tracked file edited", |path| {
                fs::write(path.join("staged.txt"), "edited\n").unwrap();
                vec![]
            }),
            ("a new untracked file", |path| {
                fs::write(path.join("brand new.txt"), "new\n").unwrap();
                vec![]
            }),
        ];
        for (name, change) in changes {
            let (repo, service) = service_with_workspace().await;
            let path = repo.path();
            fs::write(path.join("tracked.txt"), "dirty\n").unwrap();
            backdate(path);
            service.read_checkout(path).await.unwrap();
            tag_last_capture(&service, path);
            for args in change(path) {
                git(path, &args).await;
            }
            let captured = service.read_checkout(path).await.unwrap();
            assert_ne!(captured.fingerprint.worktree_tree, "reused", "{name}");
            assert_eq!(
                captured.fingerprint,
                reference_state(path).await.fingerprint,
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn a_checkpoint_pins_both_trees_in_one_transaction() {
        let (repo, service) = service_with_workspace().await;
        fs::write(repo.path().join("tracked.txt"), "dirty\n").unwrap();
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "pinned".into())
            .await
            .unwrap();
        for (kind, tree) in [
            ("worktree", &checkpoint.worktree_tree),
            ("index", &checkpoint.index_tree),
        ] {
            let reference = format!("refs/argmax/checkpoints/{}/{kind}", checkpoint.id);
            assert_eq!(
                &git_text(repo.path(), ["rev-parse", "--verify", reference.as_str()])
                    .await
                    .unwrap(),
                tree
            );
        }
    }

    /// An untracked file deleted after status named it would fail the
    /// narrowed `add`. The capture stages the whole worktree instead.
    #[tokio::test]
    async fn a_file_that_vanishes_before_add_still_captures() {
        use crate::git::tree_snapshot::snapshot_visible_worktree;
        let (repo, _service) = service_with_workspace().await;
        let path = repo.path();
        fs::write(path.join("tracked.txt"), "dirty\n").unwrap();
        let named = ["tracked.txt".to_string(), "vanished.txt".to_string()];
        let (tree, dropped) = snapshot_visible_worktree_from_status(path, &named, &[])
            .await
            .expect("the full add covers a vanished path");
        assert!(dropped.is_empty());
        assert_eq!(tree, snapshot_visible_worktree(path).await.unwrap());
    }

    #[tokio::test]
    async fn a_tracked_directory_replaced_by_a_symlink_still_captures() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::create_dir(path.join("dir")).unwrap();
        fs::write(path.join("dir/a"), "a\n").unwrap();
        git(path, &["add", "dir/a"]).await;
        git(path, &["commit", "-m", "dir"]).await;
        fs::create_dir(path.join("elsewhere")).unwrap();
        fs::write(path.join("elsewhere/a"), "elsewhere\n").unwrap();
        fs::remove_dir_all(path.join("dir")).unwrap();
        std::os::unix::fs::symlink("elsewhere", path.join("dir")).unwrap();
        assert_eq!(
            service.read_checkout(path).await.unwrap().fingerprint,
            reference_state(path).await.fingerprint
        );
    }

    #[tokio::test]
    async fn a_tracked_directory_replaced_by_a_file_still_captures() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        fs::create_dir(path.join("dir")).unwrap();
        fs::write(path.join("dir/a"), "a\n").unwrap();
        git(path, &["add", "dir/a"]).await;
        git(path, &["commit", "-m", "dir"]).await;
        fs::remove_dir_all(path.join("dir")).unwrap();
        fs::write(path.join("dir"), "now a file\n").unwrap();
        assert_eq!(
            service.read_checkout(path).await.unwrap().fingerprint,
            reference_state(path).await.fingerprint
        );
    }

    /// Status reports an embedded repository as one `nested/` record, which a
    /// commit inside it does not change, so its capture is never reused.
    #[tokio::test]
    async fn an_embedded_repository_is_never_reused() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        let nested = path.join("nested");
        fs::create_dir(&nested).unwrap();
        git(&nested, &["init", "--initial-branch=main"]).await;
        git(&nested, &["config", "user.email", "test@example.com"]).await;
        git(&nested, &["config", "user.name", "Test User"]).await;
        fs::write(nested.join("inner.txt"), "one\n").unwrap();
        git(&nested, &["add", "inner.txt"]).await;
        git(&nested, &["commit", "-m", "one"]).await;
        backdate(path);
        service.read_checkout(path).await.unwrap();
        tag_last_capture(&service, path);
        fs::write(nested.join("inner.txt"), "two\n").unwrap();
        git(&nested, &["commit", "-am", "two"]).await;
        let captured = service.read_checkout(path).await.unwrap();
        assert_ne!(captured.fingerprint.worktree_tree, "reused");
        assert_eq!(
            captured.fingerprint,
            reference_state(path).await.fingerprint
        );
    }

    #[tokio::test]
    async fn a_branch_stored_with_a_heads_prefix_is_the_same_branch() {
        let (repo, _service) = service_with_workspace().await;
        let path = repo.path();
        git(path, &["branch", "foo"]).await;
        git(path, &["tag", "foo"]).await;
        assert!(same_branch(path, "heads/foo", "foo").await.unwrap());
        assert!(same_branch(path, "foo", "foo").await.unwrap());
        assert!(!same_branch(path, "heads/foo", "bar").await.unwrap());
        assert!(!same_branch(path, "foo", "heads/foo").await.unwrap());
    }

    #[tokio::test]
    async fn rewind_rejects_a_checkpoint_from_a_branch_literally_prefixed_heads() {
        let (repo, service) = service_with_workspace().await;
        let path = repo.path();
        git(path, &["branch", "foo"]).await;
        git(path, &["checkout", "-b", "heads/foo"]).await;
        fs::write(path.join("tracked.txt"), "on heads/foo\n").expect("edit");
        let checkpoint = service
            .create_recovery_checkpoint("workspace".into(), None, "before".into())
            .await
            .expect("checkpoint");
        assert_eq!(checkpoint.branch, "heads/foo");
        git(path, &["checkout", "-f", "foo"]).await;
        let preview = service
            .preview_rewind("workspace", &checkpoint.id)
            .await
            .expect("preview");
        let error = service
            .rewind_files(RewindFilesInput {
                workspace_id: "workspace".into(),
                checkpoint_id: checkpoint.id,
                expected_fingerprint: preview.current_fingerprint,
            })
            .await
            .expect_err("different branch");
        assert!(error.to_string().contains("different HEAD or branch"));
    }

    #[test]
    fn rejects_paths_escaping_a_checkout() {
        let error = validate_relative_paths(&["../outside".to_string()]).expect_err("escape");
        assert!(error.to_string().contains("escapes its checkout"));
    }
}
