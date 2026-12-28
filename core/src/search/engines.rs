use super::*;

fn result(url: &str, title: &str, snippet: &str) -> Option<Value> {
    let u = Url::parse(url).ok()?;
    if !matches!(u.scheme(), "http" | "https")
        || !u.username().is_empty()
        || u.password().is_some()
        || title.trim().is_empty()
    {
        return None;
    }
    let domain = u.host_str()?.trim_start_matches("www.");
    Some(
        json!({"url":u.as_str(),"domain":domain,"title":title.chars().take(400).collect::<String>(),"snippet":snippet.chars().take(1200).collect::<String>()}),
    )
}
fn duck(s: &str) -> Vec<Value> {
    if !pages::shallow(s) {
        return vec![];
    }
    let doc = Html::parse_document(s);
    let links = Selector::parse("a.result__a").unwrap();
    let snippets = Selector::parse(".result__snippet").unwrap();
    let snippets: Vec<_> = doc
        .select(&snippets)
        .take(16)
        .map(|n| space(&n.text().collect::<String>()))
        .collect();
    let base = Url::parse("https://duckduckgo.com/").unwrap();
    doc.select(&links)
        .take(16)
        .enumerate()
        .filter_map(|(i, n)| {
            let link = base.join(n.value().attr("href")?).ok()?;
            if link.path() == "/y.js" {
                return None;
            }
            let url = link
                .query_pairs()
                .find(|(k, _)| k == "uddg")
                .map(|(_, v)| v.into_owned())
                .unwrap_or_else(|| link.to_string());
            result(
                &url,
                &space(&n.text().collect::<String>()),
                snippets.get(i).map(String::as_str).unwrap_or(""),
            )
        })
        .take(5)
        .collect()
}
fn web(p: &Panel, c: &Client, q: &str) -> Option<Vec<Value>> {
    let base = config::var("ORBIT_BABY_SEARXNG_URL");
    if base.is_empty() {
        let r = p.fetch(
            c.post("https://html.duckduckgo.com/html/")
                .form(&[("q", q)]),
        )?;
        return Some(duck(&bounded(p, r)?));
    }
    let u = Url::parse(&base).ok()?.join("/search").ok()?;
    let r = p.fetch(c.get(u).query(&[("q", q), ("format", "json")]))?;
    let v: Value = serde_json::from_str(&bounded(p, r)?).ok()?;
    Some(
        v["results"]
            .as_array()?
            .iter()
            .filter_map(|x| {
                result(
                    text(x, "url"),
                    &clean(text(x, "title")),
                    &clean(text(x, "content")),
                )
            })
            .take(5)
            .collect(),
    )
}
fn rss(s: &str) -> Vec<Value> {
    let items = Regex::new(r"(?s)<item>(.*?)</item>").unwrap();
    let tags = Regex::new(r"(?s)<(title|link|source|pubDate)\b[^>]*>(.*?)</[^>]+>").unwrap();
    items
        .captures_iter(s)
        .filter_map(|item| {
            let mut v = json!({});
            for tag in tags.captures_iter(&item[1]) {
                v[&tag[1]] = json!(clean(
                    tag[2]
                        .trim()
                        .trim_start_matches("<![CDATA[")
                        .trim_end_matches("]]>")
                ))
            }
            let source = text(&v, "source");
            let title = text(&v, "title");
            let title = title.strip_suffix(&format!(" - {source}")).unwrap_or(title);
            let date = text(&v, "pubDate").chars().take(22).collect::<String>();
            let snippet = [source, &date]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            let mut row = result(text(&v, "link"), title, &snippet)?;
            row["news"] = json!(true);
            row["domain"] = json!(if source.is_empty() { "news" } else { source });
            Some(row)
        })
        .take(8)
        .collect()
}
fn news(p: &Panel, c: &Client, q: &str, recent: bool) -> Vec<Value> {
    let u = news_url(q, &config::var("ORBIT_BABY_NEWS_EDITION"), recent);
    let retry = recent && u.path() == "/rss/search";
    let Some(s) = p.fetch(c.get(u)).and_then(|r| bounded(p, r)) else {
        return vec![];
    };
    let rows = rss(&s);
    if rows.is_empty() && retry {
        news(p, c, q, false)
    } else {
        rows
    }
}
fn entity(q: &str) -> String {
    static PREFIX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:(?:who|what|when|where|why|how|is|are|was|the|a|an|latest|recent|news|about)\b'?s?\s+)+").unwrap()
    });
    let q = PREFIX.replace(q.trim(), "");
    let mut terms = vec![];
    let mut last = 0;
    for word in q.split_whitespace() {
        if word.starts_with(char::is_uppercase) {
            terms.push(word.trim_end_matches(['?', ',', ':', '!']));
            last = terms.len()
        } else if last > 0 && matches!(word, "of" | "the" | "de" | "da" | "van" | "von") {
            terms.push(word)
        } else {
            break;
        }
    }
    terms[..last].join(" ")
}
fn wiki(p: &Panel, c: &Client, q: &str) -> Vec<Value> {
    let name = entity(q);
    for query in [q, name.as_str()]
        .into_iter()
        .take(if name.is_empty() || name == q { 1 } else { 2 })
    {
        let r = c.get("https://en.wikipedia.org/w/api.php").query(&[
            ("action", "query"),
            ("list", "search"),
            ("srsearch", query),
            ("format", "json"),
            ("srlimit", "3"),
        ]);
        let Some(v) = p
            .fetch(r)
            .and_then(|r| bounded(p, r))
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        else {
            break;
        };
        let terms = words(query, 4);
        let hits: Vec<_> = v["query"]["search"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|x| {
                let title = text(x, "title");
                if terms.is_disjoint(&words(title, 4)) {
                    return None;
                }
                let mut url = Url::parse("https://en.wikipedia.org/wiki/").ok()?;
                url.path_segments_mut()
                    .ok()?
                    .pop_if_empty()
                    .push(&title.replace(' ', "_"));
                result(url.as_str(), title, &clean(text(x, "snippet")))
            })
            .take(3)
            .collect();
        if !hits.is_empty() {
            return hits;
        }
    }
    vec![]
}
pub(super) fn search(c: &Client, q: &str, p: &Panel) -> Vec<Value> {
    if p.stopped() {
        return vec![];
    }
    let current = newsy(q);
    if current {
        let hits = news(p, c, q, true);
        if !hits.is_empty() || p.stopped() {
            return hits;
        }
    }
    let hits = web(p, c, q).unwrap_or_default();
    if !hits.is_empty() || p.stopped() {
        return hits;
    }
    thread::scope(|s| {
        let background = s.spawn(|| wiki(p, c, q));
        let mut latest = if current {
            vec![]
        } else {
            news(p, c, q, false)
        };
        latest.truncate(4);
        merge(vec![background.join().unwrap_or_default(), latest], 6)
    })
}
#[test]
fn parses_providers() {
    let d = duck(
        r#"<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F" class="result__a">A &amp; B</a><div class="result__snippet">Some <b>text</b></div>"#,
    );
    assert_eq!(d[0]["url"], "https://example.com/");
    assert_eq!(d[0]["snippet"], "Some text");
    let r=rss("<item><title>Missing link</title></item><item><title>Event - Press</title><link>https://example.com/story</link><source>Press</source><pubDate>Tue, 15 Dec 2026 14:00:00 GMT</pubDate></item>");
    assert_eq!(r.len(), 1);
    assert_eq!(r[0]["title"], "Event");
    assert_eq!(r[0]["domain"], "Press");
    assert_eq!(entity("Who is Bank of Kenya today?"), "Bank of Kenya");
    assert_eq!(entity("how tall is everest"), "");
}
