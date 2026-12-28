//! Supplement shell questions with the current contents of recently edited scripts.
use crate::*;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};
#[derive(Default)]
pub struct Edits(HashSet<PathBuf>);
impl Edits {
    pub fn remember(&mut self, dir: &Path, changes: &Value) {
        for v in changes.as_array().into_iter().flatten() {
            if let Some(s) = v["path"].as_str() {
                self.0.insert(dir.join(s));
            }
        }
    }
    pub fn show(&self, dir: &Path, command: &str, mut prompt: String) -> Result<String, ()> {
        let mut seen = HashSet::new();
        for name in command.split(|c: char| c.is_whitespace() || ";|&()<>".contains(c)) {
            let path = dir.join(name.trim_matches(['\'', '"', '`']));
            if !self.0.contains(&path) || !seen.insert(path.clone()) {
                continue;
            }
            let Ok(info) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !info.is_file()
                || info.len() > 36000
                || !path.canonicalize().map_err(|_| ())?.starts_with(dir)
            {
                return Err(());
            }
            let s = fs::read_to_string(&path).map_err(|_| ())?;
            prompt.push_str(&format!(
                "\n\nIn {}\n{}",
                acp::visible(&path.to_string_lossy()),
                acp::visible(&s)
            ));
            if prompt.chars().count() > 36000 {
                return Err(());
            }
        }
        Ok(prompt)
    }
}
#[test]
fn guard_script_is_read_at_approval() {
    let d = tempfile::tempdir().unwrap();
    let mut e = Edits::default();
    e.remember(d.path(), &json!([{"path":"recent.sh"}]));
    fs::write(d.path().join("recent.sh"), "echo new").unwrap();
    assert!(e
        .show(d.path(), "bash ./recent.sh", String::new())
        .unwrap()
        .ends_with("echo new"));
}
