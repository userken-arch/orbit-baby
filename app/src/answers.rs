//! Questions and answers. For now today's server.mjs does the thinking: the prototype starts its own copy, on a port of its
//! own, and that copy ends with it. Nothing here is shown until it arrives, so a slow connection never freezes the panel.
use serde_json::{json, Value};
use std::{env, fs, io::{BufRead, BufReader, Read, Write}, net::TcpStream, path::PathBuf, process::{Child, Command, Stdio}, sync::{atomic::{AtomicBool, Ordering::SeqCst}, mpsc::{channel, Receiver, Sender}, Arc}, thread, time::Duration};

fn port() -> String { env::var("ORBIT_PORT").unwrap_or_else(|_| "7475".into()) }
pub enum Part { Text(String), Status(String), Error(String), End }
pub struct Asked { pub parts: Receiver<Part>, stop: Arc<AtomicBool> }
impl Drop for Asked { fn drop(&mut self) { self.stop.store(true, SeqCst); } }

/// server.mjs: ORBIT_SERVER, or found upwards from this program (it is built inside the checkout).
pub fn start() -> Result<Child, String> {
    let file = env::var_os("ORBIT_SERVER").map(PathBuf::from)
        .or_else(|| fs::canonicalize(env::current_exe().ok()?).ok()?.ancestors().map(|d| d.join("server.mjs")).find(|f| f.is_file())).ok_or("server.mjs isn't here, so there is nobody to ask")?;
    Command::new("node").arg(&file).env("ORBIT_BABY_PORT", port()).env("ORBIT_BABY_INSIDE", "1").stdin(Stdio::piped()).stdout(Stdio::null()).spawn().map_err(|e| format!("can't start node: {e}"))
}

pub fn ask(q: &str, about: Option<&str>, history: &[(String, String)]) -> Asked {
    let (say, parts) = channel(); let stop = Arc::new(AtomicBool::new(false)); let s = stop.clone();
    let turns: Vec<Value> = history.iter().flat_map(|(q, a)| [json!({ "role": "user", "content": q }), json!({ "role": "assistant", "content": a })]).collect();
    let body = json!({ "q": q, "about": about, "history": turns, "route": false }).to_string();
    thread::spawn(move || { if let Err(e) = talk(&body, &say, &s) { let _ = say.send(Part::Error(e)); } let _ = say.send(Part::End); });
    Asked { parts, stop }
}
fn talk(body: &str, say: &Sender<Part>, stop: &AtomicBool) -> Result<(), String> {
    let (mut c, port) = (None, port());
    for _ in 0..40 { match TcpStream::connect(format!("127.0.0.1:{port}")) { Ok(s) => { c = Some(s); break; } Err(_) => thread::sleep(Duration::from_millis(100)) } }
    let mut c = c.ok_or("Orbit's server didn't start")?; let _ = c.set_read_timeout(Some(Duration::from_millis(300)));
    // HTTP/1.0: the answer comes as it is, not in chunks, and ends when the line closes
    write!(c, "POST /api/ask HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()).map_err(|e| e.to_string())?;
    let mut r = BufReader::new(c); let (mut line, mut head) = (vec![], true);
    loop {
        if stop.load(SeqCst) { return Ok(()); }        // dropping the connection stops the model too
        match r.by_ref().read_until(b'\n', &mut line) {
            Ok(0) => return Ok(()),
            Ok(_) if line.last() != Some(&b'\n') => continue,
            Ok(_) => {}
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,      // nothing yet; what came of a line is kept
            Err(e) => return Err(e.to_string()),
        }
        if head { if line == b"\r\n" { head = false; } line.clear(); continue; }
        if let Ok(m) = serde_json::from_slice::<Value>(&line) {
            let t = |k: &str| m[k].as_str().unwrap_or("").to_owned();
            let part = match m["type"].as_str() { Some("delta") => Part::Text(t("text")), Some("error") => Part::Error(t("message")), Some("status" | "notice") => Part::Status(t("message")), _ => { line.clear(); continue } };
            if say.send(part).is_err() { return Ok(()); }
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
        if let Ok(mut c) = TcpStream::connect(format!("127.0.0.1:{}", port())) {
            if write!(c, "GET /api/events HTTP/1.0\r\nHost: 127.0.0.1:{}\r\n\r\n", port()).is_ok() {
                for l in BufReader::new(c).lines() {
                    let Ok(l) = l else { break }; let Some(q) = l.strip_prefix("data: ").map(question) else { continue };
                    if q != last { last = q.clone(); if say.send(q).is_err() { return; } }
                }
            }
        }
        if last.take().is_some() && say.send(None).is_err() { return; }
        thread::sleep(Duration::from_secs(1));
    } });
    hear
}
fn question(state: &str) -> Option<Question> {
    let v: Value = serde_json::from_str(state).ok()?; let a = &v["claude"]["ask"]; Some(Question { id: a.get("id")?.clone(), text: a["text"].as_str()?.to_owned() })
}
/// The person's own yes or no. Says whether it got there: a no that is lost must not look like one that was given.
pub fn answer(id: Value, allow: bool) -> Receiver<bool> {
    let (say, hear) = channel(); let body = json!({ "id": id, "allow": allow }).to_string();
    thread::spawn(move || { let sent = || -> std::io::Result<bool> {
        let mut c = TcpStream::connect(format!("127.0.0.1:{}", port()))?; c.set_read_timeout(Some(Duration::from_secs(5)))?;
        write!(c, "POST /api/claude/answer HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", port(), body.len())?;
        let mut l = String::new(); BufReader::new(c).read_line(&mut l)?; Ok(l.contains(" 200 "))
    }; let _ = say.send(sent().unwrap_or(false)); });
    hear
}

/// The little Markdown an answer uses, as Pango markup: **bold**, `code`, "- " lists and headings. Everything else is plain text.
pub fn markup(t: &str) -> String {
    let safe = t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;"); let mut out = vec![]; let mut code = false;
    for l in safe.lines() {
        if l.trim_start().starts_with("```") { code = !code; continue; }
        if code { out.push(format!("<tt>{l}</tt>")); continue; }
        let (l, head) = match l.trim_start_matches('#') { r if r.len() < l.len() && r.starts_with(' ') => (r.trim(), true), _ => (l, false) };
        let l = match l.trim_start().strip_prefix("- ").or(l.trim_start().strip_prefix("* ")) { Some(r) => format!("  •  {r}"), None => l.to_owned() };
        let l = slanted(&pairs(&pairs(&l, "**", "<b>", "</b>"), "`", "<tt>", "</tt>")); out.push(if head { format!("<b>{l}</b>") } else { l });
    }
    out.join("\n")
}
/// Marks come in twos; one without its partner (the rest hasn't arrived yet) stays as it is.
fn pairs(t: &str, mark: &str, on: &str, off: &str) -> String {
    let p: Vec<&str> = t.split(mark).collect(); let mut o = String::from(p[0]);
    let mut i = 1; while i < p.len() { if i + 1 < p.len() { o += on; o += p[i]; o += off; o += p[i + 1]; i += 2; } else { o += mark; o += p[i]; i += 1; } } o
}

/// *so*: a lone star against a word on both ends. "2 * 3" and half of a "**" are not.
fn slanted(t: &str) -> String {
    let c: Vec<char> = t.chars().collect(); let at = |i: usize| c.get(i).copied().unwrap_or(' '); let alone = |i: usize| c[i] == '*' && at(i + 1) != '*' && (i == 0 || c[i - 1] != '*');
    let (mut o, mut i) = (String::new(), 0);
    while i < c.len() {
        if alone(i) && !at(i + 1).is_whitespace() { if let Some(j) = (i + 2..c.len()).find(|j| alone(*j) && !c[*j - 1].is_whitespace()) { o += "<i>"; o.extend(&c[i + 1..j]); o += "</i>"; i = j + 1; continue; } }
        o.push(c[i]); i += 1;
    }
    o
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
    }
}
