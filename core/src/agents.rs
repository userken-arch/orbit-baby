use crate::{hands::Bridge, server::Panel, *};
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc::{self, Receiver, Sender},
    thread,
    time::Instant,
};
const LOST: &str = "The agent disconnected. No action was retried.";
pub struct Session {
    brain: Value,
    send: Sender<Value>,
    recv: Receiver<Value>,
    bridge: Bridge,
}
fn start(b: &Value, fresh: bool) -> Result<Session, String> {
    let agent = text(b, "use");
    let bin = config::program(agent).ok_or("That agent is not installed.")?;
    let dir = PathBuf::from(text(b, "folder"));
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("Choose a folder for this agent.".into());
    }
    let old = config::read("session.json");
    let resume = if !fresh && old["agent"] == agent && old["folder"] == b["folder"] {
        old["id"].as_str().map(str::to_owned)
    } else {
        None
    };
    let bridge = Bridge::new()?;
    let spec = bridge.spec.clone();
    let (send, rx) = mpsc::channel();
    let (tx, recv) = mpsc::channel();
    let auto = b["autos"].as_array().is_some_and(|a| a.contains(&b["use"]));
    let mut cmd = config::command(agent, &bin);
    match agent {
        "claude" => {
            let node = config::program("node").ok_or("Claude's SDK needs Node.")?;
            let mut helper = config::command("claude", &node);
            helper
                .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../harness/claude-helper.mjs"))
                .current_dir(&dir);
            thread::spawn(move || {
                claude(
                    helper,
                    json!({"claude":bin,"cwd":dir,"resume":resume,"auto":auto,"hands":{"command":spec["command"],"args":spec["args"],"asks":true,"env":{}}}),
                    rx,
                    tx,
                )
            });
        }
        "codex" => {
            cmd.arg("app-server").current_dir(&dir);
            thread::spawn(move || {
                let _ = crate::codex::serve(cmd, dir, spec, resume, auto, rx, tx);
            });
        }
        _ => {
            cmd.arg(match agent {
                "gemini" => "--acp",
                "copilot" => "--acp",
                "cursor" => "acp",
                "opencode" => "acp",
                _ => return Err("Unknown agent.".into()),
            });
            if agent == "copilot" {
                cmd.arg("--stdio");
            }
            let route = agent == "opencode" && config::var("ORBIT_ROUTER") != "off";
            thread::spawn(move || {
                acp::serve(
                    cmd,
                    acp::Start {
                        folder: &dir,
                        servers: json!([spec]),
                        resume,
                        route,
                        timeout: Duration::from_secs(20),
                    },
                    rx,
                    move |m| {
                        let _ = tx.send(m);
                    },
                )
            });
        }
    }
    let up = recv
        .recv_timeout(Duration::from_secs(45))
        .map_err(|_| "Agent did not start. Check the CLI login.")?;
    if up["missing_session"] == true {
        config::store("session.json", &Value::Null)?;
        return Err("The earlier session is unavailable. Nothing was sent. Your next request starts a new session.".into());
    }
    if up["up"] != true {
        if let Some(message) = up["message"].as_str() {
            return Err(message.into());
        }
        return Err("Agent failed to start. Check its login and working folder.".into());
    }
    if up["session"].is_string() {
        config::store(
            "session.json",
            &json!({"id":up["session"],"agent":agent,"folder":b["folder"]}),
        )?
    }
    Ok(Session {
        brain: b.clone(),
        send,
        recv,
        bridge,
    })
}
fn claude(mut cmd: Command, setup: Value, rx: Receiver<Value>, tx: Sender<Value>) {
    let Ok(mut child) = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    let mut input = child.stdin.take().unwrap();
    let reader = child.stdout.take().unwrap();
    thread::spawn(move || {
        for line in BufReader::new(reader).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str(&line) {
                if tx.send(v).is_err() {
                    break;
                }
            }
        }
    });
    for v in std::iter::once(setup).chain(rx) {
        if writeln!(input, "{v}").is_err() {
            break;
        }
    }
    drop(input);
    let _ = child.wait();
}
pub fn turn(
    slot: &mut Option<Session>,
    p: &Panel,
    b: &Value,
    q: &str,
    fresh: bool,
) -> Result<String, String> {
    let who = config::AGENTS
        .iter()
        .find(|(id, _)| *id == b["use"])
        .ok_or("Unknown agent")?
        .1;
    if fresh || q == "/new" || slot.as_ref().is_some_and(|s| s.brain != *b) {
        slot.take();
        config::store("session.json", &Value::Null)?;
    }
    if q == "/new" {
        p.send(json!({"type":"delta","text":"Your next message starts a new conversation."}));
        return Ok(who.into());
    }
    p.send(json!({"type":"handoff","goal":q}));
    if slot.is_none() {
        *slot = Some(start(b, fresh)?)
    }
    let s = slot.as_mut().unwrap();
    *s.bridge.current.lock().unwrap() = Some(p.clone());
    let result = drive(s, p, q, who);
    s.bridge.current.lock().unwrap().take();
    if result.is_err() {
        slot.take();
    }
    result
}
fn drive(s: &mut Session, p: &Panel, q: &str, who: &str) -> Result<String, String> {
    let send = |v| s.send.send(v).map_err(|_| LOST.to_string());
    send(json!({"type":"say","text":q}))?;
    let mut stopped = None;
    let mut last = Instant::now();
    let mut refusals = 0;
    let mut pending = std::collections::VecDeque::new();
    loop {
        if stopped.is_none() && p.stopped() {
            send(json!({"type":"stop"}))?;
            stopped = Some(Instant::now())
        }
        if stopped.is_some_and(|t| t.elapsed() > Duration::from_secs(4))
            || last.elapsed() > Duration::from_secs(660)
        {
            return Err("Agent timed out.".into());
        }
        let event = if let Some(v) = pending.pop_front() {
            v
        } else {
            match s.recv.recv_timeout(Duration::from_millis(50)) {
                Ok(v) => v,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                _ => return Err(LOST.into()),
            }
        };
        last = Instant::now();
        match text(&event, "type") {
            "up" if event["up"] == false => return Err(LOST.into()),
            "status" | "progress" => p.step(text(&event, "text")),
            "ask" => {
                let label = if let Some(parts) = event["text"].as_array() {
                    parts
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("\n")
                } else {
                    text(&event, "text").to_owned()
                };
                // Progress for another step does not withdraw this question.
                // A matching close, final reply or connection loss does.
                let mut withdrawn = false;
                let allow = p.review(who, &label, || loop {
                    match s.recv.try_recv() {
                        Ok(v) => {
                            if matches!(text(&v, "type"), "status" | "progress" | "accepted") {
                                continue;
                            }
                            withdrawn = matches!(text(&v, "type"), "reply" | "up")
                                || v["type"] == "ask_closed" && v["id"] == event["id"];
                            pending.push_back(v);
                            if withdrawn || pending.len() >= 128 {
                                return false;
                            }
                        }
                        Err(mpsc::TryRecvError::Empty) => return true,
                        Err(mpsc::TryRecvError::Disconnected) => return false,
                    }
                });
                if withdrawn {
                    continue;
                }
                if !allow {
                    refusals += 1
                }
                if refusals >= 3 {
                    let _ = send(json!({"type":"stop"}));
                    return Err("Stopped after repeated refusals.".into());
                }
                if !p.stopped() {
                    send(json!({"type":"answer","id":event["id"],"allow":allow}))?;
                }
            }
            "reply" => {
                if event["failed"] == true {
                    return Err(text(&event, "text").into());
                }
                p.send(json!({"type":"delta","text":event["text"]}));
                return Ok(event["model"].as_str().unwrap_or(who).to_owned());
            }
            _ => {}
        }
    }
}
