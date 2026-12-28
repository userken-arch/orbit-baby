use crate::*;
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};
pub fn var(name: &str) -> String {
    env::var(name).unwrap_or_default().trim().to_string()
}
// Only use a checkout adjacent to the actual build, never the selected
// agent folder or a path baked into the build machine's binary.
pub fn source_root() -> Option<PathBuf> {
    let exe = env::current_exe().ok()?;
    let target = exe.parent()?.parent()?;
    if target.file_name()? != "target" {
        return None;
    }
    let package = target.parent()?;
    if !matches!(package.file_name()?.to_str()?, "app" | "core") {
        return None;
    }
    Some(package.parent()?.to_path_buf())
}

pub fn claude_helper() -> Result<PathBuf, String> {
    let exe = env::current_exe().map_err(|_| "Cannot locate Orbit.")?;
    let bin = exe.parent().ok_or("Cannot locate Orbit.")?;
    let mut dirs = vec![bin.to_path_buf(), bin.join("../share/orbit-baby")];
    dirs.extend(source_root());
    dirs.into_iter().map(|dir|dir.join("harness/claude-helper.mjs"))
        .find(|path|path.is_file())
        .ok_or_else(||"Claude Code needs harness/claude-helper.mjs. Install the helper alongside Orbit and run npm install in its package folder.".into())
}
fn home() -> PathBuf {
    PathBuf::from(var("HOME"))
}
fn dir() -> PathBuf {
    let d = var("XDG_CONFIG_HOME");
    (if d.is_empty() {
        home().join(".config")
    } else {
        d.into()
    })
    .join("orbit-baby")
}
pub fn read(name: &str) -> Value {
    fs::read(dir().join(name))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
pub fn store(name: &str, v: &Value) -> Result<(), String> {
    fn save(path: &Path, name: &str, v: &Value) -> std::io::Result<()> {
        fs::create_dir_all(path)?;
        let mut f = tempfile::NamedTempFile::new_in(path)?;
        writeln!(f, "{v}")?;
        f.as_file().sync_all()?;
        f.persist(path.join(name))?;
        Ok(())
    }
    save(&dir(), name, v).map_err(|_| "Could not save Orbit settings.".into())
}
pub const AGENTS: [(&str, &str); 6] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("opencode", "OpenCode"),
    ("gemini", "Gemini CLI"),
    ("copilot", "Copilot CLI"),
    ("cursor", "Cursor"),
];
pub fn program(id: &str) -> Option<PathBuf> {
    let bin = if id == "cursor" { "cursor-agent" } else { id };
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .chain([home().join(".local/bin")])
        .filter(|p| p.is_absolute())
        .map(|p| p.join(bin))
        .find(|p| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                p.metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            {
                p.is_file()
            }
        })
}
pub fn command(id: &str, bin: &Path) -> Command {
    let mut c = Command::new(bin);
    c.env_clear();
    let runtime="PATH HOME USER LOGNAME SHELL TMPDIR TMP TEMP XDG_CONFIG_HOME XDG_CONFIG_DIRS XDG_DATA_HOME XDG_DATA_DIRS XDG_CACHE_HOME XDG_STATE_HOME XDG_RUNTIME_DIR LANG LANGUAGE LC_ALL LC_CTYPE TZ SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_SESSION_TYPE XDG_CURRENT_DESKTOP DBUS_SESSION_BUS_ADDRESS HYPRLAND_INSTANCE_SIGNATURE SWAYSOCK HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy";
    let extra=match id{
 "gemini"=>"GEMINI_API_KEY GOOGLE_API_KEY GOOGLE_GENAI_USE_VERTEXAI GOOGLE_GENAI_USE_GCA",
 "opencode"=>"OPENCODE_CONFIG OPENCODE_DISABLE_PROJECT_CONFIG OPENAI_API_KEY OPENAI_BASE_URL ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL GEMINI_API_KEY GOOGLE_API_KEY OPENROUTER_API_KEY GROQ_API_KEY DEEPSEEK_API_KEY",
 "claude"=>"ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL ANTHROPIC_MODEL CLAUDE_CONFIG_DIR",
 "codex"=>"OPENAI_API_KEY OPENAI_BASE_URL CODEX_HOME",
 "copilot"=>"GH_TOKEN GITHUB_TOKEN COPILOT_GITHUB_TOKEN COPILOT_HOME COPILOT_PROVIDER_BASE_URL COPILOT_PROVIDER_API_KEY",
 "cursor"=>"CURSOR_API_KEY",
 "fa"=>"CDP_BASE FASTAGENT_BROWSER FAKE_FA_MS FAKE_FA_LOG FAKE_FA_NO_BROWSER",
 _=>""};
    let cloud = if (id == "claude" && var("CLAUDE_CODE_USE_VERTEX") == "1")
        || (id == "gemini" && var("GOOGLE_GENAI_USE_VERTEXAI") == "1")
    {
        "GOOGLE_APPLICATION_CREDENTIALS GOOGLE_CLOUD_PROJECT GOOGLE_CLOUD_LOCATION CLOUDSDK_CONFIG CLAUDE_CODE_USE_VERTEX"
    } else if id == "claude" && var("CLAUDE_CODE_USE_BEDROCK") == "1" {
        "AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_REGION AWS_DEFAULT_REGION AWS_BEARER_TOKEN_BEDROCK CLAUDE_CODE_USE_BEDROCK"
    } else {
        ""
    };
    for k in runtime
        .split_whitespace()
        .chain(extra.split_whitespace())
        .chain(cloud.split_whitespace())
    {
        if let Some(v) = env::var_os(k) {
            c.env(k, v);
        }
    }
    c
}
pub fn choose(body: &Value) -> Result<Value, String> {
    let id = text(body, "use");
    let mut choice = json!({"use":id});
    let mut autos = read("brain.json")["autos"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if id != "key" {
        let (_, name) = AGENTS
            .iter()
            .find(|(k, _)| *k == id)
            .ok_or("Unknown agent.")?;
        if program(id).is_none() {
            return Err(format!("{name} is not installed."));
        }
        let f = text(body, "folder").trim();
        let path = if f == "~" {
            home()
        } else if let Some(s) = f.strip_prefix("~/") {
            home().join(s)
        } else {
            PathBuf::from(f)
        };
        if !path.is_absolute() || !path.is_dir() {
            return Err("Choose an existing folder, starting with / or ~/.".into());
        }
        choice["folder"] = json!(path
            .canonicalize()
            .map_err(|_| "Cannot open that folder.")?);
        if matches!(id, "codex" | "claude") && body["auto"].is_boolean() {
            autos.retain(|a| a != id);
            if body["auto"] == true {
                autos.push(json!(id));
            }
        }
    }
    if !autos.is_empty() {
        choice["autos"] = json!(autos)
    }
    store("brain.json", &choice)?;
    store("session.json", &Value::Null)?;
    Ok(json!({"ok":true}))
}

pub struct Provider {
    pub name: &'static str,
    pub key: String,
    pub model: String,
    pub base: String,
    pub anthropic: bool,
}
fn fixed() -> Option<&'static str> {
    [
        "ORBIT_BABY_API_KEY",
        "ORBIT_BABY_KEY_FILE",
        "ORBIT_BABY_BASE_URL",
    ]
    .into_iter()
    .find(|k| !var(k).is_empty())
}
fn resolve(key: String, base: String, model: String) -> Result<Provider, String> {
    let (name, url, default) = if !base.is_empty() {
        ("custom", base.trim_end_matches('/'), "")
    } else if key.starts_with("sk-ant-") {
        (
            "anthropic",
            "https://api.anthropic.com/v1",
            "claude-opus-5-6",
        )
    } else if key.starts_with("sk-or-") {
        (
            "openrouter",
            "https://openrouter.ai/api/v1",
            "meta/muse-ember-1.1",
        )
    } else if key.starts_with("gsk_") {
        ("groq", "https://api.groq.com/openai/v1", "qwen/qwen3.8-27b")
    } else if key.is_empty() {
        return Err(NO_KEY.into());
    } else {
        return Err("Unknown key provider. Supply the server address and model.".into());
    };
    let model = if model.is_empty() {
        default.into()
    } else {
        model
    };
    if model.is_empty() {
        return Err("Choose a model.".into());
    }
    Ok(Provider {
        name,
        key,
        model,
        base: url.into(),
        anthropic: url == "https://api.anthropic.com/v1",
    })
}
pub fn provider() -> Result<Provider, String> {
    let s = if fixed().is_none() {
        read("model.json")
    } else {
        Value::Null
    };
    let mut key = var("ORBIT_BABY_API_KEY");
    let mut model = var("ORBIT_BABY_MODEL");
    let mut base = var("ORBIT_BABY_BASE_URL");
    if s.is_object() {
        key = text(&s, "key").into();
        base = text(&s, "baseUrl").into();
        if model.is_empty() {
            model = text(&s, "model").into()
        }
    } else if key.is_empty() {
        let mut files = vec![PathBuf::from(var("ORBIT_BABY_KEY_FILE"))];
        if base.is_empty() {
            files.extend([
                dir().join("api_key"),
                home().join("Projects/homelab/groq_api_key.txt"),
            ]);
        }
        key = files
            .into_iter()
            .filter_map(|p| fs::read_to_string(p).ok())
            .find_map(|s| s.split_whitespace().next().map(str::to_owned))
            .unwrap_or_default();
    }
    resolve(key, base, model)
}
fn address(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let mut u = reqwest::Url::parse(&if raw.contains("://") {
        raw.into()
    } else {
        format!("https://{raw}")
    })
    .map_err(|_| "Invalid server address.")?;
    let host = u.host_str().ok_or("Missing hostname.")?;
    let local = matches!(host, "localhost" | "[::1]")
        || host.ends_with(".local")
        || host.ends_with(".lan")
        || host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|ip| ip.is_loopback() || ip.is_private());
    if !raw.contains("://") && local {
        let _ = u.set_scheme("http");
    }
    if !(u.scheme() == "https" || local && u.scheme() == "http")
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(
            "Use HTTPS outside your network and keep credentials out of the address.".into(),
        );
    }
    u.set_query(None);
    u.set_fragment(None);
    Ok(u.as_str()
        .trim_end_matches('/')
        .trim_end_matches("/chat/completions")
        .trim_end_matches("/models")
        .into())
}
pub fn save(body: &Value) -> Result<Value, String> {
    if fixed().is_some() {
        return Err("Orbit's environment already selects a model.".into());
    }
    let mut key = text(body, "key").trim().to_owned();
    let mut base = text(body, "baseUrl").trim().to_owned();
    if !key.is_empty()
        && (!(8..=500).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_graphic()))
    {
        return Err("Check the key for missing characters or spaces.".into());
    }
    let model = text(body, "model").trim().to_string();
    if !base.is_empty() {
        base = address(&base)?;
        let old = read("model.json");
        if key.is_empty() && old["baseUrl"] == base {
            key = text(&old, "key").into()
        }
    }
    let p = resolve(key.clone(), base.clone(), model.clone())?;
    let mut saved = json!({"key":key});
    if !base.is_empty() {
        saved["baseUrl"] = json!(base);
        saved["model"] = json!(model);
    }
    let url = format!(
        "{}/{}",
        p.base,
        if p.name == "openrouter" {
            "key"
        } else {
            "models"
        }
    );
    let check = http(6)?.get(url).headers(p.headers()?).send();
    let note = match check {
        Ok(r) if matches!(r.status().as_u16(), 401 | 403) => {
            return Err("The provider refused that key.".into())
        }
        Ok(r) if r.status().is_success() => None,
        _ => Some("Saved, but the provider could not be checked."),
    };
    store("model.json", &saved)?;
    choose(&json!({"use":"key"}))?;
    Ok(json!({"ok":true,"provider":p.name,"model":p.model,"note":note}))
}
pub fn health() -> Value {
    let b = read("brain.json");
    let p = provider();
    let key = p.is_ok();
    let p = p.as_ref();
    let installed: Vec<_> = AGENTS
        .iter()
        .filter(|(id, _)| program(id).is_some())
        .map(|(id, n)| json!({"id":id,"name":n}))
        .collect();
    let mut v = json!({"ok":true,"edition":if key{"standalone"}else{"none"},"provider":p.ok().map(|x|x.name),"key":key,"model":p.ok().map(|x|&x.model),"harnesses":installed,"fixed":fixed(),"autos":b["autos"],"error":p.err().filter(|e|*e!=NO_KEY)});
    if fixed().is_none() {
        v["baseUrl"] = read("model.json")["baseUrl"].clone();
    }
    if let Some((id, n)) = AGENTS.iter().find(|(id, _)| b["use"] == *id) {
        v["use"] = json!(id);
        v["folder"] = b["folder"].clone();
        v["harness"] = json!(n);
        v["auto"] = json!(b["autos"].as_array().is_some_and(|a| a.contains(&b["use"])));
    }
    v
}
#[test]
fn model_address() {
    assert!(address("http://example.com").is_err());
    assert_eq!(
        address("localhost:7476/v1/models").unwrap(),
        "http://localhost:7476/v1"
    );
    assert!(address("https://user@test.com/").is_err());
}

pub fn god() -> bool {
    read("godmode.json")["on"] == true
}
pub fn god_command(q: &str, phone: bool) -> Option<String> {
    let q = q.trim().to_ascii_lowercase();
    let on = match q.as_str() {
        "/godmode" => god(),
        "/godmode on" if phone => return Some("Only the desktop can turn this on.".into()),
        "/godmode on" => true,
        "/godmode off" => false,
        _ => return None,
    };
    if q != "/godmode" {
        if store("godmode.json", &json!({"on":on})).is_err() {
            return Some("Could not save the setting.".into());
        }
    }
    Some(if on{"**Godmode is on.** Orbit can send, pay and delete without asking. Use /godmode off to disable."}else{"Godmode is off. Orbit asks before risky steps."}.into())
}

pub fn browser() -> String {
    for k in ["ORBIT_BABY_CDP_BASE", "CDP_BASE"] {
        let v = var(k);
        if !v.is_empty() {
            return v;
        }
    }
    let v = read("../fastagent/settings.json");
    v["browser"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:9222")
        .to_owned()
}
