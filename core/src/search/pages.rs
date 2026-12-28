//! Result URLs are untrusted. Validate and pin the address of every hop.
use super::*;
use std::net::IpAddr;
use std::time::Instant;

#[test]
fn only_public_articles() {
    for s in [
        "http://localhost:7474/api",
        "http://router/",
        "http://127.1/",
        "http://192.168.1.2",
        "http://[::1]",
        "http://[::ffff:127.0.0.1]/",
        "http://169.254.169.254/",
        "http://100.64.5.1",
        "file:///etc/passwd",
        "https://www.youtube.com/watch?v=1",
        "https://u:p@example.org",
    ] {
        assert!(!eligible(&Url::parse(s).unwrap()), "{s}");
    }
    assert!(eligible(
        &Url::parse("https://en.wikipedia.org/wiki/X").unwrap()
    ));
}
#[test]
fn skip_navigation_and_pick_relevant_paragraphs() {
    let s="<nav>Menu Home</nav><script>var x=1</script><article><h1>Music</h1><p>A long unrelated paragraph about the weather today.</p><p>Music from <strong>Nairobi</strong> includes many styles and artists.</p></article><footer>Footer</footer>";
    let page = readable(s);
    assert!(!page.contains("Menu") && !page.contains("var x") && !page.contains("Footer"));
    assert_eq!(
        excerpt(&page, "Nairobi music", 60),
        "Music from Nairobi includes many styles and artists."
    );
}
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 198 && (18..=19).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 192 && b == 88 && c == 99))
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && a != 0x3fff
        }
    }
}
pub(super) fn eligible(u: &Url) -> bool {
    if !matches!(u.scheme(), "http" | "https") || !u.username().is_empty() || u.password().is_some()
    {
        return false;
    }
    let Some(host) = u.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.');
    if let Ok(ip) = host.trim_matches(['[', ']']).parse() {
        return public(ip);
    }
    host.contains('.')
        && ![
            "localhost",
            "local",
            "internal",
            "youtube.com",
            "youtu.be",
            "instagram.com",
            "tiktok.com",
            "x.com",
            "twitter.com",
            "facebook.com",
            "open.spotify.com",
        ]
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}
pub(super) fn read(p: &Panel, mut url: Url) -> Option<String> {
    let deadline = Instant::now() + Duration::from_secs(5);
    for _ in 0..4 {
        if p.stopped() || !eligible(&url) {
            return None;
        }
        let host = url.host_str()?;
        let port = url.port_or_known_default()?;
        let addr: Vec<_> = p
            .wait(async {
                let lookup = tokio::net::lookup_host((host.trim_matches(['[', ']']), port));
                tokio::time::timeout_at(deadline.into(), lookup).await
            })
            .ok()?
            .ok()?
            .ok()?
            .collect();
        if addr.is_empty() || addr.iter().any(|a| !public(a.ip())) {
            return None;
        }
        let left = deadline.checked_duration_since(Instant::now())?;
        if p.stopped() {
            return None;
        }
        let c = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(host, &addr)
            .timeout(left)
            .user_agent("orbit-baby/0.1")
            .build()
            .ok()?;
        let r = p.fetch(c.get(url.clone()).header("Accept", "text/html"))?;
        if r.status().is_redirection() {
            url = url.join(r.headers().get("location")?.to_str().ok()?).ok()?;
            continue;
        }
        if !r.status().is_success()
            || !r
                .headers()
                .get("content-type")?
                .to_str()
                .ok()?
                .to_ascii_lowercase()
                .contains("html")
        {
            return None;
        }
        return Some(readable(&bounded(p, r)?));
    }
    None
}
fn readable(s: &str) -> String {
    let html = Html::parse_document(s);
    let root = html
        .select(&Selector::parse("main,article").unwrap())
        .find(|e| e.text().map(str::len).sum::<usize>() > 500)
        .unwrap_or_else(|| html.root_element());
    let mut out = String::new();
    let mut previous = None;
    for node in root.descendants() {
        let Some(t) = node.value().as_text() else {
            continue;
        };
        if node
            .ancestors()
            .filter_map(|n| n.value().as_element())
            .any(|e| {
                matches!(
                    e.name(),
                    "script"
                        | "style"
                        | "noscript"
                        | "svg"
                        | "nav"
                        | "header"
                        | "head"
                        | "footer"
                        | "aside"
                        | "form"
                        | "template"
                        | "iframe"
                )
            })
        {
            continue;
        }
        if let Some(block) = node.ancestors().find(|n| {
            n.value().as_element().is_some_and(|e| {
                matches!(
                    e.name(),
                    "p" | "div"
                        | "li"
                        | "tr"
                        | "h1"
                        | "h2"
                        | "h3"
                        | "section"
                        | "blockquote"
                        | "dd"
                        | "dt"
                )
            })
        }) {
            if previous != Some(block.id()) {
                out.push('\n');
                previous = Some(block.id())
            }
        }
        out.push_str(t);
    }
    out.lines()
        .map(space)
        .filter(|s| s.len() > 2)
        .collect::<Vec<_>>()
        .join("\n")
}
pub(super) fn excerpt(s: &str, q: &str, budget: usize) -> String {
    let words = words(q, 3);
    let mut paras: Vec<_> = s
        .lines()
        .enumerate()
        .filter(|(_, p)| p.chars().count() >= 40)
        .map(|(i, p)| {
            let low = p.to_lowercase();
            let score =
                2 * words.iter().filter(|w| low.contains(w.as_str())).count() + usize::from(i < 3);
            (std::cmp::Reverse(score), i, p)
        })
        .collect();
    paras.sort_unstable();
    let mut room = budget;
    let mut selected = vec![];
    for (_, i, p) in paras {
        if room == 0 {
            break;
        }
        let n = p.chars().count();
        if n > room && room < 200 && !selected.is_empty() {
            continue;
        }
        let line = if n > room {
            format!("{}…", p.chars().take(room - 1).collect::<String>())
        } else {
            p.into()
        };
        room = room.saturating_sub(n + 1);
        selected.push((i, line));
    }
    selected.sort_by_key(|(i, _)| *i);
    selected
        .into_iter()
        .map(|(_, s)| s)
        .collect::<Vec<_>>()
        .join("\n")
}
