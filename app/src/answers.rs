//! Questions and answers. For now today's server.mjs does the thinking: the prototype starts its own copy, on a port of its
//! own, and that copy ends with it. Nothing here is shown until it arrives, so a slow connection never freezes the panel.
use serde_json::{json, Value};
use std::{env, fs, io::{BufRead, BufReader, Read, Write}, net::TcpStream, path::PathBuf, process::{Child, Command, Stdio}, sync::{atomic::{AtomicBool, Ordering::SeqCst}, mpsc::{channel, Receiver, Sender}, Arc, Mutex}, thread, time::{Duration, Instant}};

/// Doing: it is something to do, not to answer. Step: what is being done now. Ask: fastagent's question to the person, or none any more.
/// Undone: it ended without being done, and why. NoKey: there is nobody to ask yet.
pub enum Part { Text(String), Status(String), Error(String), Doing, Step(String), Ask(Option<Question>), Undone(String), NoKey, End }
pub struct Asked { pub parts: Receiver<Part>, stop: Arc<AtomicBool>, line: Arc<Mutex<Option<TcpStream>>> }
/// Letting go is Stop: the line is cut at once, and with it the answer or the task at the other end.
impl Drop for Asked { fn drop(&mut self) { self.stop.store(true, SeqCst); if let Some(c) = self.line.lock().unwrap().take() { let _ = c.shutdown(std::net::Shutdown::Both); } } }

/// Our own server.mjs. It picks a free port and tells only us, through its output; and it answers only who knows `secret`. So no other
/// program can stand in for it and be handed what the person asked, and no page or program can use it.
struct Server { child: Child, port: Arc<Mutex<Option<u16>>>, secret: String, born: Instant }
static SERVER: Mutex<Option<Server>> = Mutex::new(None);

/// Starts it, or starts it again if it has died (not over and over: a second time only after a few seconds).
pub fn start() -> Result<(), String> {
    let mut s = SERVER.lock().unwrap();
    if let Some(s) = s.as_mut() { if matches!(s.child.try_wait(), Ok(None)) || s.born.elapsed() < Duration::from_secs(3) { return Ok(()); } }
    let file = env::var_os("ORBIT_SERVER").map(PathBuf::from)
        .or_else(|| fs::canonicalize(env::current_exe().ok()?).ok()?.ancestors().map(|d| d.join("server.mjs")).find(|f| f.is_file())).ok_or("server.mjs isn't here, so there is nobody to ask")?;
    let mut r = [0u8; 24]; fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut r)).map_err(|e| e.to_string())?; let secret: String = r.iter().map(|b| format!("{b:02x}")).collect();
    let mut child = Command::new("node").arg(&file).env("ORBIT_BABY_PORT", "0").env("ORBIT_BABY_INSIDE", "1").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "Orbit needs Node.js for its answers, and it isn't installed.".into() } else { format!("Orbit's server can't start: {e}") })?;
    // Not in its environment, which other programs of the person's can read.
    child.stdin.as_mut().expect("piped").write_all(format!("{secret}\n").as_bytes()).map_err(|e| e.to_string())?;
    let port = Arc::new(Mutex::new(None)); let (p, out) = (port.clone(), child.stdout.take().expect("piped"));
    thread::spawn(move || { for l in BufReader::new(out).lines().map_while(Result::ok) { if let Some(n) = l.strip_prefix("orbit-baby on http://127.0.0.1:").and_then(|n| n.parse().ok()) { *p.lock().unwrap() = Some(n); } } *p.lock().unwrap() = None; });
    *s = Some(Server { child, port, secret, born: Instant::now() }); Ok(())
}
/// It ends by itself when its input does, and takes the agent it started along; if it doesn't, it is ended.
pub fn stop() { if let Some(mut s) = SERVER.lock().unwrap().take() { drop(s.child.stdin.take()); for _ in 0..75 { if !matches!(s.child.try_wait(), Ok(None)) { return; } thread::sleep(Duration::from_millis(20)); } let _ = s.child.kill(); let _ = s.child.wait(); } }
/// A line to it, with the start of a request written: `what` is its method and path.
fn call(what: &str) -> Result<TcpStream, String> {
    start()?;
    for _ in 0..60 {
        let at = SERVER.lock().unwrap().as_ref().and_then(|s| Some(((*s.port.lock().unwrap())?, s.secret.clone())));
        // HTTP/1.0: the answer comes as it is, not in chunks, and ends when the line closes
        if let Some((port, secret)) = at { if let Ok(mut c) = TcpStream::connect(("127.0.0.1", port)) { write!(c, "{what} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nX-Orbit-Token: {secret}\r\n").map_err(|e| e.to_string())?; return Ok(c); } }
        thread::sleep(Duration::from_millis(100));
    }
    Err("Orbit's server didn't start.".into())
}
fn post(path: &str, body: &str) -> Result<TcpStream, String> {
    let mut c = call(&format!("POST {path}"))?; write!(c, "Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()).map_err(|e| e.to_string())?; Ok(c)
}

/// `fresh`: the person put the conversation away, so a harness starts a new one too.
pub fn ask(q: &str, about: Option<&str>, history: &[(String, String)], fresh: bool) -> Asked {
    let (say, parts) = channel(); let stop = Arc::new(AtomicBool::new(false)); let s = stop.clone(); let line = Arc::new(Mutex::new(None)); let l = line.clone();
    let turns: Vec<Value> = history.iter().flat_map(|(q, a)| [json!({ "role": "user", "content": q }), json!({ "role": "assistant", "content": a })]).collect();
    let body = json!({ "q": q, "about": about, "history": turns, "act": true, "fresh": fresh }).to_string();
    thread::spawn(move || { if let Err(e) = post("/api/ask", &body).and_then(|c| talk(c, &say, &s, &l)) { let _ = say.send(Part::Error(e)); } let _ = say.send(Part::End); });
    Asked { parts, stop, line }
}
/// A turn begun on the phone, told as one of our own. Letting go of it is Stop, there too.
pub fn follow(id: u64) -> Asked {
    let (say, parts) = channel(); let stop = Arc::new(AtomicBool::new(false)); let s = stop.clone(); let line = Arc::new(Mutex::new(None)); let l = line.clone();
    thread::spawn(move || { let open = call(&format!("GET /api/follow?id={id}")).and_then(|mut c| { write!(c, "\r\n").map_err(|e| e.to_string())?; Ok(c) });
        if let Err(e) = open.and_then(|c| talk(c, &say, &s, &l)) { let _ = say.send(Part::Error(e)); } let _ = say.send(Part::End); });
    Asked { parts, stop, line }
}
fn talk(c: TcpStream, say: &Sender<Part>, stop: &AtomicBool, line: &Mutex<Option<TcpStream>>) -> Result<(), String> {
    *line.lock().unwrap() = c.try_clone().ok(); if stop.load(SeqCst) { let _ = c.shutdown(std::net::Shutdown::Both); return Ok(()); } let _ = c.set_read_timeout(Some(Duration::from_millis(300)));
    let mut r = BufReader::new(c); let (mut line, mut head) = (vec![], true);
    loop {
        if stop.load(SeqCst) { return Ok(()); }        // dropping the connection stops the model too
        match r.by_ref().read_until(b'\n', &mut line) {
            Ok(0) => return Err("The answer was cut short.".into()),        // a whole one ends with "done"
            Ok(_) if line.last() != Some(&b'\n') => continue,
            Ok(_) => {}
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,      // nothing yet; what came of a line is kept
            Err(e) => return Err(e.to_string()),
        }
        if head { if line == b"\r\n" { head = false; } line.clear(); continue; }
        if let Ok(m) = serde_json::from_slice::<Value>(&line) {
            let t = |k: &str| m[k].as_str().unwrap_or("").to_owned();
            let part = match m["type"].as_str() {
                Some("handoff") => Part::Doing, Some("step") => Part::Step(t("label")), Some("undone") => Part::Undone(t("message")), Some("error") if m["code"] == "no_key" => Part::NoKey,
                Some("question") => Part::Ask(asked(&m["question"], From::Task)), Some("delta") => Part::Text(t("text")), Some("error") => Part::Error(t("message")), Some("status" | "notice") => Part::Status(t("message")), Some("done") => return Ok(()), _ => { line.clear(); continue } }; let last = matches!(part, Part::Error(_) | Part::Undone(_) | Part::NoKey);
            if say.send(part).is_err() || last { return Ok(()); }
        }
        line.clear();
    }
}

/// A question to the person, both kinds from fastagent: about a step of Orbit's own task, or Claude Code's through the chat link.
#[derive(Clone, PartialEq, Debug)]
pub struct Question { pub id: Value, pub text: String, pub from: From, pub who: String, /** Only a part of it: a yes brings the next part. */ pub more: bool }
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum From { Task, Claude }
fn asked(a: &Value, from: From) -> Option<Question> { Some(Question { id: a.get("id")?.clone(), text: a["text"].as_str()?.to_owned(), from, who: a["who"].as_str().unwrap_or(match from { From::Task => "Orbit", From::Claude => "Claude Code" }).to_owned(), more: a["more"] == true }) }
/// A turn begun on the phone: which, what was asked, and whether the conversation was started afresh with it.
#[derive(Clone, PartialEq, Debug)]
pub struct Remote { pub id: u64, pub q: String, pub fresh: bool }
/// Follows the server's events for as long as the program runs. Only changes are sent; a lost line means nothing is asked.
pub fn events() -> Receiver<(Option<Question>, Option<Remote>)> {
    let (say, hear) = channel();
    thread::spawn(move || { let mut last = (None, None); loop {
        if let Ok(mut c) = call("GET /api/events") {
            if write!(c, "\r\n").is_ok() {
                for l in BufReader::new(c).lines() {
                    let Ok(l) = l else { break }; let Some(now) = l.strip_prefix("data: ").map(event) else { continue };
                    if now != last { last = now.clone(); if say.send(now).is_err() { return; } }
                }
            }
        }
        if last.0.take().is_some() && say.send((None, last.1.clone())).is_err() { return; }
        thread::sleep(Duration::from_secs(3));
    } });
    hear
}
fn event(state: &str) -> (Option<Question>, Option<Remote>) {
    let Ok(v) = serde_json::from_str::<Value>(state) else { return (None, None) }; let r = &v["remote"];
    (asked(&v["claude"]["ask"], From::Claude), r["id"].as_u64().map(|id| Remote { id, q: r["q"].as_str().unwrap_or("").to_owned(), fresh: r["fresh"] == true }))
}
/// The person's own yes or no. Says whether it got there: a no that is lost must not look like one that was given.
pub fn answer(q: &Question, allow: bool) -> Receiver<bool> {
    let (say, hear) = channel(); let body = json!({ "id": q.id, "allow": allow }).to_string(); let path = match q.from { From::Task => "/api/task/answer", From::Claude => "/api/claude/answer" };
    thread::spawn(move || { let sent = || -> Option<bool> {
        let c = post(path, &body).ok()?; c.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let mut l = String::new(); BufReader::new(c).read_line(&mut l).ok()?; Some(l.contains(" 200 "))
    }; let _ = say.send(sent().unwrap_or(false)); });
    hear
}

/// Who Orbit thinks with: a model, or a harness (`used` by its short name, in `folder`). `key`: there is a model. `fixed`: a setting Orbit was started with decides which.
#[derive(Clone, Default, Debug)]
pub struct Model { pub harnesses: Vec<(String, String)>, pub used: String, pub harness: String, pub folder: String, pub key: bool, pub ready: bool, pub name: String, pub base: String, pub wrong: String, pub fixed: bool, pub autos: Vec<String>, pub auto: bool }
/// The whole of a short answer.
fn whole(mut c: TcpStream) -> Result<(bool, Value), String> {
    c.set_read_timeout(Some(Duration::from_secs(12))).map_err(|e| e.to_string())?; let mut all = vec![]; c.read_to_end(&mut all).map_err(|_| "Orbit's server didn't answer.")?;
    let all = String::from_utf8_lossy(&all); let (head, body) = all.split_once("\r\n\r\n").ok_or("Orbit's server didn't answer.")?;
    Ok((head.lines().next().is_some_and(|l| l.contains(" 200")), serde_json::from_str(body).map_err(|_| "Orbit's server didn't answer.")?))
}
pub fn model() -> Receiver<Option<Model>> {
    let (say, hear) = channel(); thread::spawn(move || { let got = || -> Result<Model, String> {
        let mut c = call("GET /api/health")?; write!(c, "\r\n").map_err(|e| e.to_string())?; let v = whole(c)?.1; let t = |k: &str| v[k].as_str().unwrap_or("").to_owned();
        let harnesses = v["harnesses"].as_array().into_iter().flatten().filter_map(|h| Some((h["id"].as_str()?.to_owned(), h["name"].as_str()?.to_owned()))).collect(); let key = v["key"] == true; let autos = v["autos"].as_array().into_iter().flatten().filter_map(|a| Some(a.as_str()?.to_owned())).collect();
        Ok(Model { harnesses, used: t("use"), harness: t("harness"), folder: t("folder"), key, ready: key || !t("use").is_empty(), name: t("model"), base: t("baseUrl"), wrong: t("error"), fixed: v["fixed"].is_string(), autos, auto: v["auto"] == true })
    }; let _ = say.send(got().ok()); }); hear
}
/// Keeps a key, or a server of one's own. Gives a remark to show, if any; or what is wrong, and then nothing was changed.
pub fn keep(key: &str, base: &str, model: &str) -> Receiver<Result<String, String>> { put("/api/model", json!({ "key": key, "baseUrl": base, "model": model })) }
/// The same for who answers: a harness in a folder, or "key" for the model there already is.
pub fn behind(used: &str, folder: &str, auto: bool) -> Receiver<Result<String, String>> { put("/api/brain", json!({ "use": used, "folder": folder, "auto": auto })) }
fn put(path: &'static str, body: Value) -> Receiver<Result<String, String>> {
    let (say, hear) = channel(); let body = body.to_string();
    thread::spawn(move || { let r = post(path, &body).and_then(whole).and_then(|(ok, v)| if ok { Ok(v["note"].as_str().unwrap_or("").into()) } else { Err(v["error"].as_str().unwrap_or("It couldn't be saved.").into()) }); let _ = say.send(r); }); hear
}
/// A key, copied or typed where it doesn't belong: it must not go to a model as something to read.
pub fn like_a_key(t: &str) -> bool { let t = t.trim(); t.len() >= 20 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') && ["sk-", "gsk_"].iter().any(|p| t.starts_with(p)) }

/// The little Markdown an answer uses, as Pango markup: **bold**, *slanted*, `code`, "- " lists and headings. Everything else is plain text.
pub fn markup(t: &str) -> String {
    let mut out = vec![]; let mut code = false;
    for l in t.lines() {
        if l.trim_start().starts_with("```") { code = !code; continue; }
        let mut o = String::new();
        if code { o += "<tt>"; safe(l, &mut o); o += "</tt>"; out.push(o); continue; }
        let (l, head) = match l.trim_start_matches('#') { r if r.len() < l.len() && r.starts_with(' ') => (r.trim(), true), _ => (l, false) };
        let l = match l.trim_start().strip_prefix("- ").or(l.trim_start().strip_prefix("* ")) { Some(r) => { o += "  •  "; r } None => l };
        if head { o += "<b>"; } inline(&l.chars().collect::<Vec<_>>(), &mut o); if head { o += "</b>"; } out.push(o);
    }
    out.join("\n")
}
fn safe(t: &str, o: &mut String) { for c in t.chars() { one(c, o); } }
fn one(c: char, o: &mut String) { match c { '&' => *o += "&amp;", '<' => *o += "&lt;", '>' => *o += "&gt;", '\0' => {} c => o.push(c) } }
/// Marks inside marks are read from the outside in, so what is opened last is always closed first. What stands in `code` is left alone,
/// and a mark without its partner (the rest hasn't arrived yet) stays as it is.
fn inline(c: &[char], o: &mut String) {
    let at = |i: usize| c.get(i).copied().unwrap_or(' '); let mut i = 0;
    while i < c.len() {
        let before = if i == 0 { ' ' } else { c[i - 1] };
        if c[i] == '`' { if let Some(n) = c[i + 1..].iter().position(|x| *x == '`').filter(|n| *n > 0) { *o += "<tt>"; for x in &c[i + 1..i + 1 + n] { one(*x, o); } *o += "</tt>"; i += n + 2; continue; } }
        let stars = c[i..].iter().take_while(|x| **x == '*').count();
        if stars > 0 {
            // "2*3*4", "2 * 3" and *args are not marks: one opens before a word and closes after one, and a word doesn't go on next to it
            let n = if stars == 2 { 2 } else { 1 };
            if stars <= 2 && !at(i + n).is_whitespace() && !before.is_alphanumeric() { if let Some(j) = close(c, i + n, n) {
                let t = if n == 2 { "b" } else { "i" }; *o += &format!("<{t}>"); inline(&c[i + n..j], o); *o += &format!("</{t}>"); i = j + n; continue;
            } }
            for _ in 0..stars { o.push('*'); } i += stars; continue;
        }
        one(c[i], o); i += 1;
    }
}
/// Where the `n` stars that end what began before `from` are, `code` skipped.
fn close(c: &[char], from: usize, n: usize) -> Option<usize> {
    let mut i = from;
    while i < c.len() {
        if c[i] == '`' { if let Some(k) = c[i + 1..].iter().position(|x| *x == '`').filter(|k| *k > 0) { i += k + 2; continue; } }
        let s = c[i..].iter().take_while(|x| **x == '*').count(); if s == 0 { i += 1; continue; }
        if s == n && i > from && !c[i - 1].is_whitespace() && !c.get(i + n).is_some_and(|x| x.is_alphanumeric()) { return Some(i); }
        i += s;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{event, like_a_key, markup, From};
    #[test] fn a_question_is_read_from_the_state_and_nothing_else_is_one() {
        let q = event(r#"{"claude":{"ask":{"id":7,"text":"Send it?"}}}"#).0.unwrap(); assert_eq!((q.id.as_i64(), q.text.as_str(), q.from), (Some(7), "Send it?", From::Claude));
        for no in [r#"{"claude":{"ask":null}}"#, r#"{"claude":{"ask":{"text":"no id"}}}"#, r#"{"claude":{"ask":{"id":1}}}"#, "{", ""] { assert_eq!(event(no), (None, None), "{no}"); }
        let r = event(r#"{"remote":{"id":5,"q":"play it","fresh":false}}"#).1.unwrap(); assert_eq!((r.id, r.q.as_str(), r.fresh), (5, "play it", false));
    }
    #[test] fn a_key_is_known_for_one() {
        for yes in ["gsk_0123456789abcdefghij", " sk-ant-api03-abcdef_ghij-klm\n", "sk-or-v1-0123456789abcdef"] { assert!(like_a_key(yes), "{yes}"); }
        for no in ["sk-", "gsk_ is how Groq's keys begin, they say", "a plain sentence", "skateboarding_is_fun_to_do", ""] { assert!(!like_a_key(no), "{no}"); }
    }
    #[test] fn markdown_becomes_safe_markup_even_half_arrived() {
        assert_eq!(markup("**A** <b> & `x`"), "<b>A</b> &lt;b&gt; &amp; <tt>x</tt>");
        assert_eq!(markup("- one\n# Two"), "  •  one\n<b>Two</b>");
        assert_eq!(markup("so **far"), "so **far");
        assert_eq!(markup("**a** and *b*, 2 * 3"), "<b>a</b> and <i>b</i>, 2 * 3");
        assert_eq!(markup("```\na**b\n```"), "<tt>a**b</tt>");
        assert_eq!(markup("Use `*.rs` and `*.py`"), "Use <tt>*.rs</tt> and <tt>*.py</tt>"); assert_eq!(markup("2*3*4 and *args, **kw"), "2*3*4 and *args, **kw");
        assert_eq!(markup("**see `a**b` *now***"), "**see <tt>a**b</tt> *now***"); assert_eq!(markup("**see `a**b` and *that* too**"), "<b>see <tt>a**b</tt> and <i>that</i> too</b>");
    }
    /// Whatever a model writes, the label must take it: 60,000 lines made of the marks themselves.
    #[test] fn any_mess_of_marks_is_markup_pango_takes() {
        let bits = ["*", "**", "***", "`", "```", "a", " ", "b c", "<", ">", "&", "&amp;", "</b>", "\n", "- ", "# ", "_", "é", "\0"]; let mut r = 0x2545_f491_4f6c_dd1du64;
        for _ in 0..60_000 { let mut t = String::new(); for _ in 0..(r % 14 + 1) { r ^= r << 13; r ^= r >> 7; r ^= r << 17; t += bits[(r % bits.len() as u64) as usize]; }
            let m = markup(&t); assert!(gtk4::pango::parse_markup(&m, '\0').is_ok(), "{t:?} → {m:?}"); }
    }
}
