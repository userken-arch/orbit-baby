//! Test-only adapter. The app passes a real executable to the same transport.
use std::{
    io::{BufRead, Write},
    process::Command,
    thread,
};
fn main() {
    let tmp = tempfile::tempdir().unwrap();
    let mut cmd = Command::new("node");
    cmd.env_clear()
        .env("HOME", tmp.path())
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("FAKE_LOG", tmp.path().join("fake.log"))
        .env("FAKE_MODE", std::env::var("FAKE_MODE").unwrap_or_default())
        .arg(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../dev/fake-acp.mjs"));
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if let Ok(value) = serde_json::from_str(&line) {
                if tx.send(value).is_err() {
                    break;
                }
            }
        }
    });
    orbit_core::acp::serve(
        cmd,
        orbit_core::acp::Start {
            folder: tmp.path(),
            servers: serde_json::json!([]),
            resume: None,
            route: false,
            used: Default::default(),
            note: Box::new(String::new),
            timeout: std::time::Duration::from_secs(2),
        },
        rx,
        |value| {
            println!("{value}");
            let _ = std::io::stdout().flush();
        },
    );
}
