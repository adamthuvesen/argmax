//! The journal of remote mutations, keyed by client and operation id. Replays
//! return the recorded outcome. See docs/remote.md.

use rusqlite::{Connection, OptionalExtension};

use super::sqlite_error;
use argmax_contracts::error::ArgmaxResult;

/// Records a new operation. `false` means the identity was already journaled.
pub fn admit_operation(
    connection: &Connection,
    client_id: &str,
    operation_id: &str,
    request_digest: &str,
    run_id: &str,
) -> ArgmaxResult<bool> {
    let inserted = connection
        .execute(
            "INSERT OR IGNORE INTO remote_operations
         (client_id, operation_id, request_digest, run_id, created_at)
         VALUES (?1, ?2, ?3, ?4, datetime('now'))",
            (client_id, operation_id, request_digest, run_id),
        )
        .map_err(sqlite_error)?;
    Ok(inserted == 1)
}

/// `(request digest, run id, outcome)` of a journaled operation.
pub fn find_operation(
    connection: &Connection,
    client_id: &str,
    operation_id: &str,
) -> ArgmaxResult<(String, String, Option<String>)> {
    connection
        .query_row(
            "SELECT request_digest, run_id, outcome_json FROM remote_operations
         WHERE client_id = ?1 AND operation_id = ?2",
            (client_id, operation_id),
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(sqlite_error)
}

pub fn saved_outcome(
    connection: &Connection,
    client_id: &str,
    operation_id: &str,
) -> ArgmaxResult<Option<String>> {
    Ok(connection
        .query_row(
            "SELECT outcome_json FROM remote_operations WHERE client_id = ?1 AND operation_id = ?2",
            (client_id, operation_id),
            |row| row.get(0),
        )
        .optional()
        .map_err(sqlite_error)?
        .flatten())
}

pub fn save_outcome(
    connection: &Connection,
    client_id: &str,
    operation_id: &str,
    outcome_json: &str,
) -> ArgmaxResult<()> {
    connection
        .execute(
            "UPDATE remote_operations SET outcome_json = ?3 WHERE client_id = ?1 AND operation_id = ?2",
            (client_id, operation_id, outcome_json),
        )
        .map_err(sqlite_error)?;
    Ok(())
}

/// Numbered launches under a private client namespace. The operation key is
/// zero-padded so the primary key also indexes the latest launch.
pub fn latest_launch(
    connection: &Connection,
    client: &str,
) -> ArgmaxResult<Option<(String, String, String)>> {
    connection
        .query_row(
            "SELECT operation_id, run_id, outcome_json FROM remote_operations
         WHERE client_id = ?1 ORDER BY operation_id DESC LIMIT 1",
            [client],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(sqlite_error)
}

/// The unique operation key arbitrates competing windows. Never expose a
/// claim without the source metadata needed to inspect an interrupted launch.
pub fn admit_launch(
    connection: &Connection,
    client: &str,
    operation: &str,
    digest: &str,
    run: &str,
    pending: &str,
) -> ArgmaxResult<bool> {
    let tx = connection.unchecked_transaction().map_err(sqlite_error)?;
    let admitted = admit_operation(&tx, client, operation, digest, run)?;
    if admitted {
        save_outcome(&tx, client, operation, pending)?;
    }
    tx.commit().map_err(sqlite_error)?;
    Ok(admitted)
}
