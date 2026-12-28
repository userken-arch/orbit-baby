//! Codex app-server JSON-RPC. Approval decisions are never stored for another request.
use crate::*;
use std::{
    collections::HashMap,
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
        let reviewer = if auto { "auto_review" } else { "user" };
        let mut opts = json!({"cwd":dir,"approvalsReviewer":reviewer,"config":{"mcp_servers.fastagent":{"command":bridge["command"],"args":bridge["args"],"tool_timeout_sec":660}}});
        let method = if let Some(id) = resume {
            opts["threadId"] = json!(id);
            "thread/resume"
        } else {
            "thread/start"
        };
        let state = rpc(&mut out, &rx, 2, method, opts)?;
        let id = state["thread"]["id"]
            .as_str()
            .ok_or_else(|| io::Error::other("no thread"))?;
        let send = |v| emit.send(v).map_err(|_| io::Error::other("closed"));
        send(json!({"type":"up","up":true,"session":id}))?;
        let mut seq = 2u64;
        let mut turn = String::new();
        let mut last = String::new();
        let mut edits = crate::scripts::Edits::default();
        let mut items = HashMap::<String, Value>::new();
        let mut pending = None::<(String, Value, String, Value)>;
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
                        last.clear();
                        items.clear();
                    }
                    "stop" => {
                        seq += 1;
                        writeln!(
                            out,
                            "{}",
                            json!({"id":seq,"method":"turn/interrupt","params":{"threadId":id,"turnId":turn}})
                        )?;
                    }
                    "answer"
                        if pending
                            .as_ref()
                            .is_some_and(|(qid, _, _, _)| m["id"] == *qid) =>
                    {
                        let (qid, rid, kind, params) = pending.take().unwrap();
                        let result = decision(&kind, &params, m["allow"] == true);
                        writeln!(out, "{}", json!({"id":rid,"result":result}))?;
                        send(json!({"type":"ask_closed","id":qid}))?;
                    }
                    _ => {}
                },
                Err(mpsc::TryRecvError::Disconnected) => break,
                _ => {}
            }
            let m = match rx.recv_timeout(Duration::from_millis(25)) {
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
                let allowed = match kind {
                    "item/commandExecution/requestApproval" => {
                        !text(p, "command").is_empty() && p["kind"] != "writeStdin"
                    }
                    "item/fileChange/requestApproval" => {
                        prev.is_some_and(|v| v["changes"].is_array())
                    }
                    "item/permissions/requestApproval" => p["permissions"].is_object(),
                    "mcpServer/elicitation/request" => {
                        p["_meta"]["codex_approval_kind"] == "mcp_tool_call"
                            && p["_meta"]["tool_params"].is_object()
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
                if !allowed
                    || pending.is_some()
                    || turn.is_empty()
                    || p["threadId"] != id
                    || p["turnId"] != turn
                {
                    writeln!(
                        out,
                        "{}",
                        json!({"id":m["id"],"result":decision(kind,p,false)})
                    )?;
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
                pending = Some((qid, m["id"].clone(), kind.into(), p.clone()));
                continue;
            }
            if p["threadId"] != id || turn.is_empty() {
                continue;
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
                "serverRequest/resolved"
                    if pending
                        .as_ref()
                        .is_some_and(|(_, rid, _, _)| *rid == p["requestId"]) =>
                {
                    send(json!({"type":"ask_closed","id":pending.take().unwrap().0}))?;
                }
                "turn/completed" if p["turn"]["id"] == turn => {
                    let ok = p["turn"]["status"] == "completed";
                    if last.is_empty() {
                        last = if ok { "Done." } else { "Codex stopped." }.into()
                    }
                    send(json!({"type":"reply","text":last,"failed":!ok}))?;
                    turn.clear();
                    pending = None;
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
fn decision(kind: &str, p: &Value, yes: bool) -> Value {
    match kind {
        "item/permissions/requestApproval" => {
            json!({"scope":"turn","permissions":if yes{p["permissions"].clone()}else{json!({})}})
        }
        "mcpServer/elicitation/request" => {
            json!({"action":if yes{"accept"}else{"decline"},"content":null,"_meta":null})
        }
        _ => json!({"decision":if yes{"accept"}else{"decline"}}),
    }
}
