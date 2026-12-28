//! Adapt OpenCode 2's session events to the existing per-turn normalizer.
//! Only complete parts are emitted. Deltas and replayed partial inputs do not
//! produce extra transcript rows.
use serde_json::{json, Value};
use std::collections::HashMap;

pub(super) fn is_v2(version: &str) -> bool {
    version
        .trim()
        .trim_start_matches("opencode ")
        .trim_start_matches('v')
        .starts_with("2.")
}

pub(super) fn gateway_available(integrations: &str, provider: &str) -> Option<bool> {
    let label = match provider {
        "vercel" => "Vercel AI Gateway",
        "openrouter" => "OpenRouter",
        _ => return None,
    };
    let mut recognized = false;
    for line in integrations.lines().map(str::trim) {
        if line == "No authenticated integrations" {
            return Some(false);
        }
        if !matches!(
            line.split_whitespace().last(),
            Some("stored" | "environment")
        ) {
            continue;
        }
        recognized = true;
        if line
            .strip_prefix(label)
            .is_some_and(|rest| rest.starts_with(char::is_whitespace))
        {
            return Some(true);
        }
    }
    recognized.then_some(false)
}

// A native provider with a custom catalog may omit a supported model.
// Declare only the chosen picker entry, preserving user options and never
// manufacturing an entry for an arbitrary id from a saved session.
pub(super) fn declare_model(config: &mut Value, routed: &str) {
    use super::{model_catalogue::CATALOGUE_MODELS, opencode_gateway::OpencodeGateway};
    use argmax_contracts::validation::ProviderId;
    let Some((provider, slug)) = routed.split_once('/') else {
        return;
    };
    let gateway = match provider {
        "vercel" => OpencodeGateway::Vercel,
        "openrouter" => OpencodeGateway::Openrouter,
        _ => return,
    };
    let offered = CATALOGUE_MODELS
        .iter()
        .filter(|m| m.provider == ProviderId::Opencode && m.label.is_some())
        .any(|m| {
            m.model_id
                .split_once('/')
                .is_some_and(|(name, id)| gateway.route(name, id) == (provider, slug))
        });
    if offered {
        config["provider"][provider]["models"][slug] = json!({});
    }
}

pub(super) fn helper_args(args: &mut Vec<String>) {
    if let Some(index) = args
        .iter()
        .take_while(|s| *s != "--")
        .position(|s| s == "--variant")
    {
        let variant = args.remove(index + 1);
        args.remove(index);
        args[index - 1].push_str(&format!("#{variant}"));
    }
    args.splice(1..1, ["--standalone".into(), "--archived".into()]);
}

pub(super) fn model(body: &Value) -> Value {
    let mut model = json!({"id":body["model"]["modelID"],"providerID":body["model"]["providerID"]});
    if let Some(variant) = body.get("variant") {
        model["variant"] = variant.clone();
    }
    json!({"model":model})
}

#[derive(Default)]
pub(super) struct Stream {
    children: HashMap<String, Value>,
    tools: HashMap<(String, String), Value>,
}

impl Stream {
    pub(super) fn translate(&mut self, event: Value, root: &str) -> Option<Value> {
        let kind = event["type"].as_str()?;
        let d = event.get("data")?;
        if kind == "form.created" {
            return form_request(&d["form"]);
        }
        let sid = d["sessionID"].as_str()?;
        let (name, properties) = match kind {
            "session.created" => (
                "session.created",
                json!({"info":{"id":sid,"parentID":d["parentID"]}}),
            ),
            "permission.asked" => (
                "permission.asked",
                json!({"id":d["id"],"sessionID":sid,"permission":d["action"],"patterns":d["resources"],"metadata":d["metadata"]}),
            ),
            _ if sid != root => return None,
            "session.execution.started" => (
                "session.status",
                json!({"sessionID":sid,"status":{"type":"busy"}}),
            ),
            "session.inbox.enqueued" if d.pointer("/item/type")? == "synthetic" => {
                let payload = &d["item"]["payload"];
                let metadata = &payload["metadata"];
                if metadata["source"] != "subagent" {
                    return None;
                }
                let mut part = self.children.remove(metadata["childID"].as_str()?)?;
                let text = payload["text"].as_str().unwrap_or_default();
                let result = text
                    .split_once('>')
                    .and_then(|(_, body)| body.strip_suffix("</background-result>"))
                    .unwrap_or(text)
                    .trim();
                if metadata["state"] == "completed" {
                    part["state"]["status"] = json!("completed");
                    part["state"]["output"] = json!(result);
                } else {
                    part["state"]["status"] = json!("error");
                    part["state"]["error"] = json!(result);
                }
                ("message.part.updated", json!({"part":part}))
            }
            "session.inbox.delivered" => (
                "message.updated",
                json!({"info":{"role":"user","sessionID":sid,"id":d["inboxID"]}}),
            ),
            // A subagent runs in the background. The parent may finish
            // before the child returns its synthetic inbox item.
            "session.execution.succeeded" if !self.children.is_empty() => return None,
            "session.execution.succeeded" => (
                "session.status",
                json!({"sessionID":sid,"status":{"type":"idle"}}),
            ),
            "session.execution.failed" | "session.execution.interrupted" => (
                "session.error",
                json!({"sessionID":sid,"error":{"name":"OpenCodeError","data":{"message":d["error"]["message"].as_str().unwrap_or("OpenCode interrupted the turn")}}}),
            ),
            "session.compaction.ended" => ("session.compacted", json!({"sessionID":sid})),
            _ => {
                let mut part = match kind {
                    "session.step.started" => json!({"type":"step-start"}),
                    "session.step.ended" => {
                        let reason = if self.children.is_empty() {
                            d["finish"].as_str()
                        } else {
                            Some("tool-calls")
                        };
                        json!({"type":"step-finish","reason":reason,"tokens":d["tokens"],"cost":d["cost"]})
                    }
                    "session.text.ended" | "session.reasoning.ended" => {
                        json!({"type":if kind=="session.text.ended" {"text"} else {"reasoning"},"time":{"end":event["created"]},"text":d["text"].as_str()?})
                    }
                    _ if kind.starts_with("session.tool.") => self.tool(kind, d)?,
                    _ => return None,
                };
                part["sessionID"] = json!(sid);
                part["messageID"] = d["assistantMessageID"].clone();
                ("message.part.updated", json!({"part":part}))
            }
        };
        Some(json!({"type":name,"properties":properties}))
    }

    fn tool(&mut self, kind: &str, d: &Value) -> Option<Value> {
        let key = (
            d["assistantMessageID"].as_str()?.to_owned(),
            d["id"].as_str()?.to_owned(),
        );
        match kind {
            "session.tool.input.started" => {
                let tool = match d["name"].as_str()? {
                    "subagent" => "task",
                    "shell" => "bash",
                    name => name,
                };
                self.tools.insert(key,json!({"type":"tool","callID":d["id"],"tool":tool,"state":{"status":"running"}}));
                None
            }
            "session.tool.called" | "session.tool.progress" => {
                let part = self.tools.get_mut(&key)?;
                for field in ["input", "metadata"] {
                    if let Some(value) = d.get(field) {
                        part["state"][field] = value.clone();
                    }
                }
                if part["tool"] != "task" {
                    return None;
                }
                let child = part
                    .pointer("/state/metadata/sessionID")?
                    .as_str()?
                    .to_owned();
                part["state"]["metadata"]["sessionId"] = json!(child);
                part["state"]["metadata"]["parentSessionId"] = d["sessionID"].clone();
                Some(part.clone())
            }
            "session.tool.success" | "session.tool.failed" => {
                let mut part = self.tools.remove(&key)?;
                if part["tool"] == "task"
                    && kind == "session.tool.success"
                    && d["metadata"]["status"] == "running"
                {
                    let child = d["metadata"]["sessionID"].as_str()?;
                    part["sessionID"] = d["sessionID"].clone();
                    part["messageID"] = d["assistantMessageID"].clone();
                    part["state"]["metadata"] =
                        json!({"sessionId":child,"parentSessionId":d["sessionID"]});
                    self.children.insert(child.to_owned(), part.clone());
                    return Some(part);
                }
                let state = &mut part["state"];
                if let Some(meta) = d.get("metadata") {
                    state["metadata"] = meta.clone();
                }
                if kind == "session.tool.failed" {
                    state["status"] = json!("error");
                    state["error"] = d["error"]["message"].clone();
                } else {
                    state["status"] = json!("completed");
                    state["output"] = json!(d["content"]
                        .as_array()?
                        .iter()
                        .filter_map(|item| item["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n"));
                }
                Some(part)
            }
            _ => None,
        }
    }
}

fn form_request(form: &Value) -> Option<Value> {
    let questions = form["fields"]
        .as_array()?
        .iter()
        .map(|field| {
            let title = field
                .get("title")
                .or_else(|| field.get("description"))
                .unwrap_or(&form["title"]);
            let options = field["options"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|o| json!({"label":o["label"],"description":o["description"]}))
                .collect::<Vec<_>>();
            json!({
                "header":form["title"],"question":title,
                "multiple":field["type"]=="multiselect",
                "custom":field["custom"].as_bool().unwrap_or(options.is_empty()),
                "options":options,
            })
        })
        .collect::<Vec<_>>();
    Some(
        json!({"type":"question.asked","properties":{"id":form["id"],"sessionID":form["sessionID"],"questions":questions,"fields":form["fields"]}}),
    )
}

pub(super) fn form_answer(fields: &Value, answers: Vec<Vec<String>>) -> Option<Value> {
    let fields = fields.as_array()?;
    if fields.len() != answers.len() {
        return None;
    }
    let mut result = json!({});
    for (field, labels) in fields.iter().zip(answers) {
        let values = labels
            .into_iter()
            .map(|label| {
                field["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|item| item["label"] == label)
                    .map(|item| item["value"].clone())
                    .unwrap_or(Value::String(label))
            })
            .collect::<Vec<_>>();
        result[field["key"].as_str()?] = match field["type"].as_str()? {
            "multiselect" => Value::Array(values),
            "string" => values.into_iter().next()?,
            _ => return None,
        };
    }
    Some(json!({"answer":result}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_gateway_and_helper_flags_are_specific_to_the_selected_provider() {
        assert!(is_v2("opencode v2.6.7\n"));
        assert!(!is_v2("1.19.6"));
        let integrations = "Vercel AI Gateway   API key   stored";
        assert_eq!(gateway_available(integrations, "vercel"), Some(true));
        assert_eq!(gateway_available(integrations, "openrouter"), Some(false));
        assert_eq!(
            gateway_available("OpenRouter OPENROUTER_API_KEY environment", "openrouter"),
            Some(true)
        );
        assert_eq!(
            gateway_available("Vercel API key stored", "vercel"),
            Some(false)
        );
        assert_eq!(
            gateway_available("No authenticated integrations", "vercel"),
            Some(false)
        );
        assert_eq!(gateway_available("unexpected output", "vercel"), None);
        let mut config = json!({});
        declare_model(&mut config, "vercel/unknown");
        assert_eq!(config, json!({}));
        declare_model(&mut config, "vercel/zai/glm-5.4");
        assert_eq!(
            config,
            json!({"provider":{"vercel":{"models":{"zai/glm-5.4":{}}}}})
        );
        let mut args = [
            "run",
            "-m",
            "vercel/vendor/model",
            "--variant",
            "low",
            "--",
            "instruction",
        ]
        .map(String::from)
        .to_vec();
        helper_args(&mut args);
        assert_eq!(
            args,
            [
                "run",
                "--standalone",
                "--archived",
                "-m",
                "vercel/vendor/model#low",
                "--",
                "instruction"
            ]
        );
        assert_eq!(
            model(
                &json!({"model":{"providerID":"vercel","modelID":"vendor/model"},"variant":"low"})
            ),
            json!({"model":{"providerID":"vercel","id":"vendor/model","variant":"low"}})
        );
    }

    fn feed(stream: &mut Stream, kind: &str, mut data: Value) -> Option<Value> {
        data["sessionID"] = json!("root");
        stream.translate(json!({"type":kind,"data":data,"created":10}), "root")
    }

    #[test]
    fn only_complete_root_parts_are_delivered_and_failures_are_terminal() {
        let mut stream = Stream::default();
        assert!(stream
            .translate(
                json!({"type":"session.execution.succeeded","data":{"sessionID":"child"}}),
                "root"
            )
            .is_none());
        assert!(feed(&mut stream, "session.text.delta", json!({"delta":"he"})).is_none());
        let text = feed(&mut stream, "session.text.ended", json!({"text":"hello"})).unwrap();
        assert_eq!(text["properties"]["part"]["text"], "hello");
        assert_eq!(text["properties"]["part"]["time"]["end"], 10);
        let failure = feed(
            &mut stream,
            "session.execution.failed",
            json!({"error":{"message":"Model unavailable","response":{"body":"private"}}}),
        )
        .unwrap();
        assert_eq!(
            failure["properties"]["error"]["data"],
            json!({"message":"Model unavailable"})
        );
        assert_eq!(failure["type"], "session.error");
    }

    #[test]
    fn tool_input_is_correlated_and_parent_waits_for_the_background_result() {
        let mut stream = Stream::default();
        let mut data = json!({"assistantMessageID":"m","id":"call","name":"subagent"});
        feed(&mut stream, "session.tool.input.started", data.clone());
        data["input"] = json!({"description":"check"});
        feed(&mut stream, "session.tool.called", data.clone());
        data["metadata"] = json!({"sessionID":"child","status":"running"});
        let running = feed(&mut stream, "session.tool.success", data).unwrap();
        assert_eq!(
            running["properties"]["part"]["state"]["metadata"]["sessionId"],
            "child"
        );
        assert!(feed(&mut stream, "session.execution.succeeded", json!({})).is_none());
        let result=feed(&mut stream,"session.inbox.enqueued",json!({"item":{"type":"synthetic","payload":{"text":"<background-result>done</background-result>","metadata":{"source":"subagent","childID":"child","state":"completed"}}}})).unwrap();
        let state = &result["properties"]["part"]["state"];
        assert_eq!(state["input"]["description"], "check");
        assert_eq!(state["output"], "done");
        assert_eq!(
            feed(&mut stream, "session.execution.succeeded", json!({})).unwrap()["properties"]
                ["status"]["type"],
            "idle"
        );
    }

    #[test]
    fn forms_round_trip_native_values_and_refuse_unsupported_fields() {
        let fields = json!([{"key":"choice","type":"string","options":[{"label":"Blue","value":"b"}]},{"key":"many","type":"multiselect","custom":true}]);
        let request = form_request(&json!({"id":"f","sessionID":"root","fields":fields})).unwrap();
        assert_eq!(request["properties"]["questions"][1]["multiple"], true);
        assert_eq!(
            form_answer(&fields, vec![vec!["Blue".into()], vec!["other".into()]]),
            Some(json!({"answer":{"choice":"b","many":["other"]}}))
        );
        assert_eq!(
            form_answer(&json!([{"type":"unknown","key":"k"}]), vec![vec![]]),
            None
        );
    }
}
