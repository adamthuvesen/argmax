use super::{Job, Result, RunApi, StatusCode};
use serde_json::{json, Value};
use std::io::{self, Write};

impl Job<'_> {
    // One bounded connection. Reconnect explicitly on the next watch. Always
    // reconcile against GET run, even on idle timeout or a partial final frame.
    pub(super) async fn watch(
        &mut self,
        api: &RunApi,
        path: &str,
        run_id: &str,
    ) -> Result<&'static str> {
        if self.receipt.stream_gap {
            return Ok("expired");
        }
        let mut request = api
            .get(&format!("{path}/stream"))?
            .header("Accept", "text/event-stream");
        if let Some(cursor) = &self.receipt.cursor {
            request = request.header("Last-Event-ID", cursor);
        }
        let Ok(mut response) = request.send().await else {
            return Ok("interrupted");
        };
        if response.status() == StatusCode::GONE {
            self.receipt.stream_gap = true;
            self.save()?;
            return Ok("expired");
        }
        if !response.status().is_success() {
            return Err(format!("Stream returned HTTP {}. Use status.", response.status()).into());
        }
        let mut frame = Vec::new();
        while let Ok(Some(chunk)) = response.chunk().await {
            for &byte in &chunk {
                if byte == b'\r' {
                    continue;
                }
                frame.push(byte);
                if frame.len() > 4 * 1024 * 1024 {
                    return Err("Stream event too large. Use status.".into());
                }
                if frame.ends_with(b"\n\n") {
                    if let Some(end) = self.apply(std::str::from_utf8(&frame)?, run_id)? {
                        return Ok(end);
                    }
                    frame.clear();
                }
            }
        }
        Ok("interrupted")
    }

    fn apply(&mut self, frame: &str, run_id: &str) -> Result<Option<&'static str>> {
        let mut id = None;
        let mut event = "";
        let mut lines = Vec::new();
        for line in frame.lines() {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let value = value.strip_prefix(' ').unwrap_or(value);
            match key {
                "id" => id = Some(value),
                "event" => event = value,
                "data" => lines.push(value),
                _ => {}
            }
        }
        if matches!(event, "done" | "error") {
            return Ok(Some(if event == "done" {
                "complete"
            } else {
                "interrupted"
            }));
        }
        if matches!(event, "status" | "result") {
            let payload: Value = serde_json::from_str(&lines.join("\n"))?;
            if payload["runId"] != run_id {
                return Err("Unexpected run in stream.".into());
            }
        }
        // The framing status repeats without an ID. Do not reset the cursor.
        if let Some(id) =
            id.filter(|value| !value.is_empty() && Some(*value) != self.receipt.cursor.as_deref())
        {
            if id.len() > 4096 || !id.bytes().all(|b| b.is_ascii_graphic()) {
                return Err("Invalid stream cursor.".into());
            }
            if event == "assistant" {
                let payload: Value = serde_json::from_str(&lines.join("\n"))?;
                let text = payload["text"].as_str().ok_or("Invalid assistant event.")?;
                writeln!(
                    io::stdout().lock(),
                    "{}",
                    json!({"event":event,"runId":run_id,"id":id,"text":text})
                )?;
            }
            self.receipt.cursor = Some(id.to_owned());
            self.save()?;
        }
        Ok((event == "result").then_some("complete"))
    }
}
