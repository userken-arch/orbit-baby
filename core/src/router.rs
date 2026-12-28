//! OpenCode free model selection. Shares bench.jsonl and router.json with harness/router.mjs.
use crate::text;
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MIN: u64 = 60_000;
const DAY: u64 = 1440 * MIN;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn free(id: &str) -> bool {
    let Some((pool, name)) = id.split_once('/') else {
        return false;
    };
    if name.trim().is_empty() {
        return false;
    }
    match pool {
        "opencode" => name.ends_with("-free") || name == "big-pickle",
        "openrouter" => name.ends_with(":free"),
        "nvidia" | "ifm" => true,
        _ => false,
    }
}
fn short(id: &str) -> &str {
    id.rsplit('/').next().unwrap_or(id)
}
fn reason(s: &str) -> Option<&'static str> {
    static RULES: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
        [
            (r"per.?day", "limit"),
            (r"per.?min|too many requests|\b429\b|rate.?limit", "busy"),
            (r"usage limit|quota|insufficient (credit|balance|fund)|\b402\b", "limit"),
            (r"not found for account|(model|function).{0,80}(not found|not supported|unavailable|no longer)|no endpoints|\b(401|403|404|410)\b", "gone"),
            (r"provider|upstream|overloaded|unavailable|gateway|timed? ?out|fetch failed|ECONN|\b5\d\d\b","error")
        ]
        .map(|(pattern, why)| (Regex::new(&format!("(?i){pattern}")).unwrap(), why))
        .into()
    });
    RULES
        .iter()
        .find(|(r, _)| r.is_match(s))
        .map(|(_, why)| *why)
}

fn scores(dir: &Path) -> HashMap<String, f64> {
    let mut rows: HashMap<String, VecDeque<(f64, bool)>> = HashMap::new();
    let Ok(file) = fs::File::open(dir.join("bench.jsonl")) else {
        return HashMap::new();
    };
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(r) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if r["shell"] == true {
            continue;
        }
        let name = match text(&r, "name") {
            "auto" if r["models"].as_array().is_some_and(|a| a.len() == 1) => {
                r["models"][0].as_str().unwrap_or_default()
            }
            id => id,
        };
        if !free(name) {
            continue;
        }
        let Some(ms) = r["ms"].as_f64().filter(|x| *x >= 0.) else {
            continue;
        };
        let a = rows.entry(name.into()).or_default();
        if a.len() == 18 {
            a.pop_front();
        }
        a.push_back((ms, r["ok"] == true));
    }
    rows.into_iter()
        .map(|(id, mut samples)| {
            let a = samples.make_contiguous();
            a.sort_by(|x, y| x.0.total_cmp(&y.0));
            let passed = a.iter().filter(|(_, ok)| *ok).count();
            // Count one extra pass and failure so a lucky first run doesn't dominate.
            let share = (passed + 1) as f64 / (a.len() + 2) as f64;
            let cost = if passed == 0 {
                f64::INFINITY
            } else {
                a[a.len() / 2].0 / 1000. + 180. * (1. - share)
            };
            (id, cost)
        })
        .collect()
}

fn model_config(v: &Value) -> Option<&Value> {
    v["configOptions"]
        .as_array()?
        .iter()
        .find(|c| c["category"] == "model")
}
pub struct Router {
    dir: PathBuf,
    key: String,
    own: String,
    pub model: String,
    available: Vec<String>,
    tried: HashSet<String>,
    pending: Option<String>,
    confirmed: bool,
    pub deadline: Option<Instant>,
    pub cancelling: bool,
    pub acted: bool,
    notice: String,
}
impl Router {
    pub fn new(session: &Value, dir: PathBuf) -> Option<Self> {
        let c = model_config(session)?;
        let own = c["currentValue"].as_str()?;
        let key = c["id"].as_str()?;
        if !free(own) || key.is_empty() {
            return None;
        }
        let mut available = Vec::new();
        for group in c["options"].as_array()? {
            let entries = group["options"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(std::slice::from_ref(group));
            for entry in entries {
                let id = text(entry, "value");
                if free(id) {
                    available.push(id.to_owned())
                }
            }
        }
        if available.is_empty() {
            return None;
        }
        Some(Self {
            dir,
            key: key.into(),
            own: own.into(),
            model: own.into(),
            available,
            tried: HashSet::new(),
            pending: None,
            confirmed: false,
            deadline: None,
            cancelling: false,
            acted: false,
            notice: String::new(),
        })
    }
    fn load(&self) -> Value {
        fs::read(self.dir.join("router.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .filter(Value::is_object)
            .unwrap_or(json!({}))
    }
    fn save(&self, v: Value) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.dir)?;
        writeln!(file, "{v}")?;
        file.persist(self.dir.join("router.json"))?;
        Ok(())
    }
    fn failed(&mut self, id: &str, why: &str, t: u64) {
        self.tried.insert(id.into());
        let mut all = self.load();
        let pool = id.split('/').next().unwrap();
        let (key, delay, times) = if why == "limit" {
            match pool {
                "opencode" => (pool, 60 * MIN, 1),
                "openrouter" => (pool, DAY - t % DAY, 1),
                "ifm" => (pool, 30 * MIN, 1),
                _ => (id, 10 * MIN, 1),
            }
        } else {
            let count = all[id]["times"].as_u64().unwrap_or(0).saturating_add(1);
            let base = match why {
                "busy" => 2,
                "slow" => 15,
                _ => 5,
            };
            let delay = if why == "gone" {
                DAY
            } else {
                (base << (count - 1).min(9)).min(360u64) * MIN
            };
            (id, delay, count)
        };
        all[key] = json!({"why":why,"times":times,"until":t+delay});
        let _ = self.save(all);
        if key == pool {
            self.tried.extend(
                self.available
                    .iter()
                    .filter(|x| x.starts_with(&format!("{pool}/")))
                    .cloned(),
            );
        }
    }
    fn pick(&self, t: u64) -> Result<String, String> {
        let scores = scores(&self.dir);
        let rests = self.load();
        let mut best = None;
        let mut cost = f64::INFINITY;
        let mut next = None;
        for id in &self.available {
            let pool = id.split('/').next().unwrap();
            let score = scores.get(id).copied().unwrap_or(if id == &self.own {
                150.
            } else {
                f64::INFINITY
            });
            if !score.is_finite() {
                continue;
            }
            let until = [pool, id]
                .map(|k| rests[k]["until"].as_u64().unwrap_or(0))
                .into_iter()
                .max()
                .unwrap();
            if until > t {
                next = Some(next.map_or((until, id), |old| std::cmp::min(old, (until, id))));
                continue;
            }
            let score = score + if pool == "openrouter" { 30. } else { 0. };
            if !self.tried.contains(id) && score < cost {
                cost = score;
                best = Some(id.clone());
            }
        }
        best.ok_or_else(|| match next {
            Some((until, id)) => format!(
                "{}No free model can answer now. Try {} again in about {} min.",
                self.notice,
                short(id),
                (until - t).div_ceil(MIN)
            ),
            None => format!("{}No free model could answer.", self.notice),
        })
    }
    pub fn begin(&mut self) {
        self.confirmed = false;
        self.tried.clear();
        self.notice.clear();
        self.acted = false;
        self.cancelling = false;
    }
    pub fn switching(&self) -> bool {
        self.pending.is_some()
    }
    pub fn select(&mut self, session: &str) -> Result<Option<Value>, String> {
        // A confirmed change already selected this prompt's model.
        if std::mem::take(&mut self.confirmed) {
            self.deadline = Some(Instant::now() + Duration::from_secs(30));
            return Ok(None);
        }
        let to = self.pick(now())?;
        if to != self.model {
            self.pending = Some(to.clone());
            self.deadline = Some(Instant::now() + Duration::from_secs(10));
            return Ok(Some(
                json!({"method":"session/set_config_option","params":{"sessionId":session,"configId":self.key,"value":to}}),
            ));
        }
        self.deadline = Some(Instant::now() + Duration::from_secs(30));
        Ok(None)
    }
    pub fn switched(&mut self, message: &Value) -> Result<Option<String>, String> {
        let to = self.pending.take().unwrap();
        if message["error"].is_object() && message["error"]["code"] != -32000 {
            self.failed(&to, "error", now());
            return Ok(None);
        }
        let confirmed = model_config(&message["result"])
            .is_some_and(|c| c["id"] == self.key && c["currentValue"] == to);
        if !confirmed {
            return Err("OpenCode did not confirm the selected free model.".into());
        }
        self.confirmed = true;
        self.model = to;
        Ok(Some(format!(
            "{}Going on with {}.",
            self.notice,
            short(&self.model)
        )))
    }
    pub fn retry(&mut self, message: &Value, has_answer: bool) -> bool {
        self.deadline = None;
        let slow = std::mem::take(&mut self.cancelling);
        if message["result"]["stopReason"] == "end_turn" && (!slow || has_answer) {
            let mut all = self.load();
            if all.as_object_mut().unwrap().remove(&self.model).is_some() {
                let _ = self.save(all);
            }
            return false;
        }
        if message["error"]["code"] == -32000 {
            return false;
        }
        let why = if slow
            && (message["result"]["stopReason"] == "cancelled"
                || message["error"].is_object()
                || message["result"]["stopReason"] == "end_turn")
        {
            "slow"
        } else if let Some(why) = reason(text(&message["error"], "message")) {
            why
        } else {
            return false;
        };
        self.failed(&self.model.clone(), why, now());
        let words = match why {
            "limit" => "reached its free limit",
            "busy" => "is too busy",
            "gone" => "isn't available",
            "slow" => "didn't answer",
            _ => "had a problem",
        };
        self.notice = format!("{} {words}. ", short(&self.model));
        !self.acted
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (tempfile::TempDir, Router) {
        let dir = tempfile::tempdir().unwrap();
        let session = json!({"configOptions":[{"id":"choice","category":"model","currentValue":"opencode/a-free","options":[{"options":[{"value":"opencode/a-free"},{"value":"nvidia/good"},{"value":"openrouter/paid"}]},{"value":"openrouter/x:free"}]}]});
        let router = Router::new(&session, dir.path().into()).unwrap();
        (dir, router)
    }
    #[test]
    fn only_known_free_names_and_recognized_errors() {
        for id in [
            "opencode/big-pickle",
            "opencode/a-free",
            "openrouter/z/a:free",
            "nvidia/a/b",
            "ifm/a",
        ] {
            assert!(free(id))
        }
        for id in [
            "opencode/paid",
            "openrouter/z/a",
            "nvidia/",
            "unknown/x-free",
            "",
        ] {
            assert!(!free(id))
        }
        for (message, why) in [
            ("Rate limit per-day", "limit"),
            ("HTTP 429", "busy"),
            ("Model not supported", "gone"),
            ("Provider returned error", "error"),
        ] {
            assert_eq!(reason(message), Some(why));
        }
        assert_eq!(reason("unrelated"), None);
        let (_dir, mut r) = setup();
        assert!(!r.retry(
            &json!({"error":{"code":-32000,"message":"provider"}}),
            false
        ));
    }
    #[test]
    fn ranks_recent_single_model_results_and_excludes_zero_passes() {
        let (dir, r) = setup();
        assert_eq!(r.pick(0).unwrap(), "opencode/a-free");
        let mut f = fs::File::create(dir.path().join("bench.jsonl")).unwrap();
        writeln!(f, "bad row").unwrap();
        for i in 0..6 {
            for (name, ms, ok) in [
                ("opencode/a-free", 40000, true),
                ("nvidia/good", 10000, i < 3),
                ("openrouter/x:free", 15000, true),
            ] {
                writeln!(f, "{}", json!({"name":name,"ms":ms,"ok":ok})).unwrap();
            }
        }
        assert_eq!(r.pick(0).unwrap(), "opencode/a-free");
        for _ in 0..18 {
            for row in [
                json!({"name":"opencode/a-free","ms":5,"ok":false}),
                json!({"name":"auto","models":["nvidia/good"],"ms":1000,"ok":true}),
                json!({"name":"auto","models":["nvidia/good","ifm/a"],"ms":1,"ok":false}),
                json!({"name":"nvidia/good","shell":true,"ms":1,"ok":false}),
            ] {
                writeln!(f, "{row}").unwrap();
            }
        }
        assert_eq!(r.pick(0).unwrap(), "nvidia/good");
        assert_eq!(
            scores(dir.path())["nvidia/good"],
            1. + 180. * (1. - 19. / 20.)
        );
        assert!(scores(dir.path())["opencode/a-free"].is_infinite());
    }
    #[test]
    fn cooldowns_expire_double_and_clear_on_success() {
        let (_dir, mut r) = setup();
        r.failed("openrouter/x:free", "limit", DAY / 2);
        assert_eq!(r.load()["openrouter"]["until"], DAY);
        r.failed("opencode/a-free", "limit", 100);
        r.begin();
        assert!(r.pick(100).unwrap_err().contains("60 min"));
        assert!(r.pick(100 + 60 * MIN).is_ok());
        r.model = "nvidia/good".into();
        for delay in [15, 30, 60, 120, 240, 360, 360] {
            r.failed("nvidia/good", "slow", 0);
            assert_eq!(r.load()["nvidia/good"]["until"], delay * MIN);
        }
        assert!(!r.retry(&json!({"result":{"stopReason":"end_turn"}}), true));
        assert!(r.load()["nvidia/good"].is_null());
    }
    #[test]
    fn wrong_switch_confirmation_fails_closed() {
        let (_dir, mut r) = setup();
        r.pending = Some("nvidia/good".into());
        assert!(r.switched(&json!({"result":{"configOptions":[{"id":"choice","category":"model","currentValue":"openrouter/paid"}]}})).is_err());
    }
}
