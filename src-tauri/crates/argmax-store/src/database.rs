use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OpenFlags};
use tokio::task::AbortHandle;

use argmax_contracts::error::{ArgmaxError, ArgmaxResult};

use super::migrations::run_migrations;
use crate::sync::LockOrRecover;

pub const PRUNE_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
/// How long the first prune waits after the database opens. Pruning a day of
/// expired rows is a write against a table that is mostly blobs, so it costs
/// hundreds of milliseconds to seconds on a large database — time the boot path
/// used to pay inline, before the window existed. Nothing reads the result, so
/// it waits until startup's own writes (session and archive recovery) are done.
pub const PRUNE_STARTUP_DELAY: Duration = Duration::from_secs(30);
/// Raw provider output runs to roughly 160 MB a day, and nothing that has to
/// survive reads it: chat history comes from `events`. What does read it — the
/// raw transcript fallback, the debug tail, and the legacy Cursor resume-id
/// lookup for sessions with no stored conversation id — only matters for
/// recent turns.
const RAW_OUTPUT_RETENTION_DAYS: i64 = 3;

/// Maximum read-only connections that may be checked out at once. Reads are
/// short and the pool only has to cover the handlers that can overlap — the
/// webview, the remote bridge, and a background sweep — so a small cap beats a
/// large one: every extra connection is its own page cache and concurrent scans
/// compete for the same disk bandwidth.
const MAX_CONCURRENT_READERS: usize = 4;

/// Read-only connections onto the same WAL database.
///
/// One `Mutex<Connection>` for the whole app serialized readers behind writers
/// even though WAL exists precisely so they don't have to. Readers are opened
/// `SQLITE_OPEN_READ_ONLY`, which makes the split enforceable rather than
/// conventional: routing a write through the read path fails loudly instead of
/// silently taking the wrong lock.
struct ReaderPool {
    path: PathBuf,
    state: Mutex<ReaderPoolState>,
    available: Condvar,
}

#[derive(Default)]
struct ReaderPoolState {
    idle: Vec<Connection>,
    active: usize,
    peak_active: usize,
    opened: u64,
    open_failures: u64,
    wait_count: u64,
    total_wait: Duration,
    longest_wait: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReaderPoolStats {
    pub max_concurrent: usize,
    pub active: usize,
    pub idle: usize,
    pub peak_active: usize,
    pub opened: u64,
    pub open_failures: u64,
    pub wait_count: u64,
    pub total_wait: Duration,
    pub longest_wait: Duration,
}

impl ReaderPool {
    fn acquire(&self) -> Option<Connection> {
        let mut state = self.state.lock_or_recover("reader pool");
        let wait_started = if state.active >= MAX_CONCURRENT_READERS {
            state.wait_count += 1;
            Some(Instant::now())
        } else {
            None
        };
        while state.active >= MAX_CONCURRENT_READERS {
            state = self
                .available
                .wait(state)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        if let Some(started) = wait_started {
            let elapsed = started.elapsed();
            state.total_wait += elapsed;
            state.longest_wait = state.longest_wait.max(elapsed);
        }
        state.active += 1;
        state.peak_active = state.peak_active.max(state.active);
        state.idle.pop()
    }

    fn opened(&self) {
        self.state.lock_or_recover("reader pool").opened += 1;
    }

    fn open_failed(&self) {
        self.state.lock_or_recover("reader pool").open_failures += 1;
        self.release(None);
    }

    fn release(&self, connection: Option<Connection>) {
        let mut state = self.state.lock_or_recover("reader pool");
        state.active = state
            .active
            .checked_sub(1)
            .expect("reader released without an active lease");
        if let Some(connection) = connection {
            state.idle.push(connection);
        }
        drop(state);
        self.available.notify_one();
    }

    fn stats(&self) -> ReaderPoolStats {
        let state = self.state.lock_or_recover("reader pool");
        ReaderPoolStats {
            max_concurrent: MAX_CONCURRENT_READERS,
            active: state.active,
            idle: state.idle.len(),
            peak_active: state.peak_active,
            opened: state.opened,
            open_failures: state.open_failures,
            wait_count: state.wait_count,
            total_wait: state.total_wait,
            longest_wait: state.longest_wait,
        }
    }
}

/// A borrowed read connection. Derefs to `Connection`, so read call sites take
/// `&connection` exactly as they did behind the writer guard.
///
/// Variants stay private: `ReaderPool` is an implementation detail, and a
/// public enum would leak it through `private_interfaces`.
pub struct ReadGuard<'a> {
    inner: ReadGuardInner<'a>,
}

enum ReadGuardInner<'a> {
    /// A pooled reader, returned to the pool on drop.
    Pooled {
        pool: &'a ReaderPool,
        connection: Option<Connection>,
    },
    /// The writer connection — used for in-memory databases (a second handle
    /// would open a different database) and whenever opening a reader fails.
    Writer(MutexGuard<'a, Connection>),
}

impl Deref for ReadGuard<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        match &self.inner {
            // `None` is only reachable after `Drop` has taken the connection,
            // and the guard is gone by then.
            ReadGuardInner::Pooled { connection, .. } => connection
                .as_ref()
                .expect("reader taken while still borrowed"),
            ReadGuardInner::Writer(guard) => guard,
        }
    }
}

impl Drop for ReadGuard<'_> {
    fn drop(&mut self) {
        let ReadGuardInner::Pooled { pool, connection } = &mut self.inner else {
            return;
        };
        let Some(connection) = connection.take() else {
            return;
        };
        pool.release(Some(connection));
    }
}

pub struct Database {
    connection: Arc<Mutex<Connection>>,
    /// `None` for in-memory databases, which cannot be reopened by path.
    readers: Option<ReaderPool>,
    prune_tasks: Mutex<Vec<AbortHandle>>,
}

// Run the real migration chain once per test binary. Only the pristine schema
// is shared. Each caller gets its own writable database and still goes through
// normal connection setup, migration checksums, head checks and recovery.
#[cfg(any(test, feature = "test-support"))]
fn seed_test_database(mut connection: Connection) -> ArgmaxResult<Connection> {
    use rusqlite::backup::{Backup, StepResult};
    use std::sync::LazyLock;

    static SCHEMA: LazyLock<ArgmaxResult<Mutex<Connection>>> = LazyLock::new(|| {
        let mut schema = Connection::open_in_memory().map_err(sqlite_error)?;
        configure_connection(&schema)?;
        run_migrations(&mut schema)?;
        Ok(Mutex::new(schema))
    });

    let schema = SCHEMA
        .as_ref()
        .map_err(Clone::clone)?
        .lock_or_recover("test schema");
    let result = Backup::new(&schema, &mut connection)
        .and_then(|backup| backup.step(-1))
        .map_err(sqlite_error)?;
    if !matches!(result, StepResult::Done) {
        return Err(ArgmaxError::service(
            "SQLITE",
            "incomplete test database copy",
        ));
    }
    Ok(connection)
}

impl Database {
    pub fn open(path: impl AsRef<Path>) -> ArgmaxResult<Self> {
        let path = path.as_ref().to_path_buf();
        let connection = Connection::open(&path).map_err(sqlite_error)?;
        Self::from_connection(connection, Some(path))
    }

    pub fn open_in_memory() -> ArgmaxResult<Self> {
        let connection = Connection::open_in_memory().map_err(sqlite_error)?;
        #[cfg(any(test, feature = "test-support"))]
        let connection = seed_test_database(connection)?;
        Self::from_connection(connection, None)
    }

    fn from_connection(mut connection: Connection, path: Option<PathBuf>) -> ArgmaxResult<Self> {
        configure_connection(&connection)?;
        run_migrations(&mut connection)?;
        super::project_overviews::recover_interrupted(&connection)?;
        super::projects::migrate_default_worktree_locations(&connection, &crate::worktree_root()?)?;

        let connection = Arc::new(Mutex::new(connection));
        // Migrations have run by now, so a reader opened here sees the head
        // schema. Readers are opened lazily; this only records where from.
        let readers = path.map(|path| ReaderPool {
            path,
            state: Mutex::new(ReaderPoolState::default()),
            available: Condvar::new(),
        });

        Ok(Self {
            connection,
            readers,
            prune_tasks: Mutex::new(Vec::new()),
        })
    }

    pub fn connection(&self) -> MutexGuard<'_, Connection> {
        // SQLite holds no in-memory invariants that survive panic, so a
        // poisoned guard is recoverable. Panicking here would turn one
        // bad row anywhere in the app into a permanent IPC outage that
        // only restart can clear.
        self.connection.lock_or_recover("database connection")
    }

    /// A connection for a read-only query.
    ///
    /// WAL lets readers run concurrently with the writer, so read handlers that
    /// take this never queue behind an in-flight write — and a long write (or a
    /// `VACUUM`) no longer stalls every reader in the app.
    pub fn read_connection(&self) -> ReadGuard<'_> {
        let Some(pool) = self.readers.as_ref() else {
            return ReadGuard {
                inner: ReadGuardInner::Writer(self.connection()),
            };
        };
        let pooled = pool.acquire();
        let connection = match pooled {
            Some(connection) => connection,
            None => match open_reader(&pool.path) {
                Ok(connection) => {
                    pool.opened();
                    connection
                }
                // Degrade to the writer rather than fail the read: a reader
                // that cannot open is a resource problem, not a data problem.
                Err(error) => {
                    pool.open_failed();
                    tracing::warn!(?error, "could not open a read connection; using the writer");
                    return ReadGuard {
                        inner: ReadGuardInner::Writer(self.connection()),
                    };
                }
            },
        };
        ReadGuard {
            inner: ReadGuardInner::Pooled {
                pool,
                connection: Some(connection),
            },
        }
    }

    /// Readers currently parked in the pool. Test-only visibility into reuse.
    #[cfg(test)]
    pub fn idle_reader_count(&self) -> usize {
        self.readers
            .as_ref()
            .map(|pool| pool.state.lock_or_recover("reader pool").idle.len())
            .unwrap_or(0)
    }

    pub fn reader_pool_stats(&self) -> Option<ReaderPoolStats> {
        self.readers.as_ref().map(ReaderPool::stats)
    }

    /// The daily raw-output prune. The app spawns it and hands the abort handle
    /// to [`Self::track_prune_task`]: the store owns no runtime of its own.
    pub fn raw_output_prune_loop(&self) -> impl std::future::Future<Output = ()> + Send + 'static {
        let prune_connection = Arc::clone(&self.connection);
        async move {
            let mut interval = tokio::time::interval_at(
                tokio::time::Instant::now() + PRUNE_STARTUP_DELAY,
                PRUNE_INTERVAL,
            );
            loop {
                interval.tick().await;
                // Recover from a poisoned lock the same way `connection()`
                // does instead of breaking the loop — otherwise a single
                // panic elsewhere would permanently stop pruning and let
                // raw_outputs grow without bound.
                let connection = prune_connection.lock_or_recover("raw output prune");
                if let Err(error) = prune_old_raw_outputs(&connection) {
                    tracing::warn!(error = ?error, "raw output prune failed");
                }
            }
        }
    }

    pub fn track_prune_task(&self, task: AbortHandle) {
        self.prune_tasks.lock_or_recover("prune tasks").push(task);
    }

    pub fn dispose(&self) {
        let mut tasks = self.prune_tasks.lock_or_recover("prune tasks");
        for task in tasks.drain(..) {
            task.abort();
        }
    }

    pub fn prune_task_count(&self) -> usize {
        self.prune_tasks.lock_or_recover("prune tasks").len()
    }
}

impl Drop for Database {
    fn drop(&mut self) {
        self.dispose();
    }
}

/// Open one read-only connection. `journal_mode` is a property of the database
/// file, not the connection, so a reader inherits WAL without setting it — and
/// could not set it anyway without write access.
fn open_reader(path: &Path) -> ArgmaxResult<Connection> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| sqlite_error_with("SQLITE_OPEN_READER", error))?;
    let _: i64 = connection
        .query_row("PRAGMA busy_timeout = 5000", [], |row| row.get(0))
        .map_err(|error| sqlite_error_with("SQLITE_PRAGMA_BUSY_TIMEOUT", error))?;
    Ok(connection)
}

pub fn configure_connection(connection: &Connection) -> ArgmaxResult<()> {
    let _: String = connection
        .query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))
        .map_err(|error| sqlite_error_with("SQLITE_PRAGMA_JOURNAL", error))?;
    connection
        .execute("PRAGMA synchronous = NORMAL", [])
        .map_err(|error| sqlite_error_with("SQLITE_PRAGMA_SYNCHRONOUS", error))?;
    connection
        .execute("PRAGMA foreign_keys = ON", [])
        .map_err(|error| sqlite_error_with("SQLITE_PRAGMA_FOREIGN_KEYS", error))?;
    let _: i64 = connection
        .query_row("PRAGMA busy_timeout = 5000", [], |row| row.get(0))
        .map_err(|error| sqlite_error_with("SQLITE_PRAGMA_BUSY_TIMEOUT", error))?;
    let _: i64 = connection
        .query_row("PRAGMA wal_autocheckpoint = 1000", [], |row| row.get(0))
        .map_err(|error| sqlite_error_with("SQLITE_PRAGMA_WAL_AUTOCHECKPOINT", error))?;
    // Without a limit the WAL file keeps the size of its largest burst for
    // good: a live profile was found carrying a 4.2 GB WAL beside a 4.3 GB
    // database. Truncating it to 64 MB when the log restarts gives the space
    // back and keeps recovery at launch short.
    let _: i64 = connection
        .query_row(
            &format!("PRAGMA journal_size_limit = {WAL_SIZE_LIMIT_BYTES}"),
            [],
            |row| row.get(0),
        )
        .map_err(|error| sqlite_error_with("SQLITE_PRAGMA_JOURNAL_SIZE_LIMIT", error))?;
    Ok(())
}

/// What the WAL file is truncated to once a checkpoint lets the log restart.
pub const WAL_SIZE_LIMIT_BYTES: i64 = 64 * 1024 * 1024;

pub fn prune_old_raw_outputs(connection: &Connection) -> ArgmaxResult<usize> {
    connection
        .execute(
            "DELETE FROM raw_outputs
             WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)",
            [format!("-{RAW_OUTPUT_RETENTION_DAYS} days")],
        )
        .map_err(sqlite_error)
}

pub async fn vacuum_database(database: Arc<Database>) -> ArgmaxResult<()> {
    tokio::task::spawn_blocking(move || {
        let connection = database.connection();
        connection.execute("VACUUM", []).map_err(sqlite_error)?;
        Ok(())
    })
    .await
    .map_err(|error| ArgmaxError::service("VACUUM_JOIN", error.to_string()))?
}

fn sqlite_error(error: rusqlite::Error) -> ArgmaxError {
    sqlite_error_with("SQLITE", error)
}

fn sqlite_error_with(code: &str, error: rusqlite::Error) -> ArgmaxError {
    ArgmaxError::service(code, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::migrations::MIGRATIONS;
    use std::time::Instant;

    /// The whole point of the reader pool: WAL lets a read run while a write is
    /// open, and a single shared `Mutex<Connection>` threw that away. Without
    /// the pool this read waits out the writer — which is how a `VACUUM` or a
    /// slow transaction froze every panel in the app at once.
    #[test]
    fn a_read_does_not_wait_for_an_open_write_transaction() {
        let directory = tempfile::tempdir().expect("temp dir");
        let path = directory.path().join("concurrency.sqlite");
        let database = Arc::new(Database::open(&path).expect("open db"));
        // A table of our own keeps the test about locking rather than about
        // whichever columns the real schema currently requires.
        database
            .connection()
            .execute_batch("CREATE TABLE lock_probe (id INTEGER PRIMARY KEY);")
            .expect("probe table");

        let write_held = Duration::from_millis(400);
        let writer = {
            let database = Arc::clone(&database);
            std::thread::spawn(move || {
                let mut connection = database.connection();
                let transaction = connection.transaction().expect("begin");
                transaction
                    .execute("INSERT INTO lock_probe (id) VALUES (1)", [])
                    .expect("insert");
                std::thread::sleep(write_held);
                transaction.commit().expect("commit");
            })
        };

        // Let the writer take the lock before timing the read.
        std::thread::sleep(Duration::from_millis(50));
        let started = Instant::now();
        let count: i64 = database
            .read_connection()
            .query_row("SELECT COUNT(*) FROM lock_probe", [], |row| row.get(0))
            .expect("read during write");
        let read_took = started.elapsed();
        writer.join().expect("writer thread");

        // The uncommitted row is invisible to the reader, which is correct:
        // the read saw the last committed snapshot rather than blocking for one.
        assert_eq!(count, 0);
        assert!(
            read_took < write_held / 2,
            "read waited {read_took:?} for a {write_held:?} write; it is queued behind the writer"
        );
    }

    #[test]
    fn readers_are_returned_to_the_pool_and_reused() {
        let directory = tempfile::tempdir().expect("temp dir");
        let path = directory.path().join("pool.sqlite");
        let database = Database::open(&path).expect("open db");
        assert_eq!(database.idle_reader_count(), 0);

        {
            let _first = database.read_connection();
            assert_eq!(
                database.idle_reader_count(),
                0,
                "in-flight reader is not idle"
            );
        }
        assert_eq!(database.idle_reader_count(), 1, "reader returns on drop");

        {
            let _reused = database.read_connection();
            assert_eq!(
                database.idle_reader_count(),
                0,
                "the parked reader is reused"
            );
        }
        assert_eq!(database.idle_reader_count(), 1);
    }

    #[test]
    fn reader_concurrency_is_bounded_and_waits_are_measured() {
        let directory = tempfile::tempdir().expect("temp dir");
        let path = directory.path().join("bounded-pool.sqlite");
        let database = Arc::new(Database::open(&path).expect("open db"));
        let mut readers = (0..MAX_CONCURRENT_READERS)
            .map(|_| database.read_connection())
            .collect::<Vec<_>>();

        let saturated = database.reader_pool_stats().expect("reader stats");
        assert_eq!(saturated.active, MAX_CONCURRENT_READERS);
        assert_eq!(saturated.peak_active, MAX_CONCURRENT_READERS);
        assert_eq!(saturated.opened, MAX_CONCURRENT_READERS as u64);

        let (acquired_tx, acquired_rx) = std::sync::mpsc::channel();
        let waiting_database = Arc::clone(&database);
        let waiter = std::thread::spawn(move || {
            let _reader = waiting_database.read_connection();
            acquired_tx.send(()).expect("report acquired reader");
        });

        let wait_deadline = Instant::now() + Duration::from_secs(1);
        while database
            .reader_pool_stats()
            .expect("reader stats")
            .wait_count
            == 0
        {
            assert!(Instant::now() < wait_deadline, "fifth reader never waited");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(
            acquired_rx.try_recv().is_err(),
            "fifth reader acquired before a lease was released"
        );

        drop(readers.pop());
        acquired_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("fifth reader acquires after release");
        waiter.join().expect("reader waiter");

        let measured = database.reader_pool_stats().expect("reader stats");
        assert_eq!(measured.wait_count, 1);
        assert!(measured.total_wait > Duration::ZERO);
        assert!(measured.longest_wait > Duration::ZERO);
        assert_eq!(measured.peak_active, MAX_CONCURRENT_READERS);

        drop(readers);
        let idle = database.reader_pool_stats().expect("reader stats");
        assert_eq!(idle.active, 0);
        assert_eq!(idle.idle, MAX_CONCURRENT_READERS);
    }

    /// Read-only opens make the read/write split enforceable instead of a
    /// convention someone can quietly break.
    #[test]
    fn a_write_through_the_read_path_fails_loudly() {
        let directory = tempfile::tempdir().expect("temp dir");
        let path = directory.path().join("readonly.sqlite");
        let database = Database::open(&path).expect("open db");

        let error = database
            .read_connection()
            .execute("DELETE FROM projects", [])
            .expect_err("a write on the read path must fail");

        assert!(
            error.to_string().contains("readonly"),
            "expected a read-only rejection, got: {error}"
        );
    }

    /// In-memory databases cannot be reopened by path, so the pool is absent
    /// and reads fall back to the writer connection. Tests rely on this.
    #[test]
    fn an_in_memory_database_reads_through_the_writer() {
        let database = Database::open_in_memory().expect("open db");
        assert!(
            matches!(database.read_connection().inner, ReadGuardInner::Writer(_)),
            "in-memory reads must use the writer connection"
        );
    }

    #[test]
    fn in_memory_fixtures_do_not_share_writes() {
        let first = Database::open_in_memory().expect("first db");
        first
            .connection()
            .execute_batch("CREATE TABLE isolation_probe (id INTEGER);")
            .expect("create probe");
        let second = Database::open_in_memory().expect("second db");
        second
            .connection()
            .execute_batch("CREATE TABLE isolation_probe (id INTEGER);")
            .expect("independent schema");
    }

    #[test]
    fn open_in_memory_configures_and_migrates() {
        let database = Database::open_in_memory().expect("open db");
        let connection = database.connection();

        let foreign_keys: i64 = connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("foreign keys pragma");
        let synchronous: i64 = connection
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .expect("synchronous pragma");
        let journal_size_limit: i64 = connection
            .query_row("PRAGMA journal_size_limit", [], |row| row.get(0))
            .expect("journal size limit pragma");
        assert_eq!(journal_size_limit, WAL_SIZE_LIMIT_BYTES);
        let migration_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .expect("migration count");

        assert_eq!(foreign_keys, 1);
        assert_eq!(synchronous, 1);
        assert_eq!(migration_count, MIGRATIONS.len() as i64);
    }

    #[test]
    fn prune_removes_raw_outputs_older_than_retention() {
        let database = Database::open_in_memory().expect("open db");
        let connection = database.connection();
        seed_minimal_session(&connection);

        connection
            .execute(
                "INSERT INTO raw_outputs (id, session_id, stream, content, created_at) VALUES ('old', 's1', 'stdout', 'old', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 days'))",
                [],
            )
            .expect("insert old");
        connection
            .execute(
                "INSERT INTO raw_outputs (id, session_id, stream, content, created_at) VALUES ('fresh', 's1', 'stdout', 'fresh', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days'))",
                [],
            )
            .expect("insert fresh");

        let deleted = prune_old_raw_outputs(&connection).expect("prune");
        let remaining: Vec<String> = connection
            .prepare("SELECT id FROM raw_outputs ORDER BY id")
            .expect("prepare remaining")
            .query_map([], |row| row.get(0))
            .expect("query remaining")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect remaining");

        assert_eq!(deleted, 1);
        assert_eq!(remaining, vec!["fresh"]);
    }

    #[tokio::test]
    async fn drop_aborts_prune_joinset() {
        let database = Database::open_in_memory().expect("open db");
        database.track_prune_task(tokio::spawn(database.raw_output_prune_loop()).abort_handle());
        let task_count = database.prune_tasks.lock().expect("tasks").len();
        assert_eq!(task_count, 1);
        database.dispose();
        assert_eq!(database.prune_tasks.lock().expect("tasks").len(), 0);
    }

    fn seed_minimal_session(connection: &Connection) {
        let timestamp = "2026-05-24T10:00:00.000Z";
        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, current_branch, worktree_location, created_at, updated_at) VALUES ('p1', 'p1', '/tmp/p1', 'main', '~/.argmax', ?, ?)",
                (timestamp, timestamp),
            )
            .expect("insert project");
        connection
            .execute(
                "INSERT INTO workspaces (id, project_id, task_label, branch, base_ref, path, state, last_activity_at, created_at, updated_at) VALUES ('w1', 'p1', 'task', 'branch', 'main', '/tmp/w1', 'running', ?, ?, ?)",
                (timestamp, timestamp, timestamp),
            )
            .expect("insert workspace");
        connection
            .execute(
                "INSERT INTO sessions (id, workspace_id, provider, model_label, prompt, state, attention, started_at, last_activity_at) VALUES ('s1', 'w1', 'claude', 'Sonnet', 'hello', 'running', 'normal', ?, ?)",
                (timestamp, timestamp),
            )
            .expect("insert session");
    }
}
