//! Keyless web research for own-key questions.
use crate::{server::Panel, *};
use regex::Regex;
use reqwest::{Client, Response, Url};
use scraper::{Html, Selector};
use std::{collections::HashSet, io::Read, sync::LazyLock, thread};
mod engines;
mod pages;

fn space(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn clean(s: &str) -> String {
    space(
        &Html::parse_fragment(s)
            .root_element()
            .text()
            .collect::<String>(),
    )
}
fn words(s: &str, min: usize) -> HashSet<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= min)
        .map(str::to_lowercase)
        .collect()
}
fn bounded(p: &Panel, r: Response) -> Option<String> {
    let mut data = Vec::new();
    p.body(r.error_for_status().ok()?)
        .take(1_500_000)
        .read_to_end(&mut data)
        .ok()?;
    Some(String::from_utf8_lossy(&data).into_owned())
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

fn newsy(q: &str) -> bool {
    static NEWS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(news|headlines?|breaking|latest|today'?s|this week|current events|happening|top stories)\b").unwrap()
    });
    NEWS.is_match(q)
}
pub fn wanted(q: &str) -> bool {
    static ASK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:(?:hey|ok|okay)[,\s]+)?(?:(?:can|could|would) you\s+|please\s+)*(?:do (?:some |a )?)?(?:research|find out|look into|dig into|investigate|background on|tell me (?:more )?about|(?:what|who) (?:is|are|was|were)\b(?:\s+[^\s\d]|$)|who'?s\b|what'?s (?:the )?(?:latest|news)|any news|learn about|more (?:info|information|about))").unwrap()
    });
    ASK.is_match(q.trim())
        || Regex::new(r"(?i)\b(news|headlines?|latest)\b")
            .unwrap()
            .is_match(q)
}
fn parse_queries(s: &str) -> Option<Vec<String>> {
    let s = Regex::new("(?s)<think>.*?</think>")
        .unwrap()
        .replace_all(s, "");
    let v: Value = serde_json::from_str(s.get(s.find('{')?..=s.rfind('}')?)?).ok()?;
    let mut seen = HashSet::new();
    Some(
        v["queries"]
            .as_array()?
            .iter()
            .filter_map(Value::as_str)
            .map(|s| space(s).chars().take(120).collect::<String>())
            .filter(|s| !s.is_empty() && seen.insert(s.to_lowercase()))
            .take(3)
            .collect(),
    )
}
fn merge(lists: Vec<Vec<Value>>, max: usize) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut rows = vec![];
    for i in 0..lists.iter().map(Vec::len).max().unwrap_or(0) {
        for row in lists.iter().filter_map(|list| list.get(i)) {
            let url = text(row, "url")
                .split(['?', '#'])
                .next()
                .unwrap_or("")
                .trim_end_matches('/');
            if seen.insert(url) {
                rows.push(row.clone());
                if rows.len() == max {
                    return rows;
                }
            }
        }
    }
    rows
}
/// One search during a task: a few results as numbered text, untrusted.
pub fn lookup(p: &Panel, q: &str) -> Result<String, String> {
    let q = space(q).chars().take(120).collect::<String>();
    if q.is_empty() {
        return Err("Give the words to search for.".into());
    }
    p.step(&format!("Searching the web for {}", acp::visible(&q)));
    let mut rows = engines::search(&net::client(7)?, &q, p);
    if p.stopped() {
        return Err("Stopped.".into());
    }
    if rows.is_empty() {
        return Err("No results. Try other words, or open a site.".into());
    }
    rows.truncate(5);
    Ok(rows
        .iter()
        .enumerate()
        .map(|(i, v)| {
            format!(
                "[{}] {}\n{}\n{}",
                i + 1,
                text(v, "title").chars().take(120).collect::<String>(),
                text(v, "url"),
                text(v, "snippet").chars().take(240).collect::<String>()
            )
        })
        .collect::<Vec<_>>()
        .join("\n"))
}
pub fn research(
    p: &Panel,
    m: &config::Provider,
    q: &str,
    b: &Value,
    messages: &[Value],
) -> Result<Option<String>, String> {
    let back = Regex::new(
        r"(?i)\b(it|its|that|this|those|these|they|them|he|she|him|her|more|again|same)\b",
    )
    .unwrap();
    let mut queries = if newsy(q) && !back.is_match(q) {
        vec![q.into()]
    } else {
        p.send(json!({"type":"status","message":"Planning the search…"}));
        m.plan(p, messages)
            .as_deref()
            .and_then(parse_queries)
            .unwrap_or_else(|| vec![q.into()])
    };
    if queries.is_empty() && b["web"] == true {
        queries.push(q.into())
    }
    if queries.is_empty() {
        return Ok(None);
    }
    if p.stopped() {
        return Err("Stopped.".into());
    }
    p.send(json!({"type":"notice","message":format!("Searching for {}",queries.join(", "))}));
    let client = net::client(7)?;
    let lists = thread::scope(|scope| {
        let jobs: Vec<_> = queries
            .iter()
            .map(|q| scope.spawn(|| engines::search(&client, q, p)))
            .collect();
        jobs.into_iter()
            .map(|j| j.join().unwrap_or_default())
            .collect()
    });
    let mut sources = merge(lists, 8);
    if p.stopped() {
        return Err("Stopped.".into());
    }
    p.send(json!({"type":"sources","sources":sources}));
    if sources.is_empty() {
        return Err("No results.".into());
    }
    let words = format!("{} {}", q, queries.join(" "));
    let pages: Vec<_> = sources
        .iter_mut()
        .filter(|v| v["news"] != true)
        .filter_map(|v| {
            let u = Url::parse(text(v, "url")).ok()?;
            pages::eligible(&u).then_some((u, v))
        })
        .take(3)
        .collect();
    if !pages.is_empty() {
        let names = pages
            .iter()
            .map(|(_, v)| text(v, "domain"))
            .collect::<Vec<_>>()
            .join(", ");
        p.send(json!({"type":"notice","message":format!("Reading {names}…")}));
    }
    thread::scope(|scope| {
        for (url, source) in pages {
            let terms = &words;
            scope.spawn(move || {
                if let Some(page) = pages::read(p, url) {
                    source["excerpt"] = json!(pages::excerpt(&page, terms, 1600))
                }
            });
        }
    });
    let context = sources
        .iter()
        .enumerate()
        .map(|(i, v)| {
            format!(
                "[{}] {} ({})\n{}\n{}",
                i + 1,
                text(v, "title"),
                text(v, "domain"),
                text(v, "snippet"),
                text(v, "excerpt")
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    Ok(Some(context))
}
#[test]
fn plans_and_merges() {
    for q in [
        "who is this guy?",
        "can you find out who made this",
        "what's the latest on Hyprland",
        "tell me about him",
    ] {
        assert!(wanted(q), "{q}")
    }
    for q in ["what is 2+2", "write a haiku", "summarise this page"] {
        assert!(!wanted(q), "{q}")
    }
    assert_eq!(
        parse_queries(r#"<think>{}</think>{"queries":["A","a","B   C","D","E"]}"#).unwrap(),
        ["A", "B C", "D"]
    );
    assert_eq!(parse_queries(r#"{"queries":[]}"#), Some(vec![]));
    assert!(parse_queries("invalid").is_none());
    let row = |s: &str| json!({"url":s});
    assert_eq!(
        merge(
            vec![
                vec![row("a/"), row("b")],
                vec![row("a?q"), row("c")],
                vec![row("d")]
            ],
            8
        ),
        [row("a/"), row("d"), row("b"), row("c")]
    );
}
