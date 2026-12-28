//! Hyprland, Sway, KDE: layer-shell surfaces, through GTK4. GNOME has no layer-shell: there these are ordinary windows, and
//! Orbit's GNOME extension (gnome/) finds them by name and floats them. The panel is one too, not a window: the desktop then gives the
//! keyboard back to the window that had it, and there is no window rule or hidden workspace to look after.
use super::selection;
use crate::{answers::{self, Asked, Model, Part, Question}, frame::Frame, orb::{Look, Mood, Orb}, signal};
use gtk4::{self as gtk, cairo, gdk, gio, glib, prelude::*};
use gtk4_layer_shell::{Edge, KeyboardMode, Layer, LayerShell};
use std::{cell::{Cell, RefCell}, rc::Rc, time::{Duration, Instant}};

const ORB: i32 = 64;
const BOTTOM: i32 = 18;
const FRAME: Duration = Duration::from_millis(33);
const LASTS: Duration = Duration::from_secs(300);        // a conversation can be picked up again this long after the panel closed
const MOST: usize = 6000;         // of a selection, as the server counts (UTF-16)
const AWAY: &str = "orbit-baby-away";       // the clear sheet under the open panel: a click on it is a click away
const TALL: i32 = 420;            // the answer's most; longer ones scroll
const EXPLAIN: &str = "Explain this in simple words.";
const CSS: &str = "
window.orbit, window.orbit.background { background: transparent; }
window.sheet, window.sheet.background { background: rgba(0, 0, 0, .01); }      /* not quite clear: GTK never puts up a window with nothing in it */
.panel { background: rgba(14, 16, 32, .96); border-radius: 28px; padding: 14px 20px; border: 1px solid rgba(255,255,255,.08); }
.panel entry { background: transparent; border: none; box-shadow: none; outline: none; color: #eeeaff; font-size: 16px; padding: 4px 6px; }
.answer { color: #dcd9f2; font-size: 14.5px; padding: 2px 8px 8px 8px; }
.sees { background: rgba(255,255,255,.06); color: #9a9cc0; border: none; box-shadow: none; border-radius: 12px; padding: 3px 12px; min-height: 0; font-size: 12.5px; }
.sees.keeps { color: #b9b3e6; }
.sees:hover { background: rgba(255,255,255,.12); }
.sees.on { background: rgba(70, 217, 200, .16); color: #8fe9dc; }
.quote { color: #7f82a8; font-size: 12.5px; font-style: italic; }
.ask-text { color: #fff3dc; font-size: 15px; }
.ask-who { color: #ffb545; font-size: 12.5px; }
.panel button.yes, .panel button.no { border: none; box-shadow: none; border-radius: 14px; padding: 6px 20px; font-size: 14px; }
.panel button.yes { background: #ffad2e; color: #1c1204; }
.panel button.no { background: rgba(255,255,255,.12); color: #eeeaff; }
.panel button.early { opacity: .45; }
.step { color: #dcd9f2; font-size: 14px; }
.step.wrong { color: #ffc9a3; }
.panel button.stop { background: rgba(255,255,255,.12); color: #eeeaff; border: none; box-shadow: none; border-radius: 14px; padding: 4px 16px; min-height: 0; font-size: 13px; }
.title { color: #eeeaff; font-size: 16px; font-weight: bold; }
.panel entry.field { background: rgba(255,255,255,.07); border-radius: 12px; padding: 6px 12px; font-size: 15px; }
.number { color: #eeeaff; background: rgba(14,16,32,.9); border-radius: 9px; padding: 0 8px; font-size: 13px; }";

/// The surfaces' name in the desktop's layer list. Kivuli keeps clear of it, so it stays the same.
const NAME: &str = "orbit-baby";
const PANEL: &str = "orbit-baby-panel";      // the panel's title on GNOME: the extension lets this one have the keyboard
const ASKS: &str = "orbit-baby-question";    // the question's: above the orb, never the keyboard
const SETTLE: Duration = Duration::from_millis(700);      // a click already on its way when a question appears must not answer it
fn gnome() -> bool { std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|d| d.split(':').any(|p| p.eq_ignore_ascii_case("gnome"))) }

fn floating(app: &gtk::Application, keys: KeyboardMode) -> gtk::Window {
    let w = gtk::Window::builder().application(app).title(NAME).decorated(false).css_classes(["orbit"]).build();
    if !gtk4_layer_shell::is_supported() { w.set_resizable(false); if keys != KeyboardMode::None { w.set_title(Some(PANEL)); } return w; }
    w.init_layer_shell(); w.set_namespace(Some(NAME)); w.set_layer(Layer::Overlay); w.set_keyboard_mode(keys);
    w.set_exclusive_zone(-1); w.set_anchor(Edge::Bottom, true); w.set_margin(Edge::Bottom, BOTTOM); w
}
fn show(pic: &gtk::Picture, f: Frame, size: i32) {
    let (w, h) = (f.w as i32, f.h as i32);
    let t = gdk::MemoryTexture::new(w, h, gdk::MemoryFormat::R8g8b8a8Premultiplied, &glib::Bytes::from_owned(f.rgba), w as usize * 4);
    // As large as the orb is, not as many units as the picture has pixels: on a 2x screen that would double it.
    let s = gtk::Snapshot::new(); s.append_texture(&t, &gtk::graphene::Rect::new(0., 0., size as f32, size as f32)); pic.set_paintable(s.to_paintable(Some(&gtk::graphene::Size::new(size as f32, size as f32))).as_ref());
}
/// Clicks land on the solid part only; `scale`: picture pixels to a screen unit.
fn clickable(w: &gtk::Window, f: &Frame, scale: i32) {
    let Some(s) = w.surface() else { return }; let r = cairo::Region::create();
    for (x, y, n) in f.solid() { let (x, y, n) = (x as i32, y as i32, n as i32); let _ = r.union_rectangle(&cairo::RectangleInt::new(x / scale, y / scale, (n / scale).max(1), 1)); }
    s.set_input_region(Some(&r));
}
/// A living orb. Its clock runs only while it is on the screen, and at half speed while nothing happens.
fn picture(art: &Rc<RefCell<Orb>>, size: i32, drawn: impl Fn(&Frame, i32) + 'static) -> gtk::Picture {
    let pic = gtk::Picture::builder().width_request(size).height_request(size).can_shrink(true).build(); let (a, drawn, going) = (art.clone(), Rc::new(drawn), Rc::new(Cell::new(false)));
    pic.connect_map(move |pic| {
        if going.replace(true) { return; }
        let (a, drawn, going, pic, when, odd) = (a.clone(), drawn.clone(), going.clone(), pic.downgrade(), Cell::new(Instant::now()), Cell::new(false));
        glib::timeout_add_local(FRAME, move || {
            let Some(pic) = pic.upgrade().filter(|p| p.is_mapped()) else { going.set(false); return glib::ControlFlow::Break };
            let mut o = a.borrow_mut(); odd.set(!odd.get()); if odd.get() && o.calm() { return glib::ControlFlow::Continue; }
            let scale = pic.scale_factor(); o.step(when.replace(Instant::now()).elapsed().as_secs_f32());
            let f = o.draw((size * scale) as usize); drawn(&f, scale); show(&pic, f, size); glib::ControlFlow::Continue
        });
    });
    show(&pic, art.borrow().draw(size as usize), size); pic
}

/// A question with its two buttons. There are two of these, one over the orb and one in the panel, always saying the same.
struct Bubble { all: gtk::Box, long: gtk::ScrolledWindow, text: gtk::Label, who: gtk::Label, yes: gtk::Button, no: gtk::Button, ready: Rc<Cell<bool>>, armed: Rc<Cell<bool>> }
impl Bubble {
    fn new() -> Self {
        let who = gtk::Label::builder().css_classes(["ask-who"]).xalign(0.).build(); let text = gtk::Label::builder().css_classes(["ask-text"]).xalign(0.).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).max_width_chars(52).build();
        // All of a long question can be read: it scrolls, and the bar shows that there is more.
        let long = gtk::ScrolledWindow::builder().child(&text).hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).propagate_natural_width(true).max_content_height(260).overlay_scrolling(false).build();
        // Not reachable by keyboard: Enter or Space meant for something else can't say yes.
        let b = |t: &str, c: &str| gtk::Button::builder().label(t).css_classes([c]).focusable(false).build(); let (yes, no) = (b("Allow", "yes"), b("Don't", "no"));
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 8); row.set_halign(gtk::Align::End); row.append(&no); row.append(&yes);
        let all = gtk::Box::new(gtk::Orientation::Vertical, 8); all.append(&who); all.append(&long); all.append(&row);
        // Not by making the buttons insensitive: GTK then loses the first click of a pointer that was already resting there. A click counts if its press came when the buttons were ready.
        let (ready, armed) = (Rc::new(Cell::new(false)), Rc::new(Cell::new(false))); let (r, a) = (ready.clone(), armed.clone());
        let press = gtk::GestureClick::new(); press.set_propagation_phase(gtk::PropagationPhase::Capture); press.connect_pressed(move |_, _, _, _| a.set(r.get())); all.add_controller(press);
        Bubble { all, long, text, who, yes, no, ready, armed }
    }
    fn ready(&self, on: bool) { self.ready.set(on); if !on { self.armed.set(false); } for b in [&self.yes, &self.no] { if on { b.remove_css_class("early") } else { b.add_css_class("early") } } }
}

/// What is being done, with Stop; then what came of it. Two of these as well: over the orb and in the panel.
struct Doing { all: gtk::Box, text: gtk::Label, stop: gtk::Button }
impl Doing {
    fn new() -> Self {
        let text = gtk::Label::builder().css_classes(["step"]).xalign(0.).hexpand(true).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).lines(4).ellipsize(gtk::pango::EllipsizeMode::End).max_width_chars(48).build();
        let stop = gtk::Button::builder().label("Stop").css_classes(["stop"]).focusable(false).valign(gtk::Align::Center).build();
        let all = gtk::Box::new(gtk::Orientation::Horizontal, 14); all.append(&text); all.append(&stop); all.set_visible(false); Doing { all, text, stop }
    }
}
/// Where the key goes in, the first time and whenever the person wants another model.
struct Setup { whos: gtk::Box, who: RefCell<String>, folder: gtk::Entry, all: gtk::Box, title: gtk::Label, about: gtk::Label, base: gtk::Entry, model: gtk::Entry, key: gtk::Entry, wrong: gtk::Label, other: gtk::Button, back: gtk::Button, save: gtk::Button, busy: Cell<bool>, auto_b: gtk::Button, auto_on: Cell<bool>, plain: RefCell<String> }
const WHOSE: &str = "Paste a key from Anthropic, OpenRouter or Groq. Orbit uses it to answer and to do things for you, and you pay them for what you use. It stays on this computer, in a file only you can read.";
const OWN: &str = "Any server that speaks OpenAI's language, also one on this computer. If it needs no key, leave that empty.";
impl Setup {
    fn new() -> Self {
        let label = |c: &str| gtk::Label::builder().css_classes([c]).xalign(0.).wrap(true).max_width_chars(60).build(); let field = |p: &str| gtk::Entry::builder().css_classes(["field"]).placeholder_text(p).max_length(500).build();
        let (title, about, wrong) = (label("title"), label("step"), label("step")); wrong.add_css_class("wrong"); let folder = field("Folder it works in, like ~/Projects/my-app"); let whos = gtk::Box::new(gtk::Orientation::Horizontal, 8); let (base, model, key) = (field("Address, like http://localhost:11434/v1"), field("Model, like llama3.2"), field("Paste your key"));
        key.set_visibility(false); key.set_input_purpose(gtk::InputPurpose::Password);
        let b = |t: &str, c: &str| gtk::Button::builder().label(t).css_classes([c]).build(); let (other, back, save, auto_b) = (b("Another server", "sees"), b("Cancel", "no"), b("Save", "yes"), b("Ask me before acting", "sees")); other.set_hexpand(true); other.set_halign(gtk::Align::Start); back.set_hexpand(true); back.set_halign(gtk::Align::End); other.set_valign(gtk::Align::Center); auto_b.set_halign(gtk::Align::Start); auto_b.set_visible(false);
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 8); row.append(&other); row.append(&back); row.append(&save);
        let all = gtk::Box::new(gtk::Orientation::Vertical, 8); all.append(&title); all.append(&whos); all.append(&about); all.append(&folder); all.append(&auto_b); for w in [&base, &model, &key] { all.append(w); } all.append(&wrong); all.append(&row); all.set_visible(false);
        folder.set_visible(false); Setup { whos, who: RefCell::new("key".into()), folder, all, title, about, base, model, key, wrong, other, back, save, busy: false.into(), auto_b, auto_on: false.into(), plain: String::new().into() }
    }
    fn own(&self) -> bool { self.base.get_visible() }
    /// Whose words will answer: "key" for a model, or a harness by its short name.
    fn pick(&self, who: &str, name: &str, autos: &[String]) {
        *self.who.borrow_mut() = who.into(); let key = who == "key"; let mut b = self.whos.first_child(); while let Some(w) = b { if w.widget_name() == who { w.add_css_class("on") } else { w.remove_css_class("on") } b = w.next_sibling(); }
        self.folder.set_visible(!key); self.key.set_visible(key); self.other.set_visible(key); if key { self.auto_b.set_visible(false); self.auto_on.set(false); self.choose(self.own()); return; }
        for e in [&self.base, &self.model] { e.set_visible(false); } self.say("");
        self.auto_on.set(matches!(who, "claude" | "codex") && autos.iter().any(|a| a.as_str() == who)); self.auto_b.set_visible(matches!(who, "claude" | "codex")); *self.plain.borrow_mut() = format!("What you type goes to {name}, with the login and settings it has on this computer. When it asks for permission, the question comes up on the orb. Type /new to start a new conversation."); self.show_auto();
    }
    fn show_auto(&self) { let on = self.auto_on.get(); self.auto_b.set_label(if on { "Auto: acts without asking" } else { "Ask me before acting" }); self.about.set_text(&if on { "A safety check decides instead of you. Sends, purchases, deletes and passwords on screen still ask. Type /log to see what ran.".to_owned() } else { self.plain.borrow().clone() }); }
    fn choose(&self, own: bool) {
        for e in [&self.base, &self.model] { e.set_visible(own); } self.about.set_text(if own { OWN } else { WHOSE }); self.other.set_label(if own { "Use a key instead" } else { "Another server" });
        self.key.set_placeholder_text(Some(if own { "Key, if it needs one" } else { "Paste your key" })); self.say("");
    }
    fn say(&self, t: &str) { self.wrong.set_text(t); self.wrong.set_visible(!t.is_empty()); }
    fn focus(&self) { if self.folder.get_visible() { self.folder.grab_focus(); } else if self.own() && self.base.text().is_empty() { self.base.grab_focus(); } else if self.own() && self.model.text().is_empty() { self.model.grab_focus(); } else { self.key.grab_focus(); } }
}

struct Ui {
    doing: [Doing; 2], task: Cell<bool>, news: Cell<u32>,        // a task runs; how many times the line over the orb has changed
    mine: RefCell<Option<Question>>, claude: RefCell<Option<Question>>,        // who asks: Orbit's own task, Claude Code
    setup: Setup, model: RefCell<Model>, gear: gtk::Button, ask: gtk::Box,        // `ask`: what the panel shows when it isn't setting up
    asks: gtk::Window, bubbles: [Bubble; 2], needs: RefCell<Option<Question>>, look: Cell<Look>, base: Cell<Mood>,        // what the orb would show if nothing were asked
    orb: gtk::Window, art: Rc<RefCell<Orb>>, panel: gtk::Window, entry: gtk::Entry, answer: gtk::Label, scroll: gtk::ScrolledWindow, sees: gtk::Button, keeps: gtk::Button, quote: gtk::Label,
    picked: RefCell<Option<Picked>>, on: Cell<bool>, done_with: RefCell<String>,        // what is selected; whether it goes along; what was already asked about or switched off
    asked: RefCell<Option<Asked>>, question: RefCell<String>, text: RefCell<String>, turns: RefCell<Vec<(String, String)>>, unread: Cell<bool>,
    fresh: Cell<bool>,        // the conversation was put away since the last question
    looking: Cell<bool>, eager: Cell<bool>,        // the selection is on its way; Enter came before it did
    closed: Cell<Instant>, away: RefCell<Vec<gtk::Window>>,
}
/// Selected text as it goes along, and how long it was before it was cut.
#[derive(Clone, PartialEq)]
struct Picked { text: String, all: usize }
impl Ui {
    fn mood(&self, m: Mood) { self.base.set(m); self.art.borrow_mut().mood = if self.needs.borrow().is_some() { Mood::NeedsYou(self.look.get()) } else { m }; self.tell(); }
    /// Two can ask. The one on the screen stays until it is answered, so that a click meant for it can't land on another.
    fn asks_changed(self: &Rc<Self>) {
        let (m, c) = (self.mine.borrow().clone(), self.claude.borrow().clone()); let now = self.needs.borrow().clone();
        let next = if now.is_some() && (now == m || now == c) { now.clone() } else { m.or(c) }; if next != now { self.needed(next); }
    }
    /// A question came, changed or went. It shows over the orb, or in the panel while that is open; it never opens anything itself.
    fn needed(self: &Rc<Self>, q: Option<Question>) {
        for b in &self.bubbles { b.ready(false); b.who.set_text(&q.as_ref().map(|q| format!("{} is asking", q.who)).unwrap_or_default()); b.text.set_text(q.as_ref().map_or("", |q| &q.text)); b.long.vadjustment().set_value(0.); b.yes.set_label(if q.as_ref().is_some_and(|q| q.more) { "Next part" } else { "Allow" }); b.all.set_visible(q.is_some()); }
        *self.needs.borrow_mut() = q.clone(); self.mood(self.base.get()); self.place();
        if let Some(q) = q { let me = self.clone(); glib::timeout_add_local_once(SETTLE, move || if me.needs.borrow().as_ref() == Some(&q) { for b in &me.bubbles { b.ready(true); } }); }
    }
    /// The question comes before the line that says what is being done; both only while the panel is closed.
    fn place(&self) {
        let asks = self.needs.borrow().is_some(); self.doing[0].all.set_visible(!asks && !self.doing[0].text.text().is_empty()); self.doing[1].all.set_visible(self.task.get());
        self.asks.set_default_size(-1, -1); self.asks.set_visible((asks || self.doing[0].all.get_visible()) && !self.panel.is_visible()); self.panel.set_default_size(-1, -1);
    }
    /// The line over the orb. Without a task it is what came of one: a click on it opens the panel, and good news goes by itself.
    fn line(self: &Rc<Self>, t: &str, wrong: bool, lasts: Option<u64>) {
        self.news.set(self.news.get() + 1); let m = answers::markup(t); let fine = gtk::pango::parse_markup(&m, '\0').is_ok(); for d in &self.doing { if fine { d.text.set_markup(&m); } else { d.text.set_text(t); } d.stop.set_label(if self.task.get() { "Stop" } else { "OK" }); if wrong { d.text.add_css_class("wrong") } else { d.text.remove_css_class("wrong") } } self.place();
        if let Some(s) = lasts { let (me, n) = (self.clone(), self.news.get()); glib::timeout_add_local_once(Duration::from_secs(s), move || if me.news.get() == n { me.line("", false, None); }); }
    }
    /// Stop: letting go of the line to the server ends the task there. Without a task the button only puts the line away.
    fn stop(self: &Rc<Self>) {
        if !self.task.get() { return self.line("", false, None); }
        *self.asked.borrow_mut() = None; self.ended("Stopped. What was done before that stays done.", false); if !self.panel.is_visible() { self.unread.set(false); self.mood(Mood::Idle); }
    }
    /// A task is over, well or not. The conversation keeps it either way, so that "now the other one" makes sense.
    fn ended(self: &Rc<Self>, said: &str, wrong: bool) {
        self.task.set(false); *self.mine.borrow_mut() = None; self.asks_changed(); let away = !self.panel.is_visible();
        self.say(&if wrong { format!("<i>{}</i>", glib::markup_escape_text(said)) } else { answers::markup(said) }); self.keep(said.to_owned());
        self.unread.set(away); self.mood(if away { Mood::Done } else { Mood::Idle }); self.line(if away { said } else { "" }, wrong, if wrong { None } else { Some(12) });
    }
    fn keep(&self, a: String) {
        let q = self.question.borrow().clone();
        if q == "/new" {
            self.turns.borrow_mut().clear();
        } else if q != "/log" && !q.to_ascii_lowercase().starts_with("/godmode") {
            let mut turns = self.turns.borrow_mut();
            turns.push((q, a));
            let n = turns.len();
            if n > 6 { turns.drain(..n - 6); }
        }
        self.seen();
    }
    /// Is there a model to ask? Checked each time the panel opens, so a key put in by hand is seen too.
    fn who(self: &Rc<Self>) {
        let (hear, me) = (answers::model(), self.clone());
        glib::timeout_add_local(Duration::from_millis(20), move || { match hear.try_recv() {
            Ok(Some(m)) => { let first = !m.ready && !me.setup.all.get_visible(); me.gear.set_tooltip_text(Some(&if !m.harness.is_empty() { if m.auto { format!("{} answers, in {}. Auto is on. Click to change", m.harness, m.folder) } else { format!("{} answers, in {}. Click to change", m.harness, m.folder) } } else if m.ready { format!("Thinks with {}. Click to change", m.name) } else { "Choose a model".into() })); let wrong = m.wrong.clone(); me.gear.set_label(&if m.harness.is_empty() { "Model".to_owned() } else if m.auto { format!("{} · Auto", m.harness) } else { m.harness.clone() }); *me.model.borrow_mut() = m; me.seen(); if first && me.panel.is_visible() { me.set_up(); me.setup.say(&wrong); } }
            Err(std::sync::mpsc::TryRecvError::Empty) => return glib::ControlFlow::Continue, _ => {} } glib::ControlFlow::Break });
    }
    fn set_up(self: &Rc<Self>) {
        let m = self.model.borrow().clone(); let s = &self.setup; s.title.set_text(match (m.ready, m.harnesses.is_empty()) { (true, true) => "Another key or model", (false, true) => "Orbit needs a model to think with", _ => "Who should answer?" });
        s.choose(!m.base.is_empty()); s.base.set_text(&m.base); s.model.set_text(if m.base.is_empty() { "" } else { &m.name }); s.key.set_text(""); s.back.set_label(if m.ready { "Cancel" } else { "Later" });
        while let Some(w) = s.whos.first_child() { s.whos.remove(&w); }
        s.whos.set_visible(!m.harnesses.is_empty()); s.folder.set_text(&m.folder);
        for (id, name) in std::iter::once(("key".to_owned(), "My own key".to_owned())).chain(m.harnesses.iter().cloned()) {
            let b = gtk::Button::builder().label(&name).name(&id).css_classes(["sees"]).build(); let me = self.clone(); b.connect_clicked(move |_| { me.setup.pick(&id, &name, &me.model.borrow().autos); me.setup.focus(); me.panel.set_default_size(-1, -1); }); s.whos.append(&b);
        }
        s.pick(if m.used.is_empty() { "key" } else { &m.used }, &m.harness, &m.autos);
        if m.key && m.base.is_empty() { s.key.set_placeholder_text(Some("Paste another key, or leave this empty to use the one you have")); }
        if m.fixed && m.used.is_empty() { s.say("Orbit was started with its model set (ORBIT_BABY_…), and that comes first. What you put in here can't be used until that is gone."); }
        self.ask.set_visible(false); s.all.set_visible(true); s.focus(); self.panel.set_default_size(-1, -1);
    }
    fn set_up_over(&self) { let s = &self.setup; s.key.set_text(""); s.all.set_visible(false); self.ask.set_visible(true); self.entry.grab_focus_without_selecting(); self.panel.set_default_size(-1, -1); }
    fn save(self: &Rc<Self>) {
        let s = &self.setup; if s.busy.replace(true) { return; } s.say("Checking it…"); s.save.set_label("…"); let own = s.own(); let t = |e: &gtk::Entry| if own { e.text().to_string() } else { String::new() };
        let who = s.who.borrow().clone(); let there = who == "key" && !own && s.key.text().trim().is_empty() && self.model.borrow().key;
        let (hear, me) = (if who != "key" { answers::behind(&who, &s.folder.text(), s.auto_on.get()) } else if there { answers::behind("key", "", false) } else { answers::keep(&s.key.text(), &t(&s.base), &t(&s.model)) }, self.clone());
        glib::timeout_add_local(Duration::from_millis(30), move || { let r = match hear.try_recv() { Ok(r) => r, Err(std::sync::mpsc::TryRecvError::Empty) => return glib::ControlFlow::Continue, Err(_) => Err("It couldn't be saved.".into()) };
            let s = &me.setup; s.busy.set(false); s.save.set_label("Save");
            match r { Ok(note) => { me.forget(); s.key.set_text(""); if s.all.get_visible() { me.set_up_over(); } if me.asked.borrow().is_none() { me.say(&format!("<i>{}</i>", glib::markup_escape_text(if note.is_empty() { "Ready. Ask something, or ask for something to be done." } else { &note }))); } me.who(); }
                Err(e) => { s.say(&e); me.panel.set_default_size(-1, -1); } } glib::ControlFlow::Break });
    }
    fn decide(self: &Rc<Self>, allow: bool) {
        let Some(q) = self.needs.borrow().clone() else { return }; for b in &self.bubbles { b.ready(false); }
        let (sent, me) = (answers::answer(&q, allow), self.clone());
        glib::timeout_add_local(Duration::from_millis(30), move || { let ok = match sent.try_recv() { Ok(ok) => ok, Err(std::sync::mpsc::TryRecvError::Empty) => return glib::ControlFlow::Continue, Err(_) => false };
            // Sent: the server says there is no question any more, and the bubble goes. Not sent: it stays, and says so.
            if !ok && me.needs.borrow().as_ref() == Some(&q) { for b in &me.bubbles { b.who.set_text("That didn't get through. Try again"); b.ready(true); } } glib::ControlFlow::Break });
    }
    fn tell(&self) { signal::say(self.art.borrow().mood, self.panel.is_visible()); }
    fn forget(&self) { self.turns.borrow_mut().clear(); self.say(""); self.seen(); }
    fn open(self: &Rc<Self>) {
        if self.panel.is_visible() { return; }
        if !self.task.get() { self.line("", false, None); }        // the panel shows what came of it
        // The conversation is still there for a few minutes; later it starts afresh. What goes along with a question is what the panel says.
        if !self.unread.replace(false) && self.asked.borrow().is_none() && self.closed.get().elapsed() > LASTS { self.forget(); }
        *self.picked.borrow_mut() = None; self.on.set(false); self.eager.set(false); self.seen(); self.look();
        if self.asked.borrow().is_none() { self.mood(Mood::Idle); }
        self.orb.set_visible(false); self.sheet(); if gtk4_layer_shell::is_supported() { self.panel.set_keyboard_mode(KeyboardMode::Exclusive); } self.panel.present(); if self.setup.all.get_visible() { self.setup.focus(); } else { self.entry.grab_focus_without_selecting(); } self.place(); self.tell(); self.who();
    }
    /// The panel has the keyboard while it is open, so a click elsewhere must close it: or the next words would go to the wrong place.
    /// GNOME tells us by taking the keyboard back; with layer-shell a clear sheet on every screen, under the panel, takes that click.
    fn sheet(self: &Rc<Self>) {
        if !gtk4_layer_shell::is_supported() { return; } let Some(app) = self.panel.application() else { return };
        for m in WidgetExt::display(&self.panel).monitors().iter::<gdk::Monitor>().flatten() {
            let w = floating(&app, KeyboardMode::None); w.set_namespace(Some(AWAY)); w.set_layer(Layer::Top); w.set_monitor(Some(&m)); w.set_margin(Edge::Bottom, 0); for e in [Edge::Top, Edge::Left, Edge::Right] { w.set_anchor(e, true); }
            w.add_css_class("sheet"); w.set_child(Some(&gtk::Box::new(gtk::Orientation::Vertical, 0)));
            let click = gtk::GestureClick::new(); click.set_button(0); let me = Rc::downgrade(self); click.connect_pressed(move |_, _, _, _| if let Some(u) = me.upgrade() { u.close(); }); w.add_controller(click); w.present(); self.away.borrow_mut().push(w);
        }
    }
    fn close(&self) { if !self.panel.is_visible() { return; } self.closed.set(Instant::now()); let away = std::mem::take(&mut *self.away.borrow_mut()); glib::idle_add_local_once(move || for w in away { w.destroy(); });
        self.panel.set_visible(false); self.orb.set_visible(true); self.place(); self.tell(); }
    fn toggle(self: &Rc<Self>) { if self.panel.is_visible() { self.close() } else { self.open() } }
    fn say(&self, markup: &str) {
        // Checked first: a label given markup it can't read keeps the old text, and GTK prints the new one to the log.
        if gtk::pango::parse_markup(markup, '\0').is_ok() { self.answer.set_markup(markup); } else { self.answer.set_text(markup); } self.scroll.set_visible(!markup.is_empty());
        // As tall as the text at this width, up to a limit: a wrapped label's own idea of its height is for a narrower one, and the window keeps its old size unless told.
        let tall = self.answer.measure(gtk::Orientation::Vertical, 598).1; self.scroll.set_policy(gtk::PolicyType::Never, if tall > TALL { gtk::PolicyType::Automatic } else { gtk::PolicyType::Never }); self.scroll.set_min_content_height(tall.min(TALL)); self.panel.set_default_size(-1, -1);
    }

    /// What is selected on the screen, in any app. Hyprland, KDE and Sway tell it when asked; GNOME once the panel has the keyboard.
    fn look(self: &Rc<Self>) {
        let sel = WidgetExt::display(&self.panel).primary_clipboard();
        // "Local" is also what GTK says before it has heard of any selection, as on KDE until a window of ours has had the keyboard.
        if sel.is_local() && sel.content().is_some() { return self.own(); }
        if !gtk4_layer_shell::is_supported() { if self.panel.is_active() { self.wait(); self.read(); } return; }
        self.wait(); let (hear, me) = (selection::primary(), self.clone());
        glib::timeout_add_local(Duration::from_millis(5), move || { match hear.try_recv() {
            Ok(Ok(t)) => me.got(t), Ok(Err(())) => me.read(), Err(std::sync::mpsc::TryRecvError::Empty) => return glib::ControlFlow::Continue, Err(_) => me.got(None) } glib::ControlFlow::Break });
    }
    fn wait(self: &Rc<Self>) { self.looking.set(true); let me = self.clone(); glib::timeout_add_local_once(Duration::from_secs(2), move || if me.looking.get() { me.got(None); }); }
    fn read(self: &Rc<Self>) { let me = self.clone(); WidgetExt::display(&self.panel).primary_clipboard().read_text_async(gio::Cancellable::NONE, move |t| me.got(t.ok().flatten().map(|t| t.to_string()))); }
    /// Selected in the panel itself: a part of the answer can be asked about, the question being typed can't.
    fn own(self: &Rc<Self>) { if let Some((a, b)) = self.answer.selection_bounds() { self.got(Some(self.answer.text().chars().skip(a as usize).take((b - a) as usize).collect())); } }
    fn got(self: &Rc<Self>, t: Option<String>) {
        self.looking.set(false);
        let t = t.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty() && !answers::like_a_key(t)).map(|t| { let mut n = 0; Picked { all: t.chars().count(), text: t.chars().take_while(|c| { n += c.len_utf16(); n <= MOST }).collect() } });
        // A selection outlives the moment it was made: one already asked about, or switched off, isn't taken along by itself again.
        self.on.set(t.as_ref().is_some_and(|t| t.text != *self.done_with.borrow())); *self.picked.borrow_mut() = t; self.seen();
        if self.eager.replace(false) { self.send(); }
    }
    fn seen(&self) {
        let p = self.picked.borrow(); let on = self.on.get() && p.is_some();
        self.sees.set_label(&match (&*p, on) { (Some(t), true) => match t.text.chars().count() { n if n == t.all => format!("Sees: the text you selected ({n} characters)"), n => format!("Sees: {n} of the {} characters you selected", t.all) }, (Some(_), false) => "Sees: nothing. Click to include what you selected".into(), _ => "Sees: nothing. Select text anywhere to ask about it".into() });
        if let Some(l) = self.sees.child().and_downcast::<gtk::Label>() { l.set_ellipsize(gtk::pango::EllipsizeMode::End); }        // gives way, so that the panel keeps its width
        if on { self.sees.add_css_class("on") } else { self.sees.remove_css_class("on") } self.sees.set_can_target(p.is_some());
        self.quote.set_text(&p.as_ref().filter(|_| on).map(|t| format!("“{}”", t.text.chars().take(200).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))).unwrap_or_default()); self.quote.set_visible(on);
        let n = self.turns.borrow().len(); self.keeps.set_visible(n > 0); self.keeps.set_label(&if n == 1 { "+ your last question  ✕".into() } else { format!("+ last {n} questions  ✕") });
        self.entry.set_placeholder_text(Some(if on { "Ask about it, or press Enter to have it explained" } else { "Ask anything, or say what to do" }));
        let m = self.model.borrow(); if !on && !m.harness.is_empty() { self.entry.set_placeholder_text(Some(&format!("Ask {}{}, in {}", m.harness, if m.auto { " (Auto)" } else { "" }, m.folder.rsplit(['/', '\\']).next().unwrap_or(&m.folder)))); }
    }
    fn send(self: &Rc<Self>) {
        let typed = self.entry.text().trim().to_owned(); if typed.is_empty() && self.looking.get() { self.eager.set(true); return; }
        // A key pasted here would go out as a question: it belongs in its own field.
        if answers::like_a_key(&typed) { self.entry.set_text(""); self.set_up(); self.setup.choose(false); self.setup.pick("key", "", &[]); self.setup.key.set_text(&typed); self.setup.key.set_position(-1); self.setup.say("That looks like a key, so it wasn't sent. Save it here?"); return; }
        let about = self.picked.borrow().clone().filter(|_| self.on.get()).map(|p| p.text);
        let q = if !typed.is_empty() { typed } else if about.is_some() { EXPLAIN.into() } else { return };
        self.entry.set_text(""); if let Some(t) = &about { *self.done_with.borrow_mut() = t.clone(); }
        // A task still going on is stopped by asking for something else.
        if self.task.replace(false) { *self.mine.borrow_mut() = None; self.asks_changed(); self.line("", false, None); self.keep("(stopped before it was finished)".into()); }
        *self.asked.borrow_mut() = Some(answers::ask(&q, about.as_deref(), &self.turns.borrow(), self.fresh.replace(false))); *self.question.borrow_mut() = q; self.text.borrow_mut().clear();
        self.say("<i>Thinking…</i>"); self.mood(Mood::Working);
        let me = self.clone();
        glib::timeout_add_local(Duration::from_millis(30), move || me.hear());
    }
    /// Shown as a task from the start: the line over the orb says what is going on, with Stop, and then what came of it.
    fn from_phone(self: &Rc<Self>, r: answers::Remote) {
        if self.asked.borrow().is_some() { return; }        // what was asked here goes first; the server has refused or stopped the other
        if r.fresh { self.forget(); }
        *self.asked.borrow_mut() = Some(answers::follow(r.id)); *self.question.borrow_mut() = r.q.clone(); self.text.borrow_mut().clear();
        self.task.set(true); self.say(&format!("<b>{}</b>", glib::markup_escape_text(&r.q))); self.mood(Mood::Working);
        self.line(&format!("From your phone: {}", r.q.chars().take(120).collect::<String>()), false, None);
        let me = self.clone(); glib::timeout_add_local(Duration::from_millis(30), move || me.hear());
    }
    fn hear(self: &Rc<Self>) -> glib::ControlFlow {
        // Taken out first: what follows opens, closes and asks, and must find nothing borrowed.
        let parts: Vec<Part> = match self.asked.borrow().as_ref() { Some(a) => a.parts.try_iter().collect(), None => return glib::ControlFlow::Break };
        let (mut over, mut fresh, mut wrong) = (false, false, None);
        for p in parts { match p {
            Part::Text(t) => { self.text.borrow_mut().push_str(&t); fresh = true; }
            Part::Status(t) => if self.text.borrow().is_empty() { self.say(&format!("<i>{}</i>", glib::markup_escape_text(&t))); },
            // Out of the way: it is about to work in the windows below, and they need the keyboard.
            Part::Doing => { self.task.set(true); self.say(&format!("<b>{}</b>", glib::markup_escape_text(&*self.question.borrow()))); self.line("Getting started", false, None); self.close(); }
            Part::Step(t) => self.line(&t, false, None),
            Part::Ask(q) => { *self.mine.borrow_mut() = q; self.asks_changed(); }
            Part::NoKey => { *self.asked.borrow_mut() = None; self.task.set(false); self.say(""); self.mood(Mood::Idle); self.entry.set_text(&self.question.borrow()); self.model.borrow_mut().ready = false; self.set_up(); return glib::ControlFlow::Break; }
            Part::Undone(e) => { *self.asked.borrow_mut() = None; self.ended(&e, true); return glib::ControlFlow::Break; }
            Part::Error(e) => wrong = Some(e), Part::End => over = true,
        } }
        if fresh && !self.task.get() { self.say(&answers::markup(&self.text.borrow())); }
        if !over { return glib::ControlFlow::Continue; }
        *self.asked.borrow_mut() = None; let text = self.text.borrow().clone();
        if self.task.get() { match wrong { Some(e) => self.ended(&e, true), None if text.is_empty() => self.ended("Orbit's server stopped before it was done.", true), None => self.ended(&text, false) } return glib::ControlFlow::Break; }
        if text.is_empty() || wrong.is_some() { self.say(&format!("{}\n<i>{}</i>", answers::markup(&text), glib::markup_escape_text(&wrong.unwrap_or("No answer came.".into())))); self.seen(); } else { self.keep(text); }
        let away = !self.panel.is_visible(); self.unread.set(away); self.mood(if away { Mood::Done } else { Mood::Idle });
        glib::ControlFlow::Break
    }
}

fn build(app: &gtk::Application) -> Rc<Ui> {
    let css = gtk::CssProvider::new(); css.load_from_data(CSS);
    gtk::style_context_add_provider_for_display(&gdk::Display::default().expect("a display"), &css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);

    let art = Rc::new(RefCell::new(Orb::new())); let orb = floating(app, KeyboardMode::None);
    let (win, last) = (orb.downgrade(), Cell::new((0i32, 0u8)));       // (scale, times set): the surface may not be there at the first frames
    orb.set_child(Some(&picture(&art, ORB, move |f, scale| { let n = last.get(); if n.0 != scale || n.1 < 3 { if let Some(w) = win.upgrade() { clickable(&w, f, scale); } last.set((scale, if n.0 == scale { n.1 + 1 } else { 0 })); } })));

    let panel = floating(app, KeyboardMode::Exclusive);
    let entry = gtk::Entry::builder().hexpand(true).max_length(4000).build();
    let answer = gtk::Label::builder().css_classes(["answer"]).xalign(0.).yalign(0.).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).selectable(true).focusable(false).build();
    let plain = gtk::pango::AttrList::new(); plain.insert(gtk::pango::AttrInt::new_insert_hyphens(false)); answer.set_attributes(Some(&plain));       // a "-" that isn't there would spoil a link
    let scroll = gtk::ScrolledWindow::builder().child(&answer).hscrollbar_policy(gtk::PolicyType::Never).max_content_height(TALL).visible(false).build();
    let sees = gtk::Button::builder().css_classes(["sees"]).focusable(false).build();
    let quote = gtk::Label::builder().css_classes(["quote"]).ellipsize(gtk::pango::EllipsizeMode::End).max_width_chars(1).xalign(0.).hexpand(true).build();
    let line = gtk::Box::new(gtk::Orientation::Horizontal, 10); let keeps = gtk::Button::builder().css_classes(["sees", "keeps"]).focusable(false).tooltip_text("Goes along with your next question. Click to start afresh").visible(false).build();
    let gear = gtk::Button::builder().label("Model").css_classes(["sees"]).focusable(false).hexpand(true).halign(gtk::Align::End).build();
    line.append(&sees); line.append(&keeps); line.append(&quote); line.append(&gear); let doing = [Doing::new(), Doing::new()]; let setup = Setup::new(); let ask = gtk::Box::new(gtk::Orientation::Vertical, 6);
    let all = gtk::Box::new(gtk::Orientation::Vertical, 6); all.add_css_class("panel"); all.set_width_request(640); let bubbles = [Bubble::new(), Bubble::new()]; all.append(&bubbles[1].all); all.append(&setup.all); all.append(&ask); ask.append(&scroll); ask.append(&doing[1].all); ask.append(&line); ask.append(&entry); panel.set_child(Some(&all));
    let asks = floating(app, KeyboardMode::None); if gtk4_layer_shell::is_supported() { asks.set_margin(Edge::Bottom, BOTTOM + ORB + 12); } else { asks.set_title(Some(ASKS)); }
    let shell = gtk::Box::new(gtk::Orientation::Vertical, 0); shell.add_css_class("panel"); shell.append(&bubbles[0].all); shell.append(&doing[0].all); asks.set_child(Some(&shell)); for b in &bubbles { b.all.set_visible(false); }
    let ui = Rc::new(Ui { doing, task: false.into(), news: 0.into(), mine: None.into(), claude: None.into(), setup, model: Default::default(), gear, ask, asks, bubbles, needs: None.into(), look: Look::Lantern.into(), base: Mood::Idle.into(), orb, art, panel, entry, answer, scroll, sees, keeps, quote, picked: None.into(), on: false.into(), done_with: String::new().into(), asked: None.into(), question: String::new().into(), text: String::new().into(), turns: vec![].into(), unread: false.into(), fresh: false.into(), looking: false.into(), eager: false.into(), closed: Instant::now().into(), away: vec![].into() });

    let u = ui.clone(); ui.entry.connect_activate(move |_| u.send());
    let u = ui.clone(); ui.sees.connect_clicked(move |_| { if u.on.get() { *u.done_with.borrow_mut() = u.picked.borrow().clone().map(|p| p.text).unwrap_or_default(); } u.on.set(!u.on.get()); u.seen(); u.entry.grab_focus_without_selecting(); });
    let u = ui.clone(); ui.panel.connect_is_active_notify(move |p| if gtk4_layer_shell::is_supported() {
        // Exclusive to get the keyboard at once, then less than that: Hyprland gives an exclusive panel every click, also those beside it. The sheet keeps the windows below from taking the keyboard meanwhile.
        if p.is_active() { p.set_keyboard_mode(KeyboardMode::OnDemand); }
    } else if p.is_active() { u.look(); } else { u.close(); });
    let u = ui.clone(); ui.keeps.connect_clicked(move |_| { u.fresh.set(true); u.forget(); u.entry.grab_focus_without_selecting(); });
    let u = ui.clone(); WidgetExt::display(&ui.panel).primary_clipboard().connect_changed(move |c| if u.panel.is_visible() && c.is_local() { u.own(); });
    for b in &ui.bubbles { let u = ui.clone(); let a = b.armed.clone(); b.yes.connect_clicked(move |_| if a.replace(false) { u.decide(true) }); let u = ui.clone(); let a = b.armed.clone(); b.no.connect_clicked(move |_| if a.replace(false) { u.decide(false) }); }
    for d in &ui.doing { let u = ui.clone(); d.stop.connect_clicked(move |_| u.stop()); }
    let read = gtk::GestureClick::new(); let u = ui.clone(); read.connect_released(move |_, _, _, _| u.open()); ui.doing[0].text.add_controller(read);
    let u = ui.clone(); ui.gear.connect_clicked(move |_| u.set_up()); let u = ui.clone(); ui.setup.back.connect_clicked(move |_| u.set_up_over()); let u = ui.clone(); ui.setup.save.connect_clicked(move |_| u.save());
    let u = ui.clone(); ui.setup.other.connect_clicked(move |_| { u.setup.choose(!u.setup.own()); u.setup.focus(); u.panel.set_default_size(-1, -1); });
    let u = ui.clone(); ui.setup.auto_b.connect_clicked(move |_| { u.setup.auto_on.set(!u.setup.auto_on.get()); u.setup.show_auto(); u.panel.set_default_size(-1, -1); });
    for e in [&ui.setup.folder, &ui.setup.base, &ui.setup.model, &ui.setup.key] { let u = ui.clone(); e.connect_activate(move |_| u.save()); }
    let click = gtk::GestureClick::new(); let u = ui.clone(); click.connect_pressed(move |_, _, _, _| { u.art.borrow_mut().press(); u.open(); }); ui.orb.add_controller(click);
    let over = gtk::EventControllerMotion::new(); let (a, b) = (ui.art.clone(), ui.art.clone());
    over.connect_enter(move |_, _, _| a.borrow_mut().hovered = true); over.connect_leave(move |_| b.borrow_mut().hovered = false); ui.orb.add_controller(over);
    let keys = gtk::EventControllerKey::new(); keys.set_propagation_phase(gtk::PropagationPhase::Capture); let u = ui.clone();
    keys.connect_key_pressed(move |_, k, _, held| {
        if k == gdk::Key::Escape { if u.setup.all.get_visible() && u.model.borrow().ready { u.set_up_over(); } else { u.close(); } return glib::Propagation::Stop; }
        // The keyboard is the question's field's, but Ctrl+C with a part of the answer selected means that part.
        if held.contains(gdk::ModifierType::CONTROL_MASK) && matches!(k, gdk::Key::c | gdk::Key::C) && u.entry.selection_bounds().is_none() { if let Some((a, b)) = u.answer.selection_bounds() {
            WidgetExt::display(&u.panel).clipboard().set_text(&u.answer.text().chars().skip(a as usize).take((b - a) as usize).collect::<String>()); return glib::Propagation::Stop; } }
        glib::Propagation::Proceed
    }); ui.panel.add_controller(keys);

    if let Err(e) = answers::start() { eprintln!("orbit: {e}"); }
    // A logout or a plain kill ends it as `quit` does: the state file and the server go too.
    for s in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] { let app = app.clone(); glib_unix::unix_signal_add_local(s, move || { app.quit(); glib::ControlFlow::Break }); }
    // Claude Code's questions (ORBIT_CHAT), and turns begun on the phone.
    let (hear, u, seen) = (answers::events(), ui.clone(), Cell::new(0));
    glib::timeout_add_local(Duration::from_millis(100), move || { while let Ok((q, r)) = hear.try_recv() {
        if *u.claude.borrow() != q { *u.claude.borrow_mut() = q; u.asks_changed(); }
        if let Some(r) = r.filter(|r| r.id != seen.replace(r.id)) { u.from_phone(r); }
    } glib::ControlFlow::Continue });
    ui.orb.present(); ui.tell(); ui
}

/// The three ways to say "I need you", side by side. A click puts them away.
fn looks(app: &gtk::Application) {
    thread_local!(static LOOKS: RefCell<Option<glib::WeakRef<gtk::Window>>> = Default::default());
    if LOOKS.with(|l| l.borrow().as_ref().and_then(|w| w.upgrade()).is_some_and(|w| w.is_visible())) { return; }       // one is enough
    let w = floating(app, KeyboardMode::None); if gtk4_layer_shell::is_supported() { w.set_margin(Edge::Bottom, BOTTOM + ORB + 40); } let row = gtk::Box::new(gtk::Orientation::Horizontal, 48);
    for (i, l) in [Look::Ember, Look::Ring, Look::Lantern].into_iter().enumerate() {
        let art = Rc::new(RefCell::new(Orb::new())); art.borrow_mut().mood = Mood::NeedsYou(l);
        let b = gtk::Box::new(gtk::Orientation::Vertical, 12); let n = gtk::Label::builder().label(format!("{}", i + 1)).css_classes(["number"]).halign(gtk::Align::Center).build();
        for size in [128, ORB] { let p = picture(&art, size, |_, _| {}); p.set_halign(gtk::Align::Center); p.set_valign(gtk::Align::Center); b.append(&p); } b.append(&n); row.append(&b);
    }
    w.set_child(Some(&row)); let click = gtk::GestureClick::new(); let x = w.downgrade(); click.connect_pressed(move |_, _, _, _| if let Some(w) = x.upgrade() { w.close(); }); w.add_controller(click); w.present(); LOOKS.with(|l| *l.borrow_mut() = Some(w.downgrade()));
}

/// `orbit` shows the orb. While it runs: `orbit toggle` opens or closes the panel (for a keyboard shortcut), `orbit setup` asks for
/// another key or model, `orbit looks` shows the three "I need you" orbs, `orbit look 1|2|3|off` puts one on the orb itself, and `orbit quit` ends it.
pub fn run(args: Vec<String>) -> i32 {
    let app = gtk::Application::new(Some("io.github.userken_arch.Orbit"), gio::ApplicationFlags::HANDLES_COMMAND_LINE);
    let ui: Rc<RefCell<Option<Rc<Ui>>>> = Default::default();
    app.connect_command_line(move |app, line| {
        let a: Vec<String> = line.arguments().iter().skip(1).map(|a| a.to_string_lossy().into_owned()).collect(); let what: Vec<&str> = a.iter().map(String::as_str).collect();
        if what == ["quit"] { app.quit(); return glib::ExitCode::SUCCESS; }
        if !gtk4_layer_shell::is_supported() && !gnome() { eprintln!("orbit: this desktop has no layer-shell and isn't GNOME; not done yet"); return glib::ExitCode::FAILURE; }
        if !matches!(what[..], [] | ["toggle"] | ["setup"] | ["looks"] | ["look", "1" | "2" | "3" | "working" | "off"]) { eprintln!("orbit: there is toggle, setup, looks, look 1|2|3|working|off and quit"); return glib::ExitCode::FAILURE; }
        let first = ui.borrow().is_none(); let u = ui.borrow_mut().get_or_insert_with(|| build(app)).clone();
        match what[..] {
            ["toggle"] => u.toggle(), ["setup"] => { u.open(); u.set_up(); } [] => if !first { u.close() }, ["looks"] => looks(app),
            ["look", l] => u.mood(match l { "1" => { u.look.set(Look::Ember); Mood::NeedsYou(Look::Ember) } "3" => { u.look.set(Look::Lantern); Mood::NeedsYou(Look::Lantern) } "2" => { u.look.set(Look::Ring); Mood::NeedsYou(Look::Ring) } "working" => Mood::Working, _ => Mood::Idle }),
            _ => {}
        }
        glib::ExitCode::SUCCESS
    });
    app.connect_shutdown(move |_| { signal::gone(); answers::stop(); });
    i32::from(app.run_with_args(&args).get())
}
