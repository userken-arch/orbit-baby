//! The own-key path should only call tools for an instruction. Ambiguous names
//! and requests for help writing something stay in the answer path.
use regex::Regex;
use std::sync::LazyLock;
mod swahili;

pub(super) fn is_task(q: &str) -> bool {
    static HELLO: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^(?:(?:hey|hi|hello|yo|ok|okay|now|then|so|and|alright)\b[,\s]*)*(?:orbit\b[,:]?\s*)?"
    ).unwrap()
    });
    static REQUEST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^(?:(?:(?:can|could|would|will) (?:you|u)|please|pls|plz|kindly|go ahead and|i want (?:you )?to|i wanna|i need you to|i'd like (?:you )?to|help me|let's|now|just|also)\b[,\s]*)*"
    ).unwrap()
    });
    static EXPLICIT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:you|u|please|pls|plz|kindly|want|wanna|need|like)\b").unwrap()
    });
    static WRITING: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(?:type|write|reply|send|draft)\b").unwrap());
    static TOPIC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"\b(?:meaning|means?|vs|versus|symptoms|syntax|explained)\b|[,:]\s*(?:what|which|how|why)\b"
    ).unwrap()
    });
    static SEARCH: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(?:search|google|look up|find)\b").unwrap());
    static EXCEPTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^(?:open plan\b|google (?:ceo|founder|headquarters|pixel)\b|send me\b|(?:search|google|look up)['’])"
    ).unwrap()
    });
    static ACTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"^(?:(?:pull up|bring up|switch my|open|launch|play|unpause|replay|unmute|click|scroll|go to|go back|navigate|switch to|maximi[sz]e|minimi[sz]e|full ?screen|refresh|reload|bookmark|paste|search|google|look up|send|reply to|pause)\b",
        r"|take (?:a screenshot|me to)\b|(?:log|sign) (?:in|into|out)\b|book (?:a|an|me|the)\b",
        r"|turn (?:up|down|on|off|it|the|my|this|that)\b|make (?:it|this|that|the \w+) (?:full ?screen|bigger|smaller|louder|quieter)\b|put (?:on\b|it\b|.+ on$)",
        r"|fill (?:in|out)\b|press (?:the|this|that|enter|escape|esc|tab|space|ctrl|alt|shift|f\d)\b|message \w+ (?:that|to say|saying)\b",
        r"|write .+ (?:in|into) the .*(?:box|field|bar)\b|show me (?:my|the) (?:g?mail|e-?mails?|inbox|calendar|messages|downloads)\b",
        r"|find .+ on (?:google|youtube|amazon|jumia|ebay|booking|github)\b",
        r#"|volume (?:up|down|to|\d)|type (?:["'“]|.+ (?:in|into) (?:the|this|that|my|a|an) )"#,
        r"|(?:next|previous)(?: (?:song|video|track|one|page|tab|slide))?[.!]*$|screenshot(?: (?:this|the|my)\b|[.!]*$))"
    )).unwrap()
    });
    static TARGETED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"^(?:close|stop|start|resume|quit|exit|skip|copy|download|focus|move|resize|mute|queue|visit|watch|delete|listen to)",
        r"(?: (?:this|that|these|those|the|my|it|all|a new|current|next|previous|last|first|second|gmail|youtube|spotify|firefox|chrome|chromium|files|terminal|settings|github|whatsapp|[\w-]+\.(?:com|org|net|io|dev|co))\b|[.!]*$)"
    )).unwrap()
    });

    if swahili::is_task(q) {
        return true;
    }
    let q = q.trim().to_lowercase();
    let q = HELLO.replace(&q, "");
    let prefix = REQUEST.find(&q).unwrap().as_str();
    let rest = HELLO.replace(&q[prefix.len()..], "");
    if prefix.contains("help me") && WRITING.is_match(&rest)
        || q.ends_with('?') && !EXPLICIT.is_match(prefix)
        || TOPIC.is_match(&rest) && !SEARCH.is_match(&rest)
        || EXCEPTION.is_match(&rest)
    {
        return false;
    }
    ACTION.is_match(&rest) || TARGETED.is_match(&rest)
}

#[test]
fn ask_before_acting() {
    assert!(is_task("open example.org"));
    assert!(!is_task("open plan meaning"));
    assert!(!is_task("what is a click?"));
}

#[test]
fn route_reference_requests_and_questions() {
    check(include_str!("../tests/routes.json"));
}

#[test]
fn route_swahili_requests_and_questions() {
    check(include_str!("../tests/routes-sw.json"));
}

#[cfg(test)]
fn check(cases: &str) {
    let cases: serde_json::Value = serde_json::from_str(cases).unwrap();
    for expected in ["ask", "do"] {
        let wrong: Vec<_> = cases[expected]
            .as_array()
            .unwrap()
            .iter()
            .filter(|q| is_task(q.as_str().unwrap()) != (expected == "do"))
            .collect();
        assert!(wrong.is_empty(), "expected {expected} for {wrong:?}");
    }
}
