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
struct Bot {
    token: String,
    chat: i64,
    base: String,
    secret: String,
    client: reqwest::blocking::Client,
}
type Question = Arc<Mutex<Option<(String, String)>>>;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn paired(m: &Value, id: i64) -> bool {
    m["chat"]["id"] == id && m["from"]["id"] == id && m["chat"]["type"] == "private"
}
impl Bot {
    fn call(&self, method: &str, body: Value) -> Result<Value, String> {
        let url = format!("https://api.telegram.org/bot{}/{method}", self.token);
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
                "question" => {
                    let q = &m["question"];
                    pending.lock().unwrap().take();
                    if q.is_null() {
                        continue;
                    }
                    let key = uuid::Uuid::new_v4().simple().to_string();
                    let msg = format!("{} asks\n{}", text(q, "who"), text(q, "text"));
                    if msg.encode_utf16().count() > 3900 {
                        return Err("Question too long to approve.".into());
                    }
                    *pending.lock().unwrap() = Some((key.clone(), text(q, "id").into()));
                    self.call("sendMessage",json!({"chat_id":self.chat,"text":msg,"reply_markup":{"inline_keyboard":[[{"text":if q["more"]==true{"Next part"}else{"Allow"},"callback_data":format!("a:{key}")},{"text":"Don't","callback_data":format!("d:{key}")}]]}}))?;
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
            let Ok(updates) = self.call("getUpdates", json!({"offset":offset,"timeout":20})) else {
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
                    let action = {
                        let mut slot = pending.lock().unwrap();
                        if slot.as_ref().is_some_and(|(k, _)| {
                            data == format!("a:{k}") || data == format!("d:{k}")
                        }) {
                            slot.take()
                        } else {
                            None
                        }
                    };
                    if let Some((_, id)) = action {
                        let _ = self.local(
                            "/api/task/answer",
                            json!({"id":id,"allow":data.starts_with("a:")}),
                        );
                    }
                    let _ = self.call("answerCallbackQuery", json!({"callback_query_id":c["id"]}));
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
                            slot.lock().unwrap().take();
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
    if token.is_empty() {
        return;
    }
    thread::spawn(move || {
        if let Ok(client) = http(30) {
            Bot {
                token,
                chat,
                base: format!("http://127.0.0.1:{port}"),
                secret,
                client,
            }
            .poll()
        }
    });
}
pub fn setup(mode: &str) -> Result<(), String> {
    if mode == "off" {
        return config::store("telegram.json", &Value::Null);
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
