use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct Driver {
    child: std::process::Child,
    input: Option<std::process::ChildStdin>,
    output: BufReader<std::process::ChildStdout>,
}

impl Driver {
    fn start() -> Self {
        let mut driver = Self::start_with_mode("");
        assert_eq!(driver.next()["up"], true);
        driver
    }

    fn start_with_mode(mode: &str) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_brain-wire"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("FAKE_MODE", mode)
            .spawn()
            .expect("start brain-wire");
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            input: Some(input),
            output,
        }
    }

    fn send(&mut self, value: serde_json::Value) {
        let input = self.input.as_mut().unwrap();
        writeln!(input, "{value}").unwrap();
        input.flush().unwrap();
    }

    fn next(&mut self) -> serde_json::Value {
        let mut line = String::new();
        self.output.read_line(&mut line).expect("read driver event");
        serde_json::from_str(&line).unwrap_or_else(|_| panic!("invalid driver event: {line:?}"))
    }

    fn until(&mut self, kind: &str) -> serde_json::Value {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            assert!(Instant::now() < deadline, "timed out waiting for {kind}");
            let event = self.next();
            if event.get("type").and_then(|v| v.as_str()) == Some(kind) {
                return event;
            }
        }
    }
}

#[test]
fn acp_wire_fails_startup_when_provider_exits() {
    let mut driver = Driver::start_with_mode("die");
    let up = driver.next();
    assert_eq!(up["type"], "up");
    assert_eq!(up["up"], false);
}

#[test]
fn acp_wire_times_out_stalled_startup() {
    let started = Instant::now();
    let mut driver = Driver::start_with_mode("mute");
    let up = driver.next();
    assert_eq!(up["type"], "up");
    assert_eq!(up["up"], false);
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "startup timeout took {:?}",
        started.elapsed()
    );
}

#[test]
fn acp_wire_reports_provider_crash_during_turn() {
    let mut driver = Driver::start_with_mode("crash");
    assert_eq!(driver.next()["up"], true);
    driver.send(serde_json::json!({"type":"say", "text":"crash"}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    assert_eq!(driver.until("reply")["text"], "The provider disconnected.");
}

impl Drop for Driver {
    fn drop(&mut self) {
        drop(self.input.take());
        let _ = self.child.wait();
    }
}

#[test]
fn acp_wire_forwards_unicode_prompt_and_real_provider_reply() {
    let mut driver = Driver::start();
    driver.send(serde_json::json!({"type":"say", "text":"hello — こんにちは ✓"}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    assert_eq!(driver.until("reply")["text"], "Hello ✓");
}

#[test]
fn acp_wire_keeps_message_boundaries_and_ignores_helper_text() {
    let mut driver = Driver::start();
    driver.send(serde_json::json!({"type":"say", "text":"work"}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    let mut progress = Vec::new();
    let reply = loop {
        let event = driver.next();
        if event["type"] == "progress" {
            progress.push(event["text"].as_str().unwrap().to_owned());
        }
        if event["type"] == "reply" {
            break event;
        }
    };
    assert_eq!(progress, vec!["Let me look.", "First thought."]);
    assert_eq!(reply["text"], "The answer.");
}

#[test]
fn acp_wire_shows_permission_and_delivers_refusal_once() {
    let mut driver = Driver::start();
    driver.send(serde_json::json!({"type":"say", "text":"folder"}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    let question = driver.until("ask");
    assert!(question["text"].as_str().unwrap().contains("ls"));
    let id = question["id"].clone();
    driver.send(serde_json::json!({"type":"answer", "id":id, "allow":false}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    assert_eq!(driver.until("ask_closed")["id"], id);
    driver.send(serde_json::json!({"type":"answer", "id":id, "allow":false}));
    assert_eq!(driver.until("accepted")["accepted"], false);
    assert_eq!(
        driver.until("reply")["text"],
        "You said no, so it stopped there."
    );
}

#[test]
fn acp_wire_stop_closes_current_turn_and_allows_a_fresh_turn() {
    let mut driver = Driver::start();
    driver.send(serde_json::json!({"type":"say", "text":"slow"}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    let event = loop {
        let event = driver.next();
        if event["type"] == "status" || event["type"] == "progress" {
            break event;
        }
    };
    assert!(event["text"].is_string());
    driver.send(serde_json::json!({"type":"stop"}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    assert!(driver.until("reply")["text"]
        .as_str()
        .unwrap()
        .starts_with("Stopped."));
    driver.send(serde_json::json!({"type":"say", "text":"hello again"}));
    assert_eq!(driver.until("accepted")["accepted"], true);
    assert_eq!(driver.until("reply")["text"], "Hello ✓");
}

#[test]
fn changed_request_invalidates_the_old_question() {
    let mut driver = Driver::start();
    driver.send(serde_json::json!({"type":"say","text":"changes"}));
    let question = driver.until("ask");
    assert_eq!(driver.until("ask_closed")["id"], question["id"]);
    driver.send(serde_json::json!({"type":"answer","id":question["id"],"allow":true}));
    assert_eq!(driver.until("accepted")["accepted"], false);
}
