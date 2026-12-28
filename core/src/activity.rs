//! Only fixed categories, timing and random turn IDs go to disk. Never
//! serialize a provider event, a command, an argument or an error message.
use crate::*;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::PathBuf,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

pub(crate) fn state_dir() -> PathBuf {
    let state = config::var("XDG_STATE_HOME");
    (if state.is_empty() {
        PathBuf::from(config::var("HOME")).join(".local/state")
    } else {
        state.into()
    })
    .join("orbit-baby")
}

fn write(entry: &Value) -> std::io::Result<()> {
    let dir = state_dir();
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let path = dir.join("activity.jsonl");
    let line = format!("{entry}\n");
    if let Ok(info) = path.symlink_metadata() {
        if !info.is_file() {
            return Ok(());
        }
        if info.len() + line.len() as u64 > 1024 * 1024 {
            fs::rename(&path, path.with_extension("jsonl.1"))?;
        }
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?
        .write_all(line.as_bytes())
}

pub fn category(tool: &str) -> &'static str {
    match tool {
        "commandExecution" | "Bash" | "bash" | "shell" | "execute" | "terminal" => "Shell command",
        "read" | "Read" => "Read file",
        "write" | "edit" | "fileChange" | "Edit" | "Write" | "MultiEdit" => "File change",
        "webSearch" | "WebSearch" | "search" => "Search",
        "mcpToolCall" => "MCP tool",
        "collabAgentToolCall" => "Helper agent",
        "look" => "Read screen",
        "click" => "Click",
        "type" => "Type",
        "open" => "Open page",
        "key" => "Press key",
        "screenshot" | "send_screenshot_to_phone" => "Screenshot",
        "fill_form" => "Fill form",
        "windows" => "Window",
        "tabs" => "Tab",
        "media" => "Media",
        "scroll" => "Scroll",
        "permission" => "Action request",
        _ => "Tool",
    }
}

struct Step {
    tool: &'static str,
    started: Instant,
    think: Duration,
    waited: Duration,
    by: &'static str,
}

#[derive(Default)]
struct Watch {
    told: HashSet<&'static str>,
    failures: HashMap<&'static str, u32>,
}

impl Watch {
    fn check(&mut self, what: &'static str) -> Option<&'static str> {
        if what != "quiet" && !self.told.insert(what) {
            return None;
        }
        Some(match what {
            "waiting"=>"Still waiting for your Allow or Don't.",
            "quiet"=>"Nothing new from the agent for 30 seconds.",
            "many"=>"25 steps so far. Stop the task if that seems wrong.",
            "repeated"=>"The same kind of step failed twice.",
            "shell"=>"The agent is using fastagent through the shell. Its questions may appear outside Orbit.",
            _=>return None,
        })
    }
}

pub struct Turn {
    id: uuid::Uuid,
    agent: &'static str,
    mode: &'static str,
    started: Instant,
    last: Instant,
    open: HashMap<String, Step>,
    steps: u32,
    bad: u32,
    refused: u32,
    unasked: u32,
    troubles: u32,
    watch: Watch,
}
impl Turn {
    pub fn new(agent: &'static str, auto: bool) -> Self {
        let started = Instant::now();
        let mode = if config::god() {
            "god"
        } else if auto {
            "auto"
        } else {
            "ask"
        };
        Self {
            id: uuid::Uuid::new_v4(),
            agent,
            mode,
            started,
            last: started,
            open: HashMap::new(),
            steps: 0,
            bad: 0,
            refused: 0,
            unasked: 0,
            troubles: 0,
            watch: Watch::default(),
        }
    }
    fn record(&self, mut entry: Value) {
        entry["at"] = json!(SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis());
        entry["agent"] = json!(self.agent);
        entry["mode"] = json!(self.mode);
        entry["turn"] = json!(self.id.to_string());
        let _ = write(&entry);
    }
    pub fn begin(&mut self, id: &str, tool: &str) {
        let label = category(tool);
        let started = Instant::now();
        let entry = self.open.entry(id.into()).or_insert(Step {
            tool: label,
            started,
            think: started.saturating_duration_since(self.last),
            waited: Duration::ZERO,
            by: if self.mode == "auto" { "auto" } else { "rule" },
        });
        if label != "Tool" && label != "Action request" {
            entry.tool = label;
        }
    }
    pub fn decision(&mut self, id: &str, by: &'static str, waited: Duration) {
        if let Some(step) = self.open.get_mut(id) {
            step.by = by;
            step.waited += waited;
        } else {
            // Some peers only send an approval, with no matching tool event.
            self.begin(id, "permission");
            let step = self.open.get_mut(id).unwrap();
            step.by = by;
            step.waited = waited;
            step.started -= waited;
            step.think = step.think.saturating_sub(waited);
            self.end(id, Some(by != "refused"));
        }
    }
    pub fn trouble(&mut self, what: &'static str) -> Option<&'static str> {
        let note = self.watch.check(what)?;
        self.troubles += 1;
        self.record(json!({"kind":"trouble","step":self.steps,"what":what}));
        Some(note)
    }
    pub fn end(&mut self, id: &str, ok: Option<bool>) -> Option<&'static str> {
        let step = self.open.remove(id)?;
        self.last = Instant::now();
        let denied = step.by == "refused";
        let passed = ok == Some(true) && !denied;
        self.steps += 1;
        self.bad += u32::from(!passed);
        self.refused += u32::from(denied);
        self.unasked += u32::from(matches!(step.by, "rule" | "auto" | "god"));
        let mut row = json!({"what":step.tool,"tool":step.tool,"step":self.steps,"by":step.by,
            "ok":passed,"think":step.think.as_millis(),"waited":step.waited.as_millis(),
            "ms":step.started.elapsed().saturating_sub(step.waited).as_millis()});
        if !passed {
            row["error"] = json!(if denied {
                "refused"
            } else if ok.is_none() {
                "not finished"
            } else {
                "step failed"
            });
        }
        self.record(row);
        if !passed && !denied {
            let count = self.watch.failures.entry(step.tool).or_default();
            *count += 1;
            if *count == 2 {
                return self.trouble("repeated");
            }
        }
        if self.steps == 25 {
            return self.trouble("many");
        }
        None
    }
    pub fn finish(&mut self, ok: bool, stopped: bool) -> Option<String> {
        let mut remaining: Vec<_> = self.open.keys().cloned().collect();
        remaining.sort_by_key(|id| self.open[id].started);
        for id in remaining {
            self.end(&id, None);
        }
        let what = if stopped {
            "stopped"
        } else if ok {
            "answered"
        } else {
            "failed"
        };
        self.record(
            json!({"kind":"turn","what":what,"steps":self.steps,"bad":self.bad,
            "troubles":self.troubles,"ms":self.started.elapsed().as_millis()}),
        );
        let count = self.steps - self.refused;
        (self.mode != "ask" && count > 0 && ok && !stopped).then(|| {
            format!(
                "\n\nRan {count} step{}, {} without asking, {} refused. Type /log to see them.",
                if count == 1 { "" } else { "s" },
                self.unasked,
                self.refused
            )
        })
    }
}

pub fn recent() -> String {
    let mut out = Vec::new();
    let path = state_dir().join("activity.jsonl");
    'files: for source in [&path, &path.with_extension("jsonl.1")] {
        use std::io::Read;
        let Ok(file) = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(source)
        else {
            continue;
        };
        let mut bytes = Vec::new();
        if !file.metadata().is_ok_and(|m| m.is_file())
            || file.take(2 * 1024 * 1024).read_to_end(&mut bytes).is_err()
        {
            continue;
        }
        for line in bytes.rsplit(|b| *b == b'\n') {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            if !v["kind"].is_null() || !v["what"].is_string() {
                continue;
            }
            let failure = if v["ok"] == false {
                " · **failed**"
            } else {
                ""
            };
            out.push(format!(
                "- {} · {} · {}{failure}",
                text(&v, "agent"),
                text(&v, "by"),
                text(&v, "what")
            ));
            if out.len() == 20 {
                break 'files;
            }
        }
    }
    if out.is_empty() {
        "Nothing has been logged yet.".into()
    } else {
        out.reverse();
        out.join("\n")
    }
}

#[test]
fn watch_reminds_once_except_after_a_new_silence() {
    let mut w = Watch::default();
    for what in ["waiting", "many", "repeated", "shell"] {
        assert!(w.check(what).is_some());
        assert!(w.check(what).is_none());
    }
    for _ in 0..2 {
        assert!(w.check("quiet").is_some());
    }
    assert_eq!(category("anything the model made up"), "Tool");
}
