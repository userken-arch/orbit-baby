use crate::{hands::Bridge, server::Panel, *};
use std::{
    io::Write,
    path::PathBuf,
    process::Command,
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
fn save_id(brain: &Value, id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 4096 || id.chars().any(char::is_control) {
        return Err("The agent supplied an invalid session ID.".into());
    }
    config::store(
        "session.json",
        &json!({"id":id,"agent":brain["use"],"folder":brain["folder"]}),
    )
}

fn start(b: &Value, fresh: bool, p: &Panel) -> Result<Session, String> {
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
            let node = config::program("node").ok_or(
                "Claude Code needs Node. Install Node and run npm install in Orbit’s folder.",
            )?;
            let mut helper = config::command("claude", &node);
            helper.arg(config::claude_helper()?).current_dir(&dir);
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
            let used = bridge.used.clone();
            let offered = bridge.offered.clone();
            let by_name = agent == "opencode";
            let route = agent == "opencode" && config::var("ORBIT_ROUTER") != "off";
            thread::spawn(move || {
                acp::serve(
                    cmd,
                    acp::Start {
                        folder: &dir,
                        servers: json!([spec]),
                        resume,
                        route,
                        used,
                        note: Box::new(move || acp::note(&offered.lock().unwrap(), by_name)),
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
    let until = Instant::now() + Duration::from_secs(65);
    let up = loop {
        if p.stopped() {
            return Err("Stopped.".into());
        }
        match recv.recv_timeout(Duration::from_millis(50)) {
            Ok(v) => break v,
            Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < until => continue,
            Err(_) => return Err("Agent did not start. Check its installation and login.".into()),
        }
    };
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
    if let Some(id) = up["session"].as_str() {
        save_id(b, id)?;
    }
    Ok(Session {
        brain: b.clone(),
        send,
        recv,
        bridge,
    })
}
fn claude(mut cmd: Command, setup: Value, rx: Receiver<Value>, tx: Sender<Value>) {
    let Ok((_child, mut input, events)) = process::Process::start(&mut cmd) else {
        return;
    };
    if writeln!(input, "{setup}").is_err() {
        return;
    }
    loop {
        match rx.try_recv() {
            Ok(m) => {
                if writeln!(input, "{m}").is_err() {
                    return;
                }
            }
            Err(mpsc::TryRecvError::Disconnected) => break,
            Err(mpsc::TryRecvError::Empty) => {}
        }
        match events.recv_timeout(Duration::from_millis(20)) {
            Ok(m) => {
                if tx.send(m).is_err() {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    drop(input);
    let _ = events.recv_timeout(Duration::from_millis(300));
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
    if fresh || slot.as_ref().is_some_and(|s| s.brain != *b) {
        slot.take();
        config::store("session.json", &Value::Null)?;
    }
    p.send(json!({"type":"handoff","goal":q}));
    if slot.is_none() {
        *slot = Some(start(b, fresh, p)?)
    }
    if p.stopped() {
        return Err("Stopped.".into());
    }
    let s = slot.as_mut().unwrap();
    {
        let mut current = s.bridge.current.lock().unwrap();
        s.bridge
            .used
            .store(false, std::sync::atomic::Ordering::SeqCst);
        *current = Some(p.clone());
    }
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
    let mut quiet = false;
    let mut refused_at = None;
    let mut pending = std::collections::VecDeque::new();
    loop {
        if !quiet && last.elapsed() >= Duration::from_secs(30) {
            p.trouble("quiet");
            quiet = true;
        }
        if p.refused() {
            refused_at.get_or_insert_with(Instant::now);
        }
        if stopped.is_none()
            && (p.stopped()
                || refused_at.is_some_and(|at| at.elapsed() >= Duration::from_millis(100)))
        {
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
        quiet = false;
        let step = format!("agent:{}", text(&event, "stepId"));
        match text(&event, "type") {
            "begin" | "did" => {
                let mut log = p.activity.lock().unwrap();
                log.begin(&step, text(&event, "tool"));
                if let Some(by) = match text(&event, "by") {
                    "refused" => Some("refused"),
                    "rule" => Some("rule"),
                    "auto" => Some("auto"),
                    _ => None,
                } {
                    log.decision(&step, by, Duration::ZERO);
                }
                drop(log);
                if event["shell"] == true {
                    p.trouble("shell");
                }
                if event["type"] == "did" {
                    p.completed(&step, event["ok"] == true);
                }
            }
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
                let allow = p.review(who, &step, &label, || loop {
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
                last = Instant::now();
                if withdrawn {
                    continue;
                }
                if !allow {
                    p.refuse();
                }
                if !p.stopped() {
                    send(json!({"type":"answer","id":event["id"],"allow":allow}))?;
                }
            }
            "reply" => {
                // The Claude SDK only learns its ID after starting the first turn.
                if let Some(id) = event["session"].as_str() {
                    if save_id(&s.brain, id).is_err() {
                        p.step("Could not save this session. It may not resume after restart.");
                    }
                }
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
