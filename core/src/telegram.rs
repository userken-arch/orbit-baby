//! Telegram uses the authenticated local API, just like the desktop.
//! A callback names a single pending approval in a specific private chat.
use crate::*;
use std::{
    io::{BufRead, BufReader},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
const ERROR: &str = "Telegram could not be reached.";
#[derive(Clone)]
pub(crate) struct Bot {
    api: String,
    token: String,
    chat: i64,
    base: String,
    secret: String,
    client: reqwest::blocking::Client,
}
const API: &str = "https://api.telegram.org";
pub(crate) static PHONE: std::sync::OnceLock<Bot> = std::sync::OnceLock::new();
struct Button {
    key: String,
    id: String,
    message: i64,
    label: String,
    more: bool,
}
type Question = Arc<Mutex<Option<Button>>>;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn paired(m: &Value, id: i64) -> bool {
    m["chat"]["id"] == id && m["from"]["id"] == id && m["chat"]["type"] == "private"
}
fn take_button(pending: &Question, c: &Value) -> Option<Button> {
    let mut slot = pending.lock().unwrap();
    let b = slot.as_ref()?;
    let (verb, key) = text(c, "data").split_once(':')?;
    if !matches!(verb, "a" | "d") || b.key != key || c["message"]["message_id"] != b.message {
        return None;
    }
    slot.take()
}
impl Bot {
    fn call(&self, method: &str, body: Value) -> Result<Value, String> {
        let url = format!("{}/bot{}/{method}", self.api, self.token);
        let v = self
            .client
            .post(url)
            .json(&body)
            .send()
            .and_then(|r| r.json::<Value>())
            .map_err(|_| ERROR)?;
        if v["ok"] != true {
            return Err(ERROR.into());
        }
        Ok(v["result"].clone())
    }
    pub(crate) fn photo(
        &self,
        result: &Value,
        stopped: impl Fn() -> bool,
    ) -> Result<Value, String> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use reqwest::blocking::multipart::{Form, Part};
        let failed = "No image could be captured. Do not retry.";
        if result["isError"] == true {
            return Err(failed.into());
        }
        let img = result["content"]
            .as_array()
            .and_then(|a| a.iter().find(|v| v["type"] == "image"))
            .ok_or(failed)?;
        let (mime, filename) = match img["mimeType"].as_str().unwrap_or("image/png") {
            "image/png" => ("image/png", "screen.png"),
            "image/jpeg" => ("image/jpeg", "screen.jpg"),
            "image/webp" => ("image/webp", "screen.webp"),
            _ => return Err(failed.into()),
        };
        let bytes = STANDARD.decode(text(img, "data")).map_err(|_| failed)?;
        if bytes.is_empty() {
            return Err(failed.into());
        }
        for (method, field) in [("sendPhoto", "photo"), ("sendDocument", "document")] {
            if stopped() {
                return Err("Stopped.".into());
            }
            let part = Part::bytes(bytes.clone())
                .file_name(filename)
                .mime_str(mime)
                .map_err(|_| failed)?;
            let form = Form::new()
                .text("chat_id", self.chat.to_string())
                .part(field, part);
            let url = format!("{}/bot{}/{method}", self.api, self.token);
            let reply = self
                .client
                .post(url)
                .multipart(form)
                .send()
                .and_then(|r| r.json::<Value>())
                .map_err(|_| ERROR)?;
            if reply["ok"] == true {
                return Ok(
                    json!({"content":[{"type":"text","text":"Sent to the person's phone."}]}),
                );
            }
            // A timeout may mean the first send succeeded. Only an explicit rejection permits fallback.
            if reply["error_code"] != 400 {
                break;
            }
        }
        Err("Telegram did not accept the image. Do not retry.".into())
    }
    fn dismiss(&self, b: Button, note: &str) {
        let _=self.call("editMessageText",json!({"chat_id":self.chat,"message_id":b.message,"text":format!("{}\n\n{note}",b.label),"reply_markup":{"inline_keyboard":[]}}));
    }
    fn close_question(&self, pending: &Question) {
        let old = pending.lock().unwrap().take();
        if let Some(b) = old {
            self.dismiss(b, "Answered or closed.")
        }
    }
    fn say(&self, s: &str) {
        for part in s.chars().collect::<Vec<_>>().chunks(3900) {
            if self
                .call(
                    "sendMessage",
                    json!({"chat_id":self.chat,"text":part.iter().collect::<String>()}),
                )
                .is_err()
            {
                break;
            }
        }
    }
    fn local(&self, path: &str, body: Value) -> Result<reqwest::blocking::Response, String> {
        http(700)?
            .post(format!("{}{path}", self.base))
            .header("X-Orbit-Token", &self.secret)
            .json(&body)
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|_| "Orbit could not take that request.".into())
    }
    fn turn(&self, q: &str, fresh: bool, pending: &Question) -> Result<(), String> {
        let res = self.local(
            "/api/ask",
            json!({"q":q,"from":"phone","act":true,"fresh":fresh}),
        )?;
        let mut answer = String::new();
        let mut progress = None::<i64>;
        let mut previous = String::new();
        let mut shown = None::<std::time::Instant>;
        for l in BufReader::new(res).lines().map_while(Result::ok) {
            let Ok(m) = serde_json::from_str::<Value>(&l) else {
                continue;
            };
            match text(&m, "type") {
                "delta" => answer.push_str(text(&m, "text")),
                "done" => {
                    self.say(&answer);
                    return Ok(());
                }
                "error" | "undone" => return Err(text(&m, "message").into()),
                "step" => {
                    let label = text(&m, "label");
                    if label.is_empty()
                        || label == previous
                        || shown.is_some_and(|t| t.elapsed() < Duration::from_secs(2))
                    {
                        continue;
                    }
                    previous = label.into();
                    shown = Some(std::time::Instant::now());
                    let label = format!("… {}", label.chars().take(1800).collect::<String>());
                    if let Some(id) = progress {
                        let _ = self.call(
                            "editMessageText",
                            json!({"chat_id":self.chat,"message_id":id,"text":label}),
                        );
                    } else if let Ok(msg) = self.call(
                        "sendMessage",
                        json!({"chat_id":self.chat,"text":label,"disable_notification":true}),
                    ) {
                        progress = msg["message_id"].as_i64();
                    }
                }
                "question" => {
                    let q = &m["question"];
                    self.close_question(pending);
                    if q.is_null() {
                        continue;
                    }
                    let key = uuid::Uuid::new_v4().simple().to_string();
                    let msg = format!("{} asks\n{}", text(q, "who"), text(q, "text"));
                    if msg.encode_utf16().count() > 3900 {
                        return Err("Question too long to approve.".into());
                    }
                    let more = q["more"] == true;
                    let buttons = json!([[{"text":if more{"Next part"}else{"Allow"},"callback_data":format!("a:{key}")},{"text":"Don't","callback_data":format!("d:{key}")}]]);
                    let sent=self.call("sendMessage",json!({"chat_id":self.chat,"text":msg,"reply_markup":{"inline_keyboard":buttons}}))?;
                    let message = sent["message_id"].as_i64().ok_or(ERROR)?;
                    *pending.lock().unwrap() = Some(Button {
                        key,
                        id: text(q, "id").into(),
                        message,
                        label: msg,
                        more,
                    });
                }
                _ => {}
            }
        }
        Err("The answer was cut short.".into())
    }
    fn poll(self) {
        let mut offset = 0;
        let since = now().saturating_sub(30);
        let running = Arc::new(AtomicBool::new(false));
        let pending: Question = Default::default();
        let mut fresh = false;
        loop {
            let Ok(updates) = self.call("getUpdates", json!({"offset":offset,"timeout":20,"allowed_updates":["message","callback_query"]})) else {
                thread::sleep(Duration::from_secs(5));
                continue;
            };
            for u in updates.as_array().into_iter().flatten() {
                let Some(id) = u["update_id"].as_u64() else {
                    continue;
                };
                if id < offset {
                    continue;
                }
                offset = id + 1;
                let c = &u["callback_query"];
                let m = &u["message"];
                if c["from"]["id"] == self.chat && c["message"]["chat"]["id"] == self.chat {
                    let data = text(c, "data");
                    let action = take_button(&pending, c);
                    let mut ack = json!({"callback_query_id":c["id"]});
                    if let Some(b) = action {
                        let allow = data.starts_with("a:");
                        let ok = self
                            .local("/api/task/answer", json!({"id":b.id,"allow":allow}))
                            .is_ok();
                        let note = if !ok {
                            "Question closed."
                        } else if !allow {
                            "Refused."
                        } else if b.more {
                            "Next part."
                        } else {
                            "Allowed once."
                        };
                        self.dismiss(b, note);
                    } else {
                        ack["text"] = json!("That question is closed.")
                    }
                    let _ = self.call("answerCallbackQuery", ack);
                    continue;
                }
                if !paired(m, self.chat) || m["date"].as_u64().unwrap_or(0) < since {
                    continue;
                }
                let q = text(m, "text").trim();
                match q {
                    "/stop" => {
                        let _ = self.local("/api/phone/stop", json!({}));
                    }
                    "/help" | "/start" | "" => self.say("Send a request, /stop or /new."),
                    _ if running.load(Ordering::SeqCst) => {
                        self.say("Still working. Use /stop to stop.")
                    }
                    "/new" => {
                        fresh = true;
                        self.say("New conversation.")
                    }
                    _ => {
                        let bot = self.clone();
                        let wait = running.clone();
                        wait.store(true, Ordering::SeqCst);
                        let request = q.to_owned();
                        let slot = pending.clone();
                        thread::spawn(move || {
                            if let Err(e) = bot.turn(&request, fresh, &slot) {
                                bot.say(&e)
                            }
                            bot.close_question(&slot);
                            wait.store(false, Ordering::SeqCst);
                        });
                        fresh = false;
                    }
                }
            }
        }
    }
}
pub fn start(port: u16, secret: String) {
    let c = config::read("telegram.json");
    let Some(chat) = c["chat"].as_i64() else {
        return;
    };
    let token = text(&c, "token").to_string();
    if chat <= 0 || token.is_empty() {
        return;
    }
    thread::spawn(move || {
        if let Ok(client) = http(30) {
            let bot = Bot {
                api: API.into(),
                token,
                chat,
                base: format!("http://127.0.0.1:{port}"),
                secret,
                client,
            };
            if PHONE.set(bot.clone()).is_ok() {
                bot.poll()
            }
        }
    });
}
pub fn setup(mode: &str) -> Result<(), String> {
    if mode == "off" {
        config::store("telegram.json", &Value::Null)?;
        println!("Telegram is off. Restart Orbit.");
        return Ok(());
    }
    if mode != "setup" {
        return Err("Use orbit telegram setup or orbit telegram off.".into());
    }
    println!("Paste the token from BotFather.");
    let mut token = String::new();
    std::io::stdin().read_line(&mut token).map_err(|_| ERROR)?;
    let token = token.trim().to_owned();
    if !regex::Regex::new(r"^\d+:[\w-]{30,}$")
        .unwrap()
        .is_match(&token)
    {
        return Err("Invalid bot token.".into());
    }
    let bot = Bot {
        api: API.into(),
        token,
        chat: 0,
        secret: String::new(),
        base: String::new(),
        client: http(30)?,
    };
    let name = bot.call("getMe", json!({}))?;
    let code = uuid::Uuid::new_v4().simple().to_string()[..10].to_string();
    println!(
        "Send {code} to @{} in a private chat.",
        text(&name, "username")
    );
    let end = now() + 300;
    let mut offset = 0;
    while now() < end {
        let updates = bot.call("getUpdates", json!({"offset":offset,"timeout":20}))?;
        for u in updates.as_array().into_iter().flatten() {
            offset = u["update_id"].as_u64().unwrap_or(0) + 1;
            let m = &u["message"];
            if let Some(id) = m["chat"]["id"].as_i64() {
                if paired(m, id) && text(m, "text").trim() == code {
                    bot.call("getUpdates", json!({"offset":offset,"timeout":0}))?;
                    config::store("telegram.json", &json!({"chat":id,"token":bot.token}))?;
                    println!("Paired. Restart Orbit.");
                    return Ok(());
                }
            }
        }
    }
    Err("Pairing timed out.".into())
}
#[test]
fn paired_private_only() {
    let mut m = json!({"chat":{"id":2,"type":"private"},"from":{"id":2}});
    assert!(paired(&m, 2));
    m["from"]["id"] = json!(3);
    assert!(!paired(&m, 2));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    // Only a loopback endpoint is used, with synthetic image bytes.
    fn fake(replies: Vec<Value>) -> (Bot, thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        let handle = thread::spawn(move || {
            let mut sent = Vec::new();
            for reply in replies {
                let (mut socket, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&socket);
                let mut request = String::new();
                while !request.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut request).unwrap() > 0)
                }
                let size: usize = request
                    .to_lowercase()
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: "))
                    .unwrap()
                    .parse()
                    .unwrap();
                let mut body = vec![0; size];
                reader.read_exact(&mut body).unwrap();
                request.push_str(&String::from_utf8_lossy(&body));
                sent.push(request);
                let body = match reply {
                    Value::String(raw) => raw,
                    other => other.to_string(),
                };
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
            }
            sent
        });
        (
            Bot {
                api,
                token: "fixture".into(),
                chat: 7,
                base: String::new(),
                secret: String::new(),
                client: http(3).unwrap(),
            },
            handle,
        )
    }
    #[test]
    fn progress_and_question_close_reach_the_paired_chat() {
        let events = [
            json!({"type":"step","label":"Reading"}),
            json!({"type":"step","label":"Reading"}),
            json!({"type":"question","question":{"who":"Orbit","id":"q","text":"Continue?"}}),
            json!({"type":"question","question":null}),
            json!({"type":"delta","text":"Finished"}),
            json!({"type":"done"}),
        ];
        let lines = events.iter().map(|m| format!("{m}\n")).collect::<String>();
        let (mut bot, sent) = fake(vec![
            json!(lines),
            json!({"ok":true,"result":{"message_id":1}}),
            json!({"ok":true,"result":{"message_id":2}}),
            json!({"ok":true}),
            json!({"ok":true}),
        ]);
        bot.base = bot.api.clone();
        let pending = Question::default();
        bot.turn("fixture", true, &pending).unwrap();
        assert!(pending.lock().unwrap().is_none());
        let requests = sent.join().unwrap();
        assert!(requests[0].contains("/api/ask"));
        assert!(requests[1].contains("Reading"));
        assert!(requests[2].contains("Continue?"));
        assert!(requests[3].contains("/editMessageText"));
        assert!(requests[3].contains(r#""inline_keyboard":[]"#));
        assert!(requests[4].contains("Finished"));
    }

    #[test]
    fn telegram_image_only_reaches_paired_chat() {
        let (bot, sent) = fake(vec![
            json!({"ok":false,"error_code":400}),
            json!({"ok":true}),
        ]);
        let r = bot
            .photo(
                &json!({"content":[{"type":"image","mimeType":"image/png","data":"UE5HIQ=="}]}),
                || false,
            )
            .unwrap();
        assert_eq!(
            r,
            json!({"content":[{"type":"text","text":"Sent to the person's phone."}]})
        );
        let requests = sent.join().unwrap();
        assert!(requests[0].contains("/botfixture/sendPhoto"));
        assert!(requests[1].contains("/botfixture/sendDocument"));
        for req in requests {
            assert!(req.contains("name=\"chat_id\"\r\n\r\n7\r\n"));
            assert!(req.contains("PNG!"));
        }
    }
    #[test]
    fn ambiguous_failure_is_not_retried() {
        let (bot, sent) = fake(vec![json!({"ok":false,"error_code":502})]);
        let stopped = std::cell::Cell::new(0);
        assert!(bot
            .photo(
                &json!({"content":[{"type":"image","data":"UE5HIQ=="}]}),
                || {
                    stopped.set(stopped.get() + 1);
                    false
                }
            )
            .is_err());
        assert_eq!(stopped.get(), 1);
        assert_eq!(sent.join().unwrap().len(), 1);
    }

    #[test]
    fn telegram_stop_and_invalid_capture_never_upload() {
        let (bot, sent) = fake(vec![]);
        assert!(bot
            .photo(
                &json!({"content":[{"type":"image","data":"UE5HIQ=="}]}),
                || true
            )
            .is_err());
        assert!(bot.photo(&json!({"isError":true}), || false).is_err());
        assert!(sent.join().unwrap().is_empty());
    }
}

#[test]
fn button_is_bound_to_one_message_and_one_decision() {
    let question: Question = Default::default();
    *question.lock().unwrap() = Some(Button {
        key: "xyz".into(),
        id: "a".into(),
        message: 10,
        label: "Fixture".into(),
        more: false,
    });
    let mut c = json!({"data":"a:xyz","message":{"message_id":9}});
    assert!(take_button(&question, &c).is_none());
    c["message"]["message_id"] = json!(10);
    assert_eq!(take_button(&question, &c).unwrap().id, "a");
    assert!(take_button(&question, &c).is_none());
}
