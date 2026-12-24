//! What Orbit is doing, for neighbours on the screen (Kivuli looks up when Orbit needs the person): $XDG_RUNTIME_DIR/orbit-baby.state,
//! one line of JSON, there only while Orbit runs. `pid`: killed outright, Orbit can't remove the file; no such process, no Orbit. The state and nothing else: never what is asked, answered or selected.
use crate::orb::Mood;
use std::{env, fs, path::PathBuf};
fn file() -> Option<PathBuf> { env::var_os("XDG_RUNTIME_DIR").map(|d| PathBuf::from(d).join("orbit-baby.state")) }
pub fn say(m: Mood, panel: bool) {
    let state = match m { Mood::Idle => "idle", Mood::Working => "working", Mood::Done => "done", Mood::NeedsYou(_) => "needs-you" };
    let Some(f) = file() else { return }; let part = f.with_extension("state.part");       // renamed into place: never read half written
    if fs::write(&part, format!("{{\"state\":\"{state}\",\"panel\":{panel},\"pid\":{}}}\n", std::process::id())).is_ok() { let _ = fs::rename(part, f); }
}
pub fn gone() { if let Some(f) = file() { let _ = fs::remove_file(f); } }
