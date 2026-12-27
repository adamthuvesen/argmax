// GitHub PR status subsystem: `service.rs` performs live `gh pr view` reads
// and persistence; `poller.rs` refreshes open PR rows and publishes deltas.

pub(crate) mod hooks;
pub mod poller;
pub mod service;
pub mod watch;

#[cfg(test)]
mod tests {
    use argmax_store::Database;
    use std::sync::{Arc, LazyLock};
    use tempfile::TempDir;

    pub(super) fn open_db() -> (TempDir, Arc<Database>) {
        // Migrate once. Closing the last connection checkpoints the WAL before
        // we snapshot the file. Only immutable bytes are shared across tests.
        static SEED: LazyLock<Vec<u8>> = LazyLock::new(|| {
            let dir = TempDir::new().unwrap();
            let path = dir.path().join("argmax.sqlite");
            drop(Database::open(&path).unwrap());
            assert!(!dir.path().join("argmax.sqlite-wal").try_exists().unwrap());
            std::fs::read(path).unwrap()
        });

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("argmax.sqlite");
        std::fs::write(&path, &*SEED).unwrap();
        (dir, Arc::new(Database::open(path).unwrap()))
    }
}
