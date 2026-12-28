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

// Dates and filler words alone still mean "show the headlines". Keep the
// original wording when a topic remains, including digits in names.
fn news_url(q: &str, edition: &str, recent: bool) -> reqwest::Url {
    use std::sync::LazyLock;
    static FILLER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:world|global|international|news|headlines?|breaking|latest|top|today'?s?|current|events?|stories|this|week|what'?s|whats|happening|right|now|the|in|on|of|and|for|me|some|any|give|show|tell|up|yes|yeah|yep|ok|okay|sure|please|pls|just|all|about|get|whats?)\b").unwrap()
    });
    static DATES: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:\d{1,4}(?:st|nd|rd|th)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight|yesterday|morning|evening)\b").unwrap()
    });
    static WORLD: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\b(world|global|international)\b").unwrap());

    let (country, language) = edition.split_once(':').unwrap_or(("US", "en"));
    let words = FILLER.replace_all(q, " ");
    let topic = DATES.replace_all(&words, " ");
    let mut url = reqwest::Url::parse("https://news.google.com/rss").unwrap();
    if topic.chars().any(char::is_alphanumeric) {
        url.set_path("/rss/search");
        let query = if recent {
            format!("{q} when:7d")
        } else {
            q.to_owned()
        };
        url.query_pairs_mut().append_pair("q", &query);
    } else if WORLD.is_match(q) {
        url.set_path("/rss/headlines/section/topic/WORLD");
    }
    url.query_pairs_mut()
        .append_pair("hl", &format!("{language}-{country}"))
        .append_pair("gl", country)
        .append_pair("ceid", &format!("{country}:{language}"));
    url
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
        if let Ok(s) = c
            .get(news_url(q, &edition, true))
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

#[test]
fn news_feeds_match_the_js_reference() {
    let top = news_url("Tuesday December 15 2026 news", "KE:en", true);
    assert_eq!(top.path(), "/rss");
    let world = news_url("yes world headlines", "KE:en", true);
    assert_eq!(world.path(), "/rss/headlines/section/topic/WORLD");
    assert_eq!(
        world.query_pairs().collect::<Vec<_>>(),
        top.query_pairs().collect::<Vec<_>>()
    );
    let params = top
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(params["hl"], "en-KE");
    assert_eq!(params["gl"], "KE");
    assert_eq!(params["ceid"], "KE:en");
    for q in ["latest Kenya finance bill news", "news on café & tea"] {
        let url = news_url(q, "", true);
        assert_eq!(url.path(), "/rss/search");
        let params = url
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(params["q"], format!("{q} when:7d"));
        assert_eq!(params["hl"], "en-US");
        assert_eq!(news_url(q, "", false).query_pairs().next().unwrap().1, q);
    }
}
