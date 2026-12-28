//! Swahili requests, also with English names in them ("fungua youtube").
//! Same rule as for English: in doubt it is a question, which does nothing on
//! the screen. A verb says how it is meant: "fungua" and "ifungue" are orders,
//! "kufungua" and "ufungue" only after words such as "unaweza" or "naomba".
use regex::Regex;
use std::sync::LazyLock;

const SITE: &str = r"(?:gmail|youtube|spotify|firefox|chrome|chromium|github|whatsapp|facebook|instagram|google|jumia|netflix|settings|mipangilio|terminal|kalenda|calendar|downloads|tovuti|ukurasa|[\w-]+\.(?:com|org|net|io|dev|co|ke))";
const THING: &str = r"(?:hii|hiyo|hili|hilo|huu|huo|hiki|hicho|hizi|hizo|dirisha|madirisha|tabo?|kichupo|vichupo|ukurasa|app|faili|video|wimbo|nyimbo|muziki)";
const MAIL: &str = r"(?:barua ?pepe|g?mail|e-?mail|ujumbe|meseji|message|sms|inbox)";

fn re(s: &str) -> Regex {
    Regex::new(s).unwrap()
}

/// What has to follow the verb, for each verb without its last vowel.
fn object(verb: &str) -> Option<&'static Regex> {
    static ANY: LazyLock<Regex> = LazyLock::new(|| re(r"\w"));
    static CLOSE: LazyLock<Regex> = LazyLock::new(|| re(&format!(r"\b(?:{THING}|{SITE})\b")));
    static START: LazyLock<Regex> = LazyLock::new(|| re(&format!(r"\b{SITE}\b")));
    static SEND: LazyLock<Regex> =
        LazyLock::new(|| re(&format!(r"\b(?:{MAIL}|{THING}|picha|kwa)\b")));
    static LEVEL: LazyLock<Regex> =
        LazyLock::new(|| re(r"^(?:sauti|mwangaza|volume|brightness)\b"));
    static MOVE: LazyLock<Regex> = LazyLock::new(|| re(r"^(?:chini|juu|ukurasa|sauti)\b"));
    static FORM: LazyLock<Regex> = LazyLock::new(|| re(r"\b(?:fomu|form|hii|hiyo)\b"));
    static SKIP: LazyLock<Regex> =
        LazyLock::new(|| re(r"^(?:wimbo|tangazo|video|hii|hiyo|huu|hili)\b"));
    static ONLINE: LazyLock<Regex> = LazyLock::new(|| {
        re(r"\b(?:mtandaoni|(?:kwenye|katika|on) (?:google|youtube|jumia|amazon|github|mtandao))\b")
    });
    static FIELD: LazyLock<Regex> = LazyLock::new(|| {
        re(r"\b(?:kwenye|katika|ndani ya) .*\b(?:kisanduku|sanduku|box|field|bar|fomu|form)\b")
    });
    static SCREEN: LazyLock<Regex> =
        LazyLock::new(|| re(r"^(?:picha (?:ya )?(?:skrini|screen)|screenshot)\b"));
    Some(match verb {
        "fungu" | "chez" | "wash" | "zim" | "bonyez" | "bofy" => &ANY,
        "fung" | "paku" | "simamish" | "sitish" | "nyamazish" => &CLOSE,
        "anzish" => &START,
        "tum" => &SEND,
        "ongez" | "punguz" => &LEVEL,
        "shush" | "teremsh" | "pandish" => &MOVE,
        "jaz" => &FORM,
        "ruk" => &SKIP,
        "tafut" => &ONLINE,
        "andik" => &FIELD,
        "pig" => &SCREEN,
        _ => return None,
    })
}

pub(super) fn is_task(q: &str) -> bool {
    static HELLO: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"^(?:(?:habari|hujambo|jambo|mambo|niaje|haya|sawa|basi|sasa|halafu|kisha|pia|hey|hi|hello|ok|okay|orbit)\b[,!:\s]*)*",
        )
    });
    static REQUEST: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"^(?:(?:tafadhali|nakuomba|(?:ni)?naomba|unaweza|ungeweza|waweza|(?:ni)?nataka|ningependa|nisaidie|hebu|please)\b[,\s]*)*",
        )
    });
    static THANKS: LazyLock<Regex> =
        LazyLock::new(|| re(r"[,\s]*(?:\b(?:tafadhali|asante|please)\b[.!\s]*)+$"));
    // Asking about something, wherever the word stands.
    static ASKS: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"\b(?:nini|gani|vipi|jinsi|maana|namna ya|kwanini|lini|wapi|nani|je|ngapi|inamaanisha|meaning|bei ya)\b",
        )
    });
    // Things in the world, not on the screen: a business, a bank account, a fire.
    static ELSEWHERE: LazyLock<Regex> = LazyLock::new(|| {
        re(r"^(?:biashara|kampuni|duka|kesi|akaunti|benki|moyo|moto|jiko|mpira|kamari|karata)\b")
    });
    static VERB: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"^(ku|u)?(i|ki|li|vi|zi|ya)?(fungu|fung|chez|wash|zim|bonyez|bofy|paku|simamish|sitish|nyamazish|anzish|tum|ongez|punguz|shush|teremsh|pandish|jaz|ruk|tafut|andik|pig)([ae])\b\s*(.*)$",
        )
    });
    static OTHER: LazyLock<Regex> = LazyLock::new(|| {
        re(&format!(
            r"^(?:nenda (?:kwenye |katika |kwa |hadi |mpaka )?{SITE}\b|rudi (?:nyuma|ukurasa|mwanzo)\b|jibu .*\b{MAIL}\b|nipeleke (?:kwenye |katika )?{SITE}\b|nionyeshe .*\b(?:{MAIL}|kalenda|calendar|downloads)\b|(?:wimbo|video|ukurasa) (?:unaofuata|inayofuata|uliopita|iliyopita)[.!]*$)"
        ))
    });
    static OTHER_ASKED: LazyLock<Regex> = LazyLock::new(|| {
        re(&format!(
            r"^(?:(?:kwenda|uende) (?:kwenye |katika |hadi |mpaka )?{SITE}\b|(?:kurudi|urudi) (?:nyuma|ukurasa|mwanzo)\b|(?:kujibu|ujibu) .*\b{MAIL}\b|(?:kunipeleka|unipeleke) (?:kwenye |katika )?{SITE}\b|(?:kunionyesha|unionyeshe) .*\b(?:{MAIL}|kalenda|calendar|downloads)\b)"
        ))
    });

    static WORDS: LazyLock<Regex> = LazyLock::new(|| re(r"^(?:ku|u)?(?:jibu|andik|tum)"));

    let q = q.trim().to_lowercase();
    let q = HELLO.replace(&q, "");
    let request = REQUEST.find(&q).unwrap().as_str();
    let asked = !request.trim().is_empty();
    let rest = HELLO.replace(&q[request.len()..], "");
    if ASKS.is_match(&rest) || !asked && q.ends_with('?') {
        return false;
    }
    let rest = rest.trim_end_matches(['?', '.', '!', ' ']);
    let rest = THANKS.replace(rest, "");
    // Help with the words, not the doing of it.
    if request.contains("nisaidie") && WORDS.is_match(&rest) {
        return false;
    }
    if OTHER.is_match(&rest) || asked && OTHER_ASKED.is_match(&rest) {
        return true;
    }
    let Some(c) = VERB.captures(&rest) else {
        return false;
    };
    let part = |i: usize| c.get(i).map_or("", |m| m.as_str());
    let (prefix, it, verb, ending, object_text) = (part(1), part(2), part(3), part(4), part(5));
    let form = match (prefix, it, ending) {
        ("", "", "a") => true,          // fungua
        ("", _, "e") => !it.is_empty(), // ifungue
        ("ku", _, "a") => asked,        // unaweza kufungua, kuifungua
        ("u", _, "e") => asked,         // naomba ufungue, uifungue
        _ => false,
    };
    form && !ELSEWHERE.is_match(object_text)
        && (!it.is_empty() && object_text.is_empty()
            || object(verb).is_some_and(|o| o.is_match(object_text)))
}
