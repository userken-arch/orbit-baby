//! A model's "done" cannot establish playback. Check the current tab, and
//! report uncertainty when checking would mean repeating an irreversible step.
use regex::Regex;
use std::sync::LazyLock;

static SENDS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)\b(send|post|publish|submit|reply|pay|buy|order|purchase|book|delete|remove|confirm|share|transfer|tell|message|text|email|tweet|dm|upload|apply|checkout)\b|➤|paper plane"
).unwrap()
});

pub fn sends(s: &str) -> bool {
    SENDS.is_match(s)
}

pub struct Goal {
    play: bool,
    pause: bool,
    fullscreen: bool,
    subject: Vec<String>,
}

pub enum Check {
    Confirmed,
    Uncertain(&'static str),
    Retry(&'static str),
}

impl Goal {
    pub fn new(goal: &str) -> Option<Self> {
        static PLAY: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
            r"(?:^|[,.;:]|\b(?:and|then|to|youtube|spotify|orbit|you|u|please|pls|kindly|now|also|hey|ok|okay|yo)\b)[\s,]*",
            r"(?:play|start playing|hit play|watch|listen|hear|unpause|resume(?:$| it| the (?:song|music|video|movie)| playing| playback)|put on|put (?:some |the |a )?(?:\w+ )?(?:music|song)s? on)\b"
        )).unwrap()
        });
        static PAUSE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
            r"\b(?:pause|mute|silence)\b|\bstop\b.*\b(?:song|music|track|video|playing|audio|sound|this|it|that)\b|\b(?:turn|shut)\s+(?:it|this|that|the\s+\w+)?\s*off\b"
        ).unwrap()
        });
        static RESUME: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"\b(?:play|resume|unpause|put on|continue)\b").unwrap());
        static FULL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bfull ?screen\b").unwrap());
        let goal = goal.to_lowercase();
        let play = PLAY.is_match(&goal);
        let pause = PAUSE.is_match(&goal) && !RESUME.is_match(&goal);
        let fullscreen = FULL.is_match(&goal);
        if !(play || pause || fullscreen) {
            return None;
        }
        const FILLER: &str = "play playing played me a an the song songs music track tracks video videos by in on full screen fullscreen first but pause paused stop what whats s that thats currently now some any please and then from youtube of to for put listen watch can you could would i my one pick random something it its is with up start new latest good nice tune tunes again also mute unpause resume spotify";
        let subject = goal
            .replace(['’', '\''], "")
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.chars().count() > 1 && !FILLER.split_whitespace().any(|f| f == *w))
            .map(|w| w.chars().take(5).collect())
            .collect();
        Some(Self {
            play,
            pause,
            fullscreen,
            subject,
        })
    }

    pub fn check(&self, page: Option<&str>, may_have_sent: bool) -> Check {
        let Some(page) = page else {
            return Check::Uncertain(if self.pause {
                "that everything is paused"
            } else {
                "playback"
            });
        };
        let title: String = page
            .lines()
            .next()
            .unwrap_or_default()
            .rsplit_once(" | ")
            .map_or("", |(title, _)| title)
            .to_lowercase()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .collect();
        let playing = page.lines().any(|line| {
            line.strip_prefix("media: ")
                .and_then(|s| s.split_whitespace().nth(1))
                == Some("playing")
        });
        let problem = if self.pause && playing {
            "media is still playing."
        } else if self.play && !playing {
            "nothing is playing on this page."
        } else if self.play
            && !self.subject.is_empty()
            && !self.subject.iter().any(|w| title.contains(w))
        {
            "what is playing does not match the request."
        } else if self.pause {
            return Check::Uncertain("that everything is paused");
        } else if self.fullscreen {
            return Check::Uncertain("that it is fullscreen");
        } else {
            return Check::Confirmed;
        };
        if may_have_sent {
            Check::Uncertain("what is playing")
        } else {
            Check::Retry(problem)
        }
    }
}

#[test]
fn playback_checks_use_the_title_and_do_not_repeat_sends() {
    let page = "Artist | Burna Boy | https://example.org\nmedia: video playing at 40s";
    assert!(Goal::new("send the video link").is_none());
    let check = |goal| Goal::new(goal).unwrap().check(Some(page), false);
    assert!(matches!(check("play burnaboy"), Check::Confirmed));
    assert!(matches!(check("play Shenseea"), Check::Retry(_)));
    assert!(matches!(
        check("play the video in fullscreen"),
        Check::Uncertain(_)
    ));
    assert!(matches!(check("pause the music"), Check::Retry(_)));
    let pause = Goal::new("mute it").unwrap();
    assert!(matches!(pause.check(Some(page), true), Check::Uncertain(_)));
    assert!(matches!(pause.check(None, false), Check::Uncertain(_)));
}
