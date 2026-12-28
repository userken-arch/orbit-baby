//! Only fixed categories and decisions go to disk. No command arguments or model text.
use crate::*;
use std::{fs, io::Write, os::unix::fs::OpenOptionsExt, path::PathBuf};
pub(crate) fn state_dir() -> PathBuf {
    let state = config::var("XDG_STATE_HOME");
    (if state.is_empty() {
        PathBuf::from(config::var("HOME")).join(".local/state")
    } else {
        state.into()
    })
    .join("orbit-baby")
}
fn file() -> PathBuf {
    state_dir().join("activity.jsonl")
}
pub fn record(who: &str, what: &str, by: &str) {
    let path = file();
    let _ = fs::create_dir_all(path.parent().unwrap());
    if let Ok(info) = path.symlink_metadata() {
        if !info.is_file() {
            return;
        }
        if info.len() > 1024 * 1024 && fs::rename(&path, path.with_extension("jsonl.1")).is_err() {
            return;
        }
    }
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
    {
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let agent = if config::AGENTS.iter().any(|(_, n)| *n == who) || who == "fastagent" {
            who
        } else {
            "Orbit"
        };
        let line = json!({"at":at,"agent":agent,"mode":if by=="god"{"god"}else{"ask"},"by":by,"what":what});
        let _ = f.write_all(format!("{line}\n").as_bytes());
    }
}
pub fn recent() -> String {
    let mut out = Vec::new();
    let path = file();
    // Count actual steps, even when a rotation split the last twenty across files.
    'files: for source in [&path, &path.with_extension("jsonl.1")] {
        let Ok(bytes) = fs::read(source) else {
            continue;
        };
        for line in bytes.rsplit(|b| *b == b'\n') {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            if !v["kind"].is_null() || !v["what"].is_string() {
                continue;
            }
            out.push(format!(
                "- {} · {} · {}",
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
