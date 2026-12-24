//! Questions and answers. For now today's server.mjs does the thinking: the prototype starts its own copy, on a port of its
//! own, and that copy ends with it. Nothing here is shown until it arrives, so a slow connection never freezes the panel.
use serde_json::{json, Value};
use std::{env, fs, io::{BufRead, BufReader, Read, Write}, net::TcpStream, path::PathBuf, process::{Child, Command, Stdio}, sync::{atomic::{AtomicBool, Ordering::SeqCst}, mpsc::{channel, Receiver, Sender}, Arc, Mutex}, thread, time::{Duration, Instant}};

pub enum Part { Text(String), Status(String), Error(String), End }
pub struct Asked { pub parts: Receiver<Part>, stop: Arc<AtomicBool> }
impl Drop for Asked { fn drop(&mut self) { self.stop.store(true, SeqCst); } }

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
    let mut child = Command::new("node").arg(&file).env("ORBIT_BABY_PORT", "0").env("ORBIT_BABY_INSIDE", "1").env("ORBIT_TOKEN", &secret).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "Orbit needs Node.js for its answers, and it isn't installed.".into() } else { format!("Orbit's server can't start: {e}") })?;
    let port = Arc::new(Mutex::new(None)); let (p, out) = (port.clone(), child.stdout.take().expect("piped"));
    thread::spawn(move || { for l in BufReader::new(out).lines().map_while(Result::ok) { if let Some(n) = l.strip_prefix("orbit-baby on http://127.0.0.1:").and_then(|n| n.parse().ok()) { *p.lock().unwrap() = Some(n); } } *p.lock().unwrap() = None; });
    *s = Some(Server { child, port, secret, born: Instant::now() }); Ok(())
}
pub fn stop() { if let Some(mut s) = SERVER.lock().unwrap().take() { let _ = s.child.kill(); let _ = s.child.wait(); } }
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

pub fn ask(q: &str, about: Option<&str>, history: &[(String, String)]) -> Asked {
    let (say, parts) = channel(); let stop = Arc::new(AtomicBool::new(false)); let s = stop.clone();
    let turns: Vec<Value> = history.iter().flat_map(|(q, a)| [json!({ "role": "user", "content": q }), json!({ "role": "assistant", "content": a })]).collect();
    let body = json!({ "q": q, "about": about, "history": turns, "route": false }).to_string();
    thread::spawn(move || { if let Err(e) = talk(&body, &say, &s) { let _ = say.send(Part::Error(e)); } let _ = say.send(Part::End); });
    Asked { parts, stop }
}
fn talk(body: &str, say: &Sender<Part>, stop: &AtomicBool) -> Result<(), String> {
    let c = post("/api/ask", body)?; let _ = c.set_read_timeout(Some(Duration::from_millis(300)));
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
            let part = match m["type"].as_str() { Some("delta") => Part::Text(t("text")), Some("error") => Part::Error(t("message")), Some("status" | "notice") => Part::Status(t("message")), Some("done") => return Ok(()), _ => { line.clear(); continue } }; let last = matches!(part, Part::Error(_));
            if say.send(part).is_err() || last { return Ok(()); }
        }
        line.clear();
    }
}

/// Claude Code's question to the person, through fastagent's chat link: `None` when nothing is asked (any more).
#[derive(Clone, PartialEq, Debug)]
pub struct Question { pub id: Value, pub text: String }
/// Follows the server's events for as long as the program runs. Only changes are sent; a lost line means nothing is asked.
pub fn questions() -> Receiver<Option<Question>> {
    let (say, hear) = channel();
    thread::spawn(move || { let mut last = None; loop {
        if let Ok(mut c) = call("GET /api/events") {
            if write!(c, "\r\n").is_ok() {
                for l in BufReader::new(c).lines() {
                    let Ok(l) = l else { break }; let Some(q) = l.strip_prefix("data: ").map(question) else { continue };
                    if q != last { last = q.clone(); if say.send(q).is_err() { return; } }
                }
            }
        }
        if last.take().is_some() && say.send(None).is_err() { return; }
        thread::sleep(Duration::from_secs(3));
    } });
    hear
}
fn question(state: &str) -> Option<Question> {
    let v: Value = serde_json::from_str(state).ok()?; let a = &v["claude"]["ask"]; Some(Question { id: a.get("id")?.clone(), text: a["text"].as_str()?.to_owned() })
}
/// The person's own yes or no. Says whether it got there: a no that is lost must not look like one that was given.
pub fn answer(id: Value, allow: bool) -> Receiver<bool> {
    let (say, hear) = channel(); let body = json!({ "id": id, "allow": allow }).to_string();
    thread::spawn(move || { let sent = || -> Option<bool> {
        let c = post("/api/claude/answer", &body).ok()?; c.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let mut l = String::new(); BufReader::new(c).read_line(&mut l).ok()?; Some(l.contains(" 200 "))
    }; let _ = say.send(sent().unwrap_or(false)); });
    hear
}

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
    use super::{markup, question};
    #[test] fn a_question_is_read_from_the_state_and_nothing_else_is_one() {
        let q = question(r#"{"claude":{"ask":{"id":7,"text":"Send it?"}}}"#).unwrap(); assert_eq!((q.id.as_i64(), q.text.as_str()), (Some(7), "Send it?"));
        for no in [r#"{"claude":{"ask":null}}"#, r#"{"claude":{"ask":{"text":"no id"}}}"#, r#"{"claude":{"ask":{"id":1}}}"#, "{", ""] { assert_eq!(question(no), None, "{no}"); }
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
