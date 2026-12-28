//! Codex app-server JSON-RPC. Approval decisions are never stored for another request.
use crate::*;
use std::{
    collections::{HashMap, VecDeque},
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    process::{ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver, Sender},
    thread,
};
fn rpc(
    out: &mut ChildStdin,
    r: &Receiver<Value>,
    id: u64,
    method: &str,
    params: Value,
) -> io::Result<Value> {
    writeln!(out, "{}", json!({"id":id,"method":method,"params":params}))?;
    loop {
        let m = r
            .recv_timeout(Duration::from_secs(20))
            .map_err(io::Error::other)?;
        if m["id"] == id && m.get("method").is_none() {
            if method == "thread/resume"
                && ["no rollout", "not found", "does not exist"]
                    .iter()
                    .any(|w| text(&m["error"], "message").to_lowercase().contains(w))
            {
                return Err(io::Error::new(io::ErrorKind::NotFound, "Session gone"));
            }
            return m
                .get("result")
                .cloned()
                .ok_or_else(|| io::Error::other("Codex request failed"));
        }
    }
}
pub fn serve(
    mut cmd: Command,
    dir: PathBuf,
    bridge: Value,
    resume: Option<String>,
    auto: bool,
    input: Receiver<Value>,
    emit: Sender<Value>,
) -> io::Result<()> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut out = child.stdin.take().unwrap();
    let reader = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(reader).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if tx.send(v).is_err() {
                    break;
                }
            }
        }
    });
    let result = (|| {
        rpc(
            &mut out,
            &rx,
            1,
            "initialize",
            json!({"clientInfo":{"name":"orbit","version":"1"},"capabilities":{"experimentalApi":true}}),
        )?;
        writeln!(out, "{}", json!({"method":"initialized"}))?;
        let account = rpc(
            &mut out,
            &rx,
            2,
            "account/read",
            json!({"refreshToken":false}),
        )?;
        if account["requiresOpenaiAuth"] == true && account["account"].is_null() {
            let _ = emit.send(json!({"type":"up","up":false,"message":"Run codex login in a terminal, then try again."}));
            return Ok(());
        }
        let reviewer = if auto { "auto_review" } else { "user" };
        let mut opts = json!({"cwd":dir,"approvalsReviewer":reviewer,"config":{"mcp_servers.fastagent":{"command":bridge["command"],"args":bridge["args"],"tool_timeout_sec":660}}});
        let method = if let Some(id) = resume {
            opts["threadId"] = json!(id);
            "thread/resume"
        } else {
            "thread/start"
        };
        let state = match rpc(&mut out, &rx, 3, method, opts) {
            Ok(state) => state,
            Err(e) if method == "thread/resume" && e.kind() == io::ErrorKind::NotFound => {
                let _ = emit.send(json!({"type":"up","up":false,"missing_session":true}));
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        let id = state["thread"]["id"]
            .as_str()
            .ok_or_else(|| io::Error::other("no thread"))?;
        let send = |v| emit.send(v).map_err(|_| io::Error::other("closed"));
        send(json!({"type":"up","up":true,"session":id}))?;
        let mut seq = 3u64;
        let mut turn = String::new();
        let mut last = String::new();
        let mut edits = crate::scripts::Edits::default();
        let mut items = HashMap::<String, Value>::new();
        let mut pending = None::<Approval>;
        let mut queued = VecDeque::<Value>::new();
        let mut stopping = false;
        let mut refused = false;
        loop {
            match input.try_recv() {
                Ok(m) => match text(&m, "type") {
                    "say" if turn.is_empty() => {
                        seq += 1;
                        let mut p = json!({"threadId":id,"input":[{"type":"text","text":m["text"],"text_elements":[]}],"approvalsReviewer":reviewer});
                        if state["approvalPolicy"] == "never" {
                            p["approvalPolicy"] = json!("on-request")
                        }
                        if !matches!(
                            state["sandbox"]["type"].as_str(),
                            Some("workspaceWrite" | "readOnly")
                        ) {
                            p["sandboxPolicy"] = json!({"type":"workspaceWrite","writableRoots":[],"networkAccess":false,"excludeTmpdirEnvVar":false,"excludeSlashTmp":false})
                        }
                        let v = rpc(&mut out, &rx, seq, "turn/start", p)?;
                        turn = text(&v["turn"], "id").into();
                        if turn.is_empty() {
                            return Err(io::Error::other("missing turn id"));
                        }
                        stopping = false;
                        refused = false;
                        last.clear();
                        items.clear();
                    }
                    "stop" if !turn.is_empty() => {
                        stopping = true;
                        if let Some(q) = pending.take() {
                            q.finish(&mut out, &send, false)?;
                        }
                        for request in queued.drain(..) {
                            deny(&mut out, &request)?;
                        }
                        seq += 1;
                        writeln!(
                            out,
                            "{}",
                            json!({"id":seq,"method":"turn/interrupt","params":{"threadId":id,"turnId":turn}})
                        )?;
                    }
                    "answer" if !stopping && pending.as_ref().is_some_and(|q| m["id"] == q.id) => {
                        let allow = m["allow"] == true;
                        refused |= !allow;
                        pending.take().unwrap().finish(&mut out, &send, allow)?;
                    }
                    _ => {}
                },
                Err(mpsc::TryRecvError::Disconnected) => break,
                _ => {}
            }
            let next = if pending.is_none() {
                queued.pop_front()
            } else {
                None
            };
            let m = match next
                .map(Ok)
                .unwrap_or_else(|| rx.recv_timeout(Duration::from_millis(25)))
            {
                Ok(m) => m,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                _ => break,
            };
            let p = &m["params"];
            let kind = text(&m, "method");
            let item = &p["item"];
            if m.get("method").is_none() {
                continue;
            }
            if m.get("id").is_some() {
                let prev = items.get(text(p, "itemId"));
                let reviewable = match kind {
                    "item/commandExecution/requestApproval" => {
                        !text(p, "command").trim().is_empty()
                            && (p["kind"].is_null() || p["kind"] == "command")
                    }
                    "item/fileChange/requestApproval" => {
                        p["grantRoot"].is_null()
                            && prev.is_some_and(|item| {
                                item["type"] == "fileChange"
                                    && item["changes"].as_array().is_some_and(|changes| {
                                        !changes.is_empty()
                                            && changes.iter().all(|c| {
                                                !text(c, "path").is_empty() && c["diff"].is_string()
                                            })
                                    })
                            })
                    }
                    "item/permissions/requestApproval" => reviewable_permissions(&p["permissions"]),
                    "mcpServer/elicitation/request" => reviewable_tool(p),
                    "item/tool/requestUserInput" => {
                        writeln!(out, "{}", json!({"id":m["id"],"result":{"answers":{}}}))?;
                        send(
                            json!({"type":"progress","text":"Codex needs text input. Please answer in your next message."}),
                        )?;
                        continue;
                    }
                    _ => {
                        writeln!(
                            out,
                            "{}",
                            json!({"id":m["id"],"error":{"code":-32601,"message":"Unsupported request"}})
                        )?;
                        continue;
                    }
                };
                if !reviewable
                    || stopping
                    || refused
                    || turn.is_empty()
                    || p["threadId"] != id
                    || p["turnId"] != turn
                {
                    deny(&mut out, &m)?;
                    continue;
                }
                if let Some(current) = &pending {
                    if queued.len() >= 32
                        || current.rpc == m["id"]
                        || queued.iter().any(|r| r["id"] == m["id"])
                    {
                        deny(&mut out, &m)?;
                    } else {
                        queued.push_back(m);
                    }
                    continue;
                }
                let qid = uuid::Uuid::new_v4().to_string();
                let label = crate::acp::visible(
                    &json!({"method":kind,"details":p,"item":prev}).to_string(),
                );
                let Ok(label) = edits.show(&dir, text(p, "command"), label) else {
                    writeln!(
                        out,
                        "{}",
                        json!({"id":m["id"],"result":decision(kind,p,false)})
                    )?;
                    continue;
                };
                send(json!({"type":"ask","id":qid,"text":label}))?;
                pending = Some(Approval {
                    id: qid,
                    rpc: m["id"].clone(),
                    kind: kind.into(),
                    params: p.clone(),
                });
                continue;
            }
            if p["threadId"] != id || turn.is_empty() {
                continue;
            }
            if matches!(kind, "item/started" | "item/completed")
                && p["turnId"] == turn
                && item["id"].is_string()
            {
                if pending
                    .as_ref()
                    .is_some_and(|q| q.params["itemId"] == item["id"])
                {
                    pending.take().unwrap().finish(&mut out, &send, false)?;
                }
                let mut i = 0;
                while i < queued.len() {
                    if queued[i]["params"]["itemId"] == item["id"] {
                        deny(&mut out, &queued.remove(i).unwrap())?;
                    } else {
                        i += 1;
                    }
                }
            }
            match kind {
                "item/started" if p["turnId"] == turn => {
                    edits.remember(&dir, &item["changes"]);
                    items.insert(text(item, "id").into(), item.clone());
                    send(json!({"type":"status","text":item["type"]}))?;
                }
                "item/completed" if p["turnId"] == turn && item["type"] == "agentMessage" => {
                    last = text(item, "text").into();
                }
                "serverRequest/resolved" => {
                    if pending.as_ref().is_some_and(|q| q.rpc == p["requestId"]) {
                        send(json!({"type":"ask_closed","id":pending.take().unwrap().id}))?;
                    }
                    queued.retain(|r| r["id"] != p["requestId"]);
                }
                "turn/completed" if p["turn"]["id"] == turn => {
                    if let Some(q) = pending.take() {
                        q.finish(&mut out, &send, false)?;
                    }
                    for request in queued.drain(..) {
                        deny(&mut out, &request)?;
                    }
                    let ok = p["turn"]["status"] == "completed" && !stopping;
                    if !ok {
                        last = match p["turn"]["error"]["codexErrorInfo"].as_str() {
                            Some("unauthorized") => {
                                "Run codex login in a terminal, then try again."
                            }
                            Some("usageLimitExceeded") => {
                                "Codex has reached its usage limit. Try again later."
                            }
                            _ if stopping => "Stopped.",
                            _ => "Codex could not finish this request.",
                        }
                        .into();
                    }
                    if last.is_empty() {
                        last = if ok { "Done." } else { "Codex stopped." }.into()
                    }
                    send(json!({"type":"reply","text":last,"failed":!ok}))?;
                    turn.clear();
                }
                _ => {}
            }
        }
        Ok(())
    })();
    let _ = child.kill();
    let _ = child.wait();
    result
}
struct Approval {
    id: String,
    rpc: Value,
    kind: String,
    params: Value,
}

impl Approval {
    fn finish(
        self,
        out: &mut ChildStdin,
        send: impl Fn(Value) -> io::Result<()>,
        allow: bool,
    ) -> io::Result<()> {
        let result = decision(&self.kind, &self.params, allow);
        writeln!(out, "{}", json!({"id":self.rpc,"result":result}))?;
        send(json!({"type":"ask_closed","id":self.id}))
    }
}

fn deny(out: &mut ChildStdin, request: &Value) -> io::Result<()> {
    let result = decision(text(request, "method"), &request["params"], false);
    writeln!(out, "{}", json!({"id":request["id"],"result":result}))
}
fn reviewable_permissions(p: &Value) -> bool {
    let Some(obj) = p.as_object() else {
        return false;
    };
    if obj
        .keys()
        .any(|k| !matches!(k.as_str(), "network" | "fileSystem"))
    {
        return false;
    }
    p["network"]["enabled"] == true
        || ["read", "write", "entries"].iter().any(|key| {
            p["fileSystem"][*key]
                .as_array()
                .is_some_and(|items| !items.is_empty())
        })
}

fn reviewable_tool(p: &Value) -> bool {
    if p["mode"] != "form"
        || !p["requestedSchema"]["required"].is_null()
            && !p["requestedSchema"]["required"]
                .as_array()
                .is_some_and(Vec::is_empty)
        || p["_meta"]["codex_approval_kind"] != "mcp_tool_call"
        || !p["_meta"]["tool_params"].is_object()
    {
        return false;
    }
    let server = text(p, "serverName");
    let prefix = format!("Allow the {server} MCP server to run tool \"");
    !server.is_empty()
        && text(p, "message")
            .strip_prefix(&prefix)
            .and_then(|s| s.strip_suffix("\"?"))
            .is_some_and(|tool| !tool.is_empty() && !tool.contains('"'))
}

fn decision(kind: &str, p: &Value, yes: bool) -> Value {
    match kind {
        "item/permissions/requestApproval" => {
            json!({"scope":"turn","permissions":if yes{p["permissions"].clone()}else{json!({})}})
        }
        "mcpServer/elicitation/request" => {
            json!({"action":if yes{"accept"}else{"decline"},"content":if yes{json!({})}else{Value::Null},"_meta":null})
        }
        _ => json!({"decision":if yes{"accept"}else{"decline"}}),
    }
}
