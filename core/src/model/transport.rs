//! Retries stay inside a single provider request. Never restart a tool or
//! repeat a partially read answer.
use super::*;
use reqwest::Response;
use std::{io::Read, sync::LazyLock, thread, time::Instant};

impl Provider {
    fn payload(&self, system: &str, messages: &[Value], tools: Option<&[Value]>) -> Value {
        let groq = self.name == "groq";
        let limit = match tools {
            None => config::var("ORBIT_BABY_MAX_TOKENS")
                .parse::<u32>()
                .unwrap_or(950),
            Some(_) if self.anthropic => 16_000,
            Some(_) if groq => 500,
            Some(_) => 2000,
        };
        let mut body = json!({"model":self.model,"messages":messages,"max_tokens":limit,"stream":tools.is_none()});
        if self.anthropic {
            body["system"] = json!(system);
        } else {
            body["messages"]
                .as_array_mut()
                .unwrap()
                .insert(0, json!({"role":"system","content":system}));
            if groq && self.model.to_lowercase().contains("qwen") {
                body["reasoning_format"] = json!("hidden");
            }
            if self.name == "openrouter" {
                body["reasoning"] = json!({"effort":"low","exclude":true});
            }
        }
        if let Some(tools) = tools {
            body["tools"] = Value::Array(tools.iter().map(|tool| {
                if self.anthropic {
                    json!({"name":tool["name"],"description":tool["description"],"input_schema":tool["inputSchema"]})
                } else {
                    json!({"type":"function","function":{"name":tool["name"],"description":tool["description"],"parameters":tool["inputSchema"]}})
                }
            }).collect());
            if self.anthropic {
                body["tool_choice"] = json!({"type":"auto","disable_parallel_tool_use":true});
                body["cache_control"] = json!({"type":"ephemeral"});
                body["output_config"] = json!({"effort":"low"});
            } else {
                body["tool_choice"] = json!(if groq { "required" } else { "auto" });
                body["temperature"] = json!(0.2);
                if groq {
                    body["parallel_tool_calls"] = json!(false);
                }
            }
        }
        body
    }

    pub(super) fn request(
        &self,
        panel: &Panel,
        system: &str,
        messages: &[Value],
        tools: Option<&[Value]>,
    ) -> Result<Response, String> {
        let mut body = self.payload(system, messages, tools);
        let path = if self.anthropic {
            "messages"
        } else {
            "chat/completions"
        };
        let url = format!("{}/{path}", self.base);
        let timeout = config::var("ORBIT_BABY_AGENT_TURN_S")
            .parse::<u64>()
            .unwrap_or(45)
            .clamp(1, 600);
        let client = net::client(timeout)?;
        for attempt in 1..=6 {
            if panel.stopped() {
                return Err("Stopped.".into());
            }
            let request = client.post(&url).headers(self.headers()?).json(&body);
            let response = panel.wait(async { request.send().await })?;
            let delay = match response {
                Ok(r) if r.status().is_success() => return Ok(r),
                Ok(r) => {
                    let code = r.status().as_u16();
                    let after = r
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| s.parse().ok());
                    let mut bytes = Vec::new();
                    let _ = panel.body(r).take(4096).read_to_end(&mut bytes);
                    let error = String::from_utf8_lossy(&bytes).to_ascii_lowercase();
                    if let Some(cap) =
                        smaller_limit(&error, body["max_tokens"].as_u64().unwrap_or(0))
                    {
                        body["max_tokens"] = json!(cap);
                        continue;
                    }
                    retry_delay(code, &error, after, attempt)?
                }
                Err(err) if attempt <= 2 && (err.is_connect() || err.is_timeout()) => {
                    attempt as f64
                }
                Err(_) => {
                    return Err(
                        "Could not reach the model. Check the connection and try again.".into(),
                    )
                }
            };
            if attempt == 6 {
                break;
            }
            let note = format!("The model is busy. Trying again in {} s.", delay.ceil());
            if tools.is_some() {
                panel.step(&note)
            } else {
                panel.send(json!({"type":"notice","message":note}));
            }
            let end = Instant::now() + Duration::from_secs_f64(delay + 0.3);
            while Instant::now() < end {
                if panel.stopped() {
                    return Err("Stopped.".into());
                }
                thread::sleep(Duration::from_millis(50));
            }
        }
        Err("The model is still busy. Please try again later.".into())
    }
}

fn smaller_limit(error: &str, old: u64) -> Option<u64> {
    static LIMIT: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"limit:?\s*(\d+)").unwrap());
    if !["too large", "reduce max_tokens", "output tokens per minute"]
        .iter()
        .any(|s| error.contains(s))
    {
        return None;
    }
    let n = LIMIT.captures(error)?[1].parse::<u64>().ok()?;
    let cap = (n.saturating_mul(9) / 10).max(200);
    (cap < old).then_some(cap)
}

// Provider messages can echo credentials or prompts. Only return fixed text.
fn retry_delay(code: u16, error: &str, after: Option<f64>, attempt: u64) -> Result<f64, String> {
    static AFTER: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"try again in ([\d.]+)s").unwrap());
    match code {
        401 | 403 => return Err("The provider refused your key. Check Model settings.".into()),
        402 => return Err("The key has no credit left.".into()),
        429 if ["per day", "tpd", "rpd"].iter().any(|s| error.contains(s)) => {
            return Err("This key's daily limit is used up. Try again tomorrow.".into())
        }
        429 | 500..=599 => {}
        _ if error.contains("tool_use_failed") || error.contains("failed to call a function") => {}
        _ => {
            return Err(format!(
                "Model request failed (HTTP {code}). Check the model and server address."
            ))
        }
    }
    let wait = after
        .or_else(|| AFTER.captures(error)?[1].parse().ok())
        .unwrap_or(attempt as f64);
    if !(0.0..=60.0).contains(&wait) {
        return Err("The provider asked for a longer wait. Try again later.".into());
    }
    Ok(wait)
}

#[test]
fn backoff_has_bounds_and_preserves_private_errors() {
    for code in [401, 402, 403, 404, 429] {
        let e = retry_delay(code, "private per day", None, 1).unwrap_err();
        assert!(!e.contains("private"));
    }
    assert_eq!(retry_delay(429, "try again in 1.5s", None, 1), Ok(1.5));
    assert_eq!(retry_delay(502, "", Some(3.), 1), Ok(3.));
    assert!(retry_delay(429, "", Some(61.), 1).is_err());
    assert!(retry_delay(429, "", Some(f64::NAN), 1).is_err());
    assert_eq!(smaller_limit("too large, limit 1000", 2000), Some(900));
    assert_eq!(smaller_limit("limit 1000", 2000), None);
}

#[test]
fn native_tool_requests_keep_signed_blocks_and_allow_one_call() {
    let model = Provider {
        name: "anthropic",
        anthropic: true,
        key: "".into(),
        base: "".into(),
        model: "fixture".into(),
    };
    let msgs = [json!({"role":"assistant","content":[{"type":"thinking","signature":"fixture"}]})];
    let out = model.payload(
        "system",
        &msgs,
        Some(&[json!({"name":"look","inputSchema":{"type":"object"}})]),
    );
    assert_eq!(out["messages"], json!(msgs));
    assert_eq!(out["tools"][0]["input_schema"]["type"], "object");
    assert_eq!(
        out["tool_choice"],
        json!({"type":"auto","disable_parallel_tool_use":true})
    );
    assert!(out.get("temperature").is_none());
}
