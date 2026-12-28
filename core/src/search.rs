use crate::*;
use regex::Regex;
fn clean(s: &str) -> String {
    Regex::new("<[^>]*>")
        .unwrap()
        .replace_all(s, " ")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
pub fn sources(q: &str) -> Result<String, String> {
    let c = http(7)?;
    let base = config::var("ORBIT_BABY_SEARXNG_URL");
    let mut out = Vec::new();
    if !base.is_empty() {
        if let Ok(r) = c
            .get(format!("{}/search", base.trim_end_matches('/')))
            .query(&[("q", q), ("format", "json")])
            .send()
            .and_then(|r| r.json::<Value>())
        {
            for x in r["results"].as_array().into_iter().flatten().take(6) {
                out.push(format!(
                    "{} {} {}",
                    text(x, "title"),
                    text(x, "url"),
                    text(x, "content")
                ))
            }
        }
    } else if regex::Regex::new(r"(?i)\b(news|headlines|latest)\b")
        .unwrap()
        .is_match(q)
    {
        let edition = config::var("ORBIT_BABY_NEWS_EDITION");
        let (gl, lang) = edition.split_once(':').unwrap_or(("US", "en"));
        if let Ok(s) = c
            .get("https://news.google.com/rss/search")
            .query(&[
                ("q", q),
                ("gl", gl),
                ("hl", lang),
                ("ceid", &format!("{gl}:{lang}")),
            ])
            .send()
            .and_then(|r| r.text())
        {
            let re = Regex::new(
                "(?s)<item>.*?<title>(.*?)</title>.*?<link>(.*?)</link>.*?<pubDate>(.*?)</pubDate>",
            )
            .unwrap();
            for m in re.captures_iter(&s).take(8) {
                out.push(format!(
                    "{} {} {}",
                    clean(&m[1]),
                    clean(&m[2]),
                    clean(&m[3])
                ))
            }
        }
    } else if let Ok(s) = c
        .post("https://html.duckduckgo.com/html/")
        .form(&[("q", q)])
        .send()
        .and_then(|r| r.text())
    {
        let re=Regex::new(r#"(?s)class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>.*?class="result__snippet"[^>]*>(.*?)</"#).unwrap();
        for m in re.captures_iter(&s).take(6) {
            out.push(format!(
                "{} {} {}",
                clean(&m[2]),
                clean(&m[1]),
                clean(&m[3])
            ))
        }
    }
    if out.is_empty() {
        let r = c
            .get("https://en.wikipedia.org/w/api.php")
            .query(&[
                ("action", "query"),
                ("list", "search"),
                ("srsearch", q),
                ("format", "json"),
            ])
            .send()
            .and_then(|r| r.json::<Value>())
            .map_err(|_| "Search failed.")?;
        for x in r["query"]["search"]
            .as_array()
            .into_iter()
            .flatten()
            .take(5)
        {
            out.push(format!(
                "Wikipedia: {} {}",
                text(x, "title"),
                clean(text(x, "snippet"))
            ))
        }
    }
    if out.is_empty() {
        return Err("No results.".into());
    }
    Ok(out
        .iter()
        .enumerate()
        .map(|(i, s)| format!("[{}] {}", i + 1, s.chars().take(2000).collect::<String>()))
        .collect::<Vec<_>>()
        .join("\n"))
}
