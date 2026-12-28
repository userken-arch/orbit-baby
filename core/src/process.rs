//! Keep one process group per peer. The app closes the server's stdin on
//! exit, including when the worker using that peer is blocked on a question.
use serde_json::Value;
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read},
    os::unix::process::CommandExt,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, LazyLock, Mutex},
    thread,
};

type Children = HashMap<u32, Child>;
static CHILDREN: LazyLock<Mutex<Option<Children>>> =
    LazyLock::new(|| Mutex::new(Some(HashMap::new())));

pub struct Process(u32);

impl Process {
    pub fn start(cmd: &mut Command) -> io::Result<(Self, ChildStdin, mpsc::Receiver<Value>)> {
        let mut state = CHILDREN.lock().unwrap();
        let children = state
            .as_mut()
            .ok_or_else(|| io::Error::other("Orbit is closing"))?;
        let mut child = cmd
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let id = child.id();
        let input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        children.insert(id, child);
        drop(state);
        Ok((Self(id), input, lines(output)))
    }
}

fn finish(mut child: Child) {
    // The leader is still ours and has not been waited on. Its process group
    // cannot have been recycled for an unrelated application.
    unsafe {
        libc::killpg(child.id() as libc::pid_t, libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl Drop for Process {
    fn drop(&mut self) {
        let mut state = CHILDREN.lock().unwrap();
        if let Some(child) = state.as_mut().and_then(|map| map.remove(&self.0)) {
            finish(child);
        }
    }
}

pub fn shutdown() {
    let mut state = CHILDREN.lock().unwrap();
    if let Some(children) = state.take() {
        for child in children.into_values() {
            finish(child);
        }
    }
}

pub fn lines(stream: impl Read + Send + 'static) -> mpsc::Receiver<Value> {
    let (tx, rx) = mpsc::sync_channel(64);
    thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        loop {
            let mut line = String::new();
            match reader.by_ref().take(16_000_001).read_line(&mut line) {
                Ok(1..=16_000_000) if line.ends_with('\n') => {}
                _ => break,
            }
            if let Ok(v) = serde_json::from_str(&line) {
                if tx.send(v).is_err() {
                    break;
                }
            }
        }
    });
    rx
}

#[test]
fn ignores_invalid_or_incomplete_messages() {
    let events: Vec<_> = lines(&b"bad\n{\"ok\":true}\n{\"ok\":false}"[..])
        .into_iter()
        .collect();
    assert_eq!(events, vec![serde_json::json!({"ok":true})]);
}
