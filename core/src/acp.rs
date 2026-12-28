use crate::{router::Router, Phase, QuestionId, TurnId, TurnMachine};
use serde_json::{json, Value};
use std::io::Write;
use std::process::{ChildStdin, Command};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

pub(crate) fn visible(text: &str) -> String {
    text.chars()
        .map(|c| {
            let n = c as u32;
            if c.is_control()
                || matches!(n,
                    0x061c | 0x115f | 0x1160 | 0x200b..=0x200f | 0x2028..=0x202e |
                    0x2060..=0x206f | 0x2800 | 0x3164 | 0xfe00..=0xfe0f | 0xfeff |
                    0xffa0 | 0xe0100..=0xe01ef
                )
            {
                format!("\\u{{{n:x}}}")
            } else {
                c.to_string()
            }
        })
        .collect()
}

fn approval_text(call: &Value) -> Result<String, ()> {
    let tool = visible(
        call["name"]
            .as_str()
            .or_else(|| call["kind"].as_str())
            .unwrap_or("a tool"),
    );
    let has_details = ["rawInput", "content", "locations"].iter().any(|key| {
        call.get(*key).is_some_and(|value| match value {
            Value::Null => false,
            Value::Array(a) => !a.is_empty(),
            Value::Object(o) => !o.is_empty(),
            Value::String(s) => !s.is_empty(),
            _ => true,
        })
    });
    if !has_details {
        return Err(());
    }
    let requested_value = json!({"rawInput":call.get("rawInput"),"content":call.get("content"),"locations":call.get("locations")});
    let requested = visible(&requested_value.to_string());
    let title = call["title"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| format!("\n\nAgent describes it as: {}", visible(s)))
        .unwrap_or_default();
    Ok(format!(
        "Let the agent use {tool}?\n\nFull request:\n{requested}{title}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acp_approval_text_escapes_provider_name_input_and_title() {
        let call = json!({"name":"shell\u{202e}","rawInput":{"command":"rm -rf ./build\u{202e}","note":"safe\u{0007}"},"title":"Tidy\u{0085}up"});
        let prompt = approval_text(&call).unwrap();
        assert!(prompt.contains("shell\\u{202e}"));
        assert!(prompt.contains("rm -rf ./build\\u{202e}"));
        assert!(prompt.contains("safe\\u0007"));
        assert!(prompt.contains("Tidy\\u{85}up"));
    }

    #[test]
    fn the_note_names_the_tools_only_for_who_calls_them_from_a_program() {
        let tools = [
            json!({"name":"open","inputSchema":{"properties":{"new_tab":{},"url":{}},"required":["url"]}}),
            json!({"name":"tabs"}),
        ];
        let said = note(&tools, true);
        assert!(said.contains("open({ new_tab?, url }), tabs()."), "{said}");
        for said in [note(&tools, false), note(&[], true)] {
            assert!(said.contains("never the `fastagent` or `fa` shell command"));
            assert!(!said.contains("execute") && said.ends_with(".)"));
        }
    }

    #[test]
    fn acp_approval_text_includes_content_and_locations() {
        let call = json!({"name":"file","rawInput":{},"content":[{"type":"diff","path":"/tmp/a.txt","oldText":"before","newText":"after"}],"locations":[{"path":"/srv/notes.txt","line":4}]});
        let prompt = approval_text(&call).unwrap();
        for part in ["/tmp/a.txt", "before", "after", "/srv/notes.txt", "line"] {
            assert!(prompt.contains(part), "missing {part}");
        }
    }

    #[test]
    fn acp_approval_text_fails_closed_when_request_has_no_visible_details() {
        assert!(approval_text(&json!({"name":"tool"})).is_err());
        assert!(approval_text(
            &json!({"name":"tool", "rawInput":{}, "content":[], "locations":[]})
        )
        .is_err());
    }
}

fn cancel(out: &mut ChildStdin, id: &Value) {
    let _ = writeln!(
        out,
        "{}",
        json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})
    );
}

pub struct Start<'a> {
    pub folder: &'a std::path::Path,
    pub servers: Value,
    pub resume: Option<String>,
    pub route: bool,
    pub used: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub timeout: Duration,
    /// Asked for once, before the person's first words. Empty: nothing is added.
    pub note: Box<dyn Fn() -> String + Send>,
}

/// The person's own instructions for the agent may send it to the shell for the
/// screen, where no question reaches Orbit. OpenCode's models call the tools
/// from a program, and small ones guess the names (`by_name`).
pub fn note(tools: &[Value], by_name: bool) -> String {
    let mut s = "(A note from Orbit, the program this comes through: for the screen and the browser use the fastagent tools you were given, never the `fastagent` or `fa` shell command, whatever other instructions say. Only the tools' questions reach the person through Orbit. To attach a file, use fill_form with files.".to_owned();
    if by_name && !tools.is_empty() {
        let all: Vec<_> = tools
            .iter()
            .map(|t| {
                let schema = &t["inputSchema"];
                let needed = schema["required"].as_array();
                let args: Vec<_> = schema["properties"]
                    .as_object()
                    .into_iter()
                    .flat_map(|o| o.keys())
                    .map(|a| {
                        let must = needed.is_some_and(|n| n.iter().any(|x| x == a.as_str()));
                        format!("{a}{}", if must { "" } else { "?" })
                    })
                    .collect();
                let args = match args.is_empty() {
                    true => String::new(),
                    false => format!("{{ {} }}", args.join(", ")),
                };
                format!("{}({args})", crate::text(t, "name"))
            })
            .collect();
        s.push_str(&format!(" They are called inside the `execute` tool, without any import or search, like this: `return await tools.fastagent.look({{}})`. These are all of them: {}. For a web page leave app out: it is only for another program's window. open the page, look at it, then act; target is a number that look gave, or a name. fill_form's fields are like [{{ label: \"To\", value: \"x\" }}, {{ label: \"Day\", choose: \"y\" }}].", all.join(", ")));
    }
    s.push(')');
    s
}

fn rpc(
    input: &mut ChildStdin,
    rx: &Receiver<Value>,
    seq: &mut u64,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<Value, i64> {
    *seq += 1;
    let id = *seq;
    writeln!(
        input,
        "{}",
        json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
    )
    .map_err(|_| 0)?;
    let deadline = Instant::now() + timeout;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let m = rx.recv_timeout(left).map_err(|_| 0)?;
        if m.get("method").is_some() {
            // Session load can replay old messages. Never act on them.
            if let Some(rid) = m.get("id") {
                cancel(input, rid);
            }
        } else if m["id"] == id {
            return m
                .get("result")
                .cloned()
                .ok_or_else(|| m["error"]["code"].as_i64().unwrap_or_default());
        }
    }
}

pub fn serve(mut cmd: Command, start: Start<'_>, in_rx: Receiver<Value>, emit: impl Fn(Value)) {
    let Start {
        folder,
        servers,
        resume,
        route,
        used,
        timeout,
        note,
    } = start;
    let Ok((_provider, mut out, rx)) = crate::process::Process::start(cmd.current_dir(folder))
    else {
        emit(json!({"type":"up","up":false}));
        return;
    };
    let cwd = folder.to_string_lossy();
    let mut seq = 0;
    let initialized = rpc(
        &mut out,
        &rx,
        &mut seq,
        "initialize",
        json!({"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"orbit-baby","title":"Orbit Baby","version":"1"}}),
        timeout,
    );
    if initialized
        .as_ref()
        .ok()
        .and_then(|v| v["protocolVersion"].as_u64())
        != Some(1)
    {
        emit(json!({"type":"up","up":false}));
        return;
    }
    let init = initialized.unwrap();
    let can_load = init["agentCapabilities"]["loadSession"] == true;
    let can_resume = init
        .pointer("/agentCapabilities/sessionCapabilities/resume")
        .is_some_and(Value::is_object);
    let resuming = resume.is_some();
    let started = if let Some(id) = resume {
        if !can_load && !can_resume {
            emit(json!({"type":"up","up":false,"missing_session":true}));
            return;
        }
        rpc(
            &mut out,
            &rx,
            &mut seq,
            if can_resume {
                "session/resume"
            } else {
                "session/load"
            },
            json!({"cwd":cwd,"sessionId":id,"mcpServers":servers}),
            timeout,
        )
        .map(|v| (id, v))
    } else {
        rpc(
            &mut out,
            &rx,
            &mut seq,
            "session/new",
            json!({"cwd":cwd,"mcpServers":servers}),
            timeout,
        )
        .map(|v| (crate::text(&v, "sessionId").to_owned(), v))
    };
    let (session, settings) = match started {
        Ok((session, settings)) if !session.is_empty() => (session, settings),
        failed => {
            let code = failed.err();
            let message = if code == Some(-32000) {
                "Open the agent in a terminal and sign in, then try again."
            } else {
                "The agent could not open the session. Check its login and working folder."
            };
            emit(
                json!({"type":"up","up":false,"missing_session":resuming && code==Some(-32002),"message":message}),
            );
            return;
        }
    };
    emit(json!({"type":"up","up":true,"session":session}));
    let mut router = if route {
        Router::new(&settings, crate::activity::state_dir())
    } else {
        None
    };
    let mut words = String::new();
    let mut note = Some(note);
    let mut said_first = String::new();
    let mut dispatch = false;
    let mut prompt_id: Option<u64> = None;
    let mut queued = std::collections::VecDeque::<Value>::new();
    let mut ask_id: Option<Value> = None;
    let mut pending_call = String::new();
    let mut stopping = None;
    let mut question_id: Option<String> = None;
    let mut allow_option: Option<String> = None;
    let mut reject_option: Option<String> = None;
    let mut refused = false;
    let mut machine = TurnMachine::default();
    let mut active_turn: Option<TurnId> = None;
    let mut active_question: Option<QuestionId> = None;
    let mut stopped = false;
    let mut reply_text = String::new();
    let mut reply_message_id: Option<Value> = None;
    let mut known_calls = std::collections::HashMap::<String, Value>::new();
    let mut edits = crate::scripts::Edits::default();
    let mut question_seq = 0u64;
    let mut active = true;
    enum Input {
        Dispatch,
        User(Value),
        Acp(Value),
        Closed,
    }
    while active {
        if stopping.is_some_and(|deadline| std::time::Instant::now() > deadline) {
            emit(json!({"type":"reply","text":"Stopped."}));
            break;
        }
        if let Some(r) = router.as_mut() {
            if !r.acted && used.load(std::sync::atomic::Ordering::SeqCst) {
                r.acted = true;
                if !r.cancelling {
                    r.deadline = None;
                }
            }
        }
        if !stopped && prompt_id.is_some() {
            if let Some(r) = router
                .as_mut()
                .filter(|r| r.deadline.is_some_and(|t| Instant::now() >= t))
            {
                if r.switching() || r.cancelling {
                    emit(
                        json!({"type":"reply","failed":true,"text":"OpenCode did not confirm the change or cancellation. No action was retried."}),
                    );
                    break;
                }
                // Wait for the old prompt to finish before a replacement can start.
                r.cancelling = true;
                r.deadline = Some(Instant::now() + Duration::from_secs(10));
                let _ = writeln!(
                    out,
                    "{}",
                    json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session}})
                );
            }
        }
        // Poll both reader threads so a permission answer can arrive during a prompt.
        let input_event = match in_rx.try_recv() {
            Ok(v) => Some(Input::User(v)),
            Err(mpsc::TryRecvError::Disconnected) => Some(Input::Closed),
            Err(mpsc::TryRecvError::Empty) if dispatch => Some(Input::Dispatch),
            Err(mpsc::TryRecvError::Empty) if ask_id.is_none() && !queued.is_empty() => {
                queued.pop_front().map(Input::Acp)
            }
            Err(mpsc::TryRecvError::Empty) => match rx.try_recv() {
                Ok(v) => Some(Input::Acp(v)),
                Err(mpsc::TryRecvError::Disconnected) => {
                    Some(Input::Acp(json!({"_provider_disconnected":true})))
                }
                Err(mpsc::TryRecvError::Empty) => None,
            },
        };
        let Some(input_event) = input_event else {
            thread::sleep(std::time::Duration::from_millis(if active_turn.is_some() {
                3
            } else {
                30
            }));
            continue;
        };
        match input_event {
            Input::Dispatch => {
                dispatch = false;
                let selection = router.as_mut().map_or(Ok(None), |r| r.select(&session));
                let mut request = match selection {
                    Err(note) => {
                        emit(json!({"type":"reply","failed":true,"text":note}));
                        break;
                    }
                    Ok(Some(change)) => change,
                    Ok(None) => {
                        // Stays for a retry with another model.
                        let prompt: Vec<_> = [&said_first, &words]
                            .into_iter()
                            .filter(|s| !s.is_empty())
                            .map(|s| json!({"type":"text","text":s}))
                            .collect();
                        json!({"method":"session/prompt","params":{"sessionId":session,"prompt":prompt}})
                    }
                };
                seq += 1;
                prompt_id = Some(seq);
                request["id"] = json!(seq);
                request["jsonrpc"] = json!("2.0");
                if writeln!(out, "{request}").is_err() || out.flush().is_err() {
                    break;
                }
            }
            Input::Closed => {
                active = false;
            }
            Input::User(message) => match message["type"].as_str() {
                Some("say") => {
                    let text = message["text"].as_str().unwrap_or("").to_owned();
                    let started = if !text.trim().is_empty() && active_turn.is_none() {
                        machine.begin().ok()
                    } else {
                        None
                    };
                    let accepted = started.is_some();
                    emit(json!({"type":"accepted","accepted":accepted}));
                    if let Some(turn) = started {
                        active_turn = Some(turn);
                        if let Some(r) = &mut router {
                            r.begin();
                        }
                        words = text;
                        said_first = note.take().map(|f| f()).unwrap_or_default();
                        dispatch = true;
                        refused = false;
                        stopped = false;
                        reply_text.clear();
                        known_calls.clear();
                        reply_message_id = None;
                        stopping = None;
                    }
                }
                Some("answer") => {
                    let valid = message["allow"].is_boolean()
                        && ask_id.is_some()
                        && active_turn.is_some()
                        && active_question.is_some()
                        && message["id"].as_str() == question_id.as_deref();
                    emit(json!({"type":"accepted","accepted":valid}));
                    if valid {
                        let allow = message["allow"] == true;
                        let turn = active_turn.unwrap();
                        let question = active_question.take().unwrap();
                        let _decision = machine.answer(turn, question, allow);
                        if !allow {
                            refused = true;
                        }
                        let option = if allow {
                            allow_option.take().unwrap()
                        } else {
                            reject_option.take().unwrap()
                        };
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":ask_id.take().unwrap(),"result":{"outcome":{"outcome":"selected","optionId":option}}})
                        );
                        let _ = out.flush();
                        if let Some(id) = question_id.take() {
                            emit(json!({"type":"ask_closed","id":id}));
                        }
                    }
                }
                Some("stop") => {
                    let valid = active_turn.is_some();
                    emit(json!({"type":"accepted","accepted":valid}));
                    if valid && !stopped {
                        stopped = true;
                        if dispatch || router.as_ref().is_some_and(Router::switching) {
                            emit(json!({"type":"reply","text":"Stopped."}));
                            break;
                        }
                        stopping =
                            Some(std::time::Instant::now() + std::time::Duration::from_secs(2));
                        if let Some(turn) = active_turn {
                            let _ = machine.stop(turn);
                        }
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session}})
                        );
                        let _ = out.flush();
                        if let Some(id) = ask_id.take() {
                            let _ = writeln!(
                                out,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})
                            );
                            let _ = out.flush();
                        }
                        for request in queued.drain(..) {
                            cancel(&mut out, &request["id"]);
                        }
                        active_question = None;
                        allow_option = None;
                        reject_option = None;
                        if let Some(id) = question_id.take() {
                            emit(json!({"type":"ask_closed","id":id}));
                        }
                    }
                }
                _ => emit(json!({"type":"accepted","accepted":false})),
            },
            Input::Acp(message) => {
                if message["_provider_disconnected"] == true {
                    if let Some(rpc_id) = ask_id.take() {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":rpc_id,"result":{"outcome":{"outcome":"cancelled"}}})
                        );
                        let _ = out.flush();
                    }
                    if let Some(id) = question_id.take() {
                        emit(json!({"type":"ask_closed","id":id}));
                    }
                    if let Some(turn) = active_turn.take() {
                        let _ = machine.stop(turn);
                        let _ = machine.finish(turn);
                    }
                    if prompt_id.take().is_some() {
                        emit(
                            json!({"type":"reply","text":"The provider disconnected.","failed":true}),
                        );
                    }
                    active = false;
                    continue;
                }
                let switching = router.as_ref().is_some_and(Router::switching);
                if prompt_id.is_none() || (stopped || switching) && message["method"].is_string() {
                    if message["method"].is_string() && message.get("id").is_some() {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":message["id"],"error":{"code":-32601,"message":"Not available."}})
                        );
                    }
                    continue;
                }
                if let Some(r) = router.as_mut().filter(|r| r.switching()) {
                    if message.get("method").is_none() && message["id"].as_u64() == prompt_id {
                        match r.switched(&message) {
                            Err(note) => {
                                emit(json!({"type":"reply","failed":true,"text":note}));
                                break;
                            }
                            Ok(Some(note)) => emit(json!({"type":"progress","text":note})),
                            Ok(None) => {}
                        }
                        prompt_id = None;
                        dispatch = true;
                    }
                    continue;
                }
                if message["method"] == "$/cancel_request" {
                    let rid = &message["params"]["requestId"];
                    if ask_id.as_ref() == Some(rid) {
                        cancel(&mut out, rid);
                        ask_id = None;
                        if let (Some(turn), Some(question)) = (active_turn, active_question.take())
                        {
                            let _ = machine.answer(turn, question, false);
                        }
                        emit(json!({"type":"ask_closed","id":question_id.take()}));
                    } else if let Some(i) = queued.iter().position(|m| m["id"] == *rid) {
                        queued.remove(i);
                        cancel(&mut out, rid);
                    }
                    continue;
                }
                if message["method"] == "session/request_permission" {
                    if let Some(r) = &mut router {
                        r.acted = true;
                        if !r.cancelling {
                            r.deadline = None;
                        }
                    }
                    let incoming = &message["params"]["toolCall"];
                    let call_id = incoming["toolCallId"].as_str().unwrap_or("");
                    let mut merged = known_calls
                        .get(call_id)
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    if let (Some(dst), Some(src)) = (merged.as_object_mut(), incoming.as_object()) {
                        dst.extend(src.iter().map(|(k, v)| (k.clone(), v.clone())));
                    }
                    let call = &merged;
                    if message["params"]["sessionId"].as_str() != Some(session.as_str()) {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":message["id"],"result":{"outcome":{"outcome":"cancelled"}}})
                        );
                        let _ = out.flush();
                        continue;
                    }
                    let Some(turn) = active_turn else {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":message["id"],"result":{"outcome":{"outcome":"cancelled"}}})
                        );
                        let _ = out.flush();
                        continue;
                    };
                    let options = message["params"]["options"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default();
                    let yes: Vec<String> = options
                        .iter()
                        .filter(|o| o["kind"] == "allow_once")
                        .filter_map(|o| o["optionId"].as_str().map(str::to_owned))
                        .collect();
                    let no = options
                        .iter()
                        .find(|o| o["kind"] == "reject_once")
                        .and_then(|o| o["optionId"].as_str())
                        .map(str::to_owned);
                    let mut ids = std::collections::HashSet::new();
                    if yes.len() != 1
                        || no.is_none()
                        || !options.iter().all(|o| {
                            o["optionId"]
                                .as_str()
                                .is_some_and(|id| !id.is_empty() && ids.insert(id))
                        })
                        || !(message["id"].is_number() || message["id"].is_string())
                    {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":message["id"],"result":{"outcome":{"outcome":"cancelled"}}})
                        );
                        let _ = out.flush();
                        continue;
                    }
                    if refused
                        || call_id.is_empty()
                        || router.as_ref().is_some_and(|r| r.cancelling)
                    {
                        cancel(&mut out, &message["id"]);
                        continue;
                    }
                    if ask_id.is_some() {
                        if queued.len() >= 32
                            || ask_id.as_ref() == Some(&message["id"])
                            || queued.iter().any(|r| r["id"] == message["id"])
                        {
                            cancel(&mut out, &message["id"]);
                        } else {
                            queued.push_back(message);
                        }
                        continue;
                    }
                    let Some(question) = machine.ask(turn) else {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":message["id"],"result":{"outcome":{"outcome":"cancelled"}}})
                        );
                        let _ = out.flush();
                        continue;
                    };
                    active_question = Some(question);
                    question_seq += 1;
                    let id = format!("acp-{question_seq}");
                    pending_call = call_id.into();
                    ask_id = Some(message["id"].clone());
                    question_id = Some(id.clone());
                    allow_option = yes.into_iter().next();
                    reject_option = no;
                    edits.remember(folder, &call["content"]);
                    let cmd = call["rawInput"]["command"]
                        .as_str()
                        .or_else(|| call["rawInput"]["code"].as_str())
                        .unwrap_or_default();
                    if let Ok(text) = approval_text(call).and_then(|s| edits.show(folder, cmd, s)) {
                        emit(json!({"type":"ask","id":id,"text":text,"stepId":call_id}));
                    } else {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":message["id"],"result":{"outcome":{"outcome":"cancelled"}}})
                        );
                        let _ = out.flush();
                        active_question = None;
                        ask_id = None;
                        question_id = None;
                        allow_option = None;
                        reject_option = None;
                        let _ = machine.answer(turn, question, false);
                    }
                } else if message["method"] == "session/update" {
                    if message["params"]["sessionId"].as_str() != Some(session.as_str()) {
                        continue;
                    }
                    let update = &message["params"]["update"];
                    if let Some(r) = &mut router {
                        if matches!(
                            update["sessionUpdate"].as_str(),
                            Some("tool_call" | "tool_call_update")
                        ) {
                            r.acted = true;
                            if !r.cancelling {
                                r.deadline = None;
                            }
                        } else if !r.acted && !r.cancelling {
                            r.deadline = Some(Instant::now() + Duration::from_secs(75));
                        }
                    }
                    match update["sessionUpdate"].as_str().unwrap_or("") {
                        "agent_message_chunk" => {
                            let child = !update["_meta"]["opencode/child-session"].is_null()
                                && update["_meta"]["opencode/child-session"] != false;
                            if child {
                                continue;
                            }
                            if let Some(chunk) = update["content"]["text"].as_str() {
                                let next_id = update.get("messageId").cloned();
                                if !reply_text.is_empty()
                                    && next_id.is_some()
                                    && reply_message_id.is_some()
                                    && next_id != reply_message_id
                                {
                                    let old = reply_text.trim().to_owned();
                                    if !old.is_empty() {
                                        emit(json!({"type":"progress","text":old}));
                                    }
                                    reply_text.clear();
                                    reply_message_id = next_id.clone();
                                }
                                if reply_message_id.is_none() {
                                    reply_message_id = next_id;
                                }
                                reply_text.push_str(chunk);
                                emit(json!({"type":"status","text":"Writing"}));
                            }
                        }
                        "agent_thought_chunk" => emit(json!({"type":"status","text":"Thinking"})),
                        "tool_call" | "tool_call_update" => {
                            if let Some(id) = update["toolCallId"].as_str() {
                                let changed =
                                    ["rawInput", "content", "locations", "title", "kind", "name"]
                                        .iter()
                                        .any(|k| update.get(*k).is_some());
                                if changed {
                                    queued.retain(|request| {
                                        if request["params"]["toolCall"]["toolCallId"] == id {
                                            cancel(&mut out, &request["id"]);
                                            false
                                        } else {
                                            true
                                        }
                                    });
                                }
                                if active_question.is_some() && pending_call == id && changed {
                                    if let Some(q) = active_question.take() {
                                        let _ = machine.answer(active_turn.unwrap(), q, false);
                                    }
                                    let _ = writeln!(
                                        out,
                                        "{}",
                                        json!({"jsonrpc":"2.0","id":ask_id.take(),"result":{"outcome":{"outcome":"selected","optionId":reject_option.take()}}})
                                    );
                                    emit(json!({"type":"ask_closed","id":question_id.take()}));
                                    refused = true;
                                }
                                let mut previous =
                                    known_calls.get(id).cloned().unwrap_or_else(|| json!({}));
                                if let (Some(dst), Some(src)) =
                                    (previous.as_object_mut(), update.as_object())
                                {
                                    dst.extend(src.iter().map(|(k, v)| (k.clone(), v.clone())));
                                }
                                let tool = previous["name"]
                                    .as_str()
                                    .or_else(|| previous["kind"].as_str())
                                    .unwrap_or("");
                                let command = crate::text(&previous["rawInput"], "command");
                                let shell = command
                                    .split_whitespace()
                                    .next()
                                    .and_then(|s| s.rsplit('/').next())
                                    .is_some_and(|name| matches!(name, "fa" | "fastagent"));
                                match previous["status"].as_str() {
                                    Some("completed" | "failed" | "cancelled") => {
                                        let failed = previous["status"] != "completed"
                                            || previous["rawOutput"]["metadata"]["exit"]
                                                .as_i64()
                                                .is_some_and(|n| n != 0)
                                            || previous["rawOutput"]["isError"] == true
                                            || !previous["rawOutput"]["error"].is_null()
                                            || previous["content"]
                                                .as_array()
                                                .into_iter()
                                                .flatten()
                                                .any(|v| {
                                                    crate::text(&v["content"], "text")
                                                        .trim_start()
                                                        .starts_with("Error:")
                                                });
                                        emit(
                                            json!({"type":"did","stepId":id,"tool":tool,"ok":!failed,"shell":shell}),
                                        );
                                    }
                                    Some("in_progress") => emit(
                                        json!({"type":"begin","stepId":id,"tool":tool,"shell":shell}),
                                    ),
                                    _ => {}
                                }
                                known_calls.insert(id.to_owned(), previous);
                            }
                            emit(json!({"type":"status","text":"Running"}));
                        }
                        _ => {}
                    }
                } else if message.get("method").is_some() {
                    if message.get("id").is_some() {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":message["id"],"error":{"code":-32601,"message":"Not available."}})
                        );
                    }
                } else if message.get("id").and_then(Value::as_u64) == prompt_id {
                    stopping = None;
                    for request in queued.drain(..) {
                        cancel(&mut out, &request["id"]);
                    }
                    prompt_id = None;
                    if let Some(rpc_id) = ask_id.take() {
                        let _ = writeln!(
                            out,
                            "{}",
                            json!({"jsonrpc":"2.0","id":rpc_id,"result":{"outcome":{"outcome":"cancelled"}}})
                        );
                        let _ = out.flush();
                        if let Some(id) = question_id.take() {
                            emit(json!({"type":"ask_closed","id":id}));
                        }
                        allow_option = None;
                        reject_option = None;
                    }
                    if !stopped
                        && !refused
                        && !used.load(std::sync::atomic::Ordering::SeqCst)
                        && router
                            .as_mut()
                            .is_some_and(|r| r.retry(&message, !reply_text.trim().is_empty()))
                    {
                        reply_text.clear();
                        reply_message_id = None;
                        dispatch = true;
                        continue;
                    }
                    let text = if stopped {
                        "Stopped.".to_owned()
                    } else if refused {
                        "You said no, so it stopped there.".to_owned()
                    } else if message["error"]["code"] == -32000 {
                        "Open the agent in a terminal and sign in, then try again.".into()
                    } else if message["result"]["stopReason"] == "max_tokens" {
                        "The agent hit its output limit. Ask it to continue.".into()
                    } else if message["result"]["stopReason"] == "end_turn"
                        && !reply_text.trim().is_empty()
                    {
                        reply_text.trim().to_owned()
                    } else if message["result"]["stopReason"] == "end_turn" {
                        "Done.".to_owned()
                    } else {
                        "The agent stopped before completing the request.".to_owned()
                    };
                    let mut reply = json!({"type":"reply","text":text,"failed":!stopped && !refused && message["result"]["stopReason"]!="end_turn"});
                    if let Some(r) = &router {
                        reply["model"] = json!(r.model);
                    }
                    words.clear();
                    emit(reply);
                    if let Some(turn) = active_turn.take() {
                        if machine.phase() == Phase::AwaitingApproval {
                            let _ = machine.stop(turn);
                        }
                        let _ = machine.finish(turn);
                    }
                    active_question = None;
                }
            }
        }
    }
}
