//! Hyprland, Sway, KDE: layer-shell surfaces, through GTK4. GNOME has no layer-shell: there these are ordinary windows, and
//! Orbit's GNOME extension (gnome/) finds them by name and floats them. The panel is one too, not a window: the desktop then gives the
//! keyboard back to the window that had it, and there is no window rule or hidden workspace to look after.
use super::selection;
use crate::{answers::{self, Asked, Part, Question}, frame::Frame, orb::{Look, Mood, Orb}, signal};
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
struct Bubble { all: gtk::Box, text: gtk::Label, who: gtk::Label, yes: gtk::Button, no: gtk::Button, ready: Rc<Cell<bool>>, armed: Rc<Cell<bool>> }
impl Bubble {
    fn new() -> Self {
        let who = gtk::Label::builder().css_classes(["ask-who"]).xalign(0.).build(); let text = gtk::Label::builder().css_classes(["ask-text"]).xalign(0.).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).max_width_chars(52).build();
        // Not reachable by keyboard: Enter or Space meant for something else can't say yes.
        let b = |t: &str, c: &str| gtk::Button::builder().label(t).css_classes([c]).focusable(false).build(); let (yes, no) = (b("Allow", "yes"), b("Don't", "no"));
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 8); row.set_halign(gtk::Align::End); row.append(&no); row.append(&yes);
        let all = gtk::Box::new(gtk::Orientation::Vertical, 8); all.append(&who); all.append(&text); all.append(&row);
        // Not by making the buttons insensitive: GTK then loses the first click of a pointer that was already resting there. A click counts if its press came when the buttons were ready.
        let (ready, armed) = (Rc::new(Cell::new(false)), Rc::new(Cell::new(false))); let (r, a) = (ready.clone(), armed.clone());
        let press = gtk::GestureClick::new(); press.set_propagation_phase(gtk::PropagationPhase::Capture); press.connect_pressed(move |_, _, _, _| a.set(r.get())); all.add_controller(press);
        Bubble { all, text, who, yes, no, ready, armed }
    }
    fn ready(&self, on: bool) { self.ready.set(on); if !on { self.armed.set(false); } for b in [&self.yes, &self.no] { if on { b.remove_css_class("early") } else { b.add_css_class("early") } } }
}

struct Ui {
    asks: gtk::Window, bubbles: [Bubble; 2], needs: RefCell<Option<Question>>, look: Cell<Look>, base: Cell<Mood>,        // what the orb would show if nothing were asked
    orb: gtk::Window, art: Rc<RefCell<Orb>>, panel: gtk::Window, entry: gtk::Entry, answer: gtk::Label, scroll: gtk::ScrolledWindow, sees: gtk::Button, keeps: gtk::Button, quote: gtk::Label,
    picked: RefCell<Option<Picked>>, on: Cell<bool>, done_with: RefCell<String>,        // what is selected; whether it goes along; what was already asked about or switched off
    asked: RefCell<Option<Asked>>, question: RefCell<String>, text: RefCell<String>, turns: RefCell<Vec<(String, String)>>, unread: Cell<bool>,
    looking: Cell<bool>, eager: Cell<bool>,        // the selection is on its way; Enter came before it did
    closed: Cell<Instant>, away: RefCell<Vec<gtk::Window>>,
}
/// Selected text as it goes along, and how long it was before it was cut.
#[derive(Clone, PartialEq)]
struct Picked { text: String, all: usize }
impl Ui {
    fn mood(&self, m: Mood) { self.base.set(m); self.art.borrow_mut().mood = if self.needs.borrow().is_some() { Mood::NeedsYou(self.look.get()) } else { m }; self.tell(); }
    /// A question came, changed or went. It shows over the orb, or in the panel while that is open; it never opens anything itself.
    fn needed(self: &Rc<Self>, q: Option<Question>) {
        for b in &self.bubbles { b.ready(false); b.who.set_text("Claude Code is asking"); b.text.set_text(q.as_ref().map_or("", |q| &q.text)); b.all.set_visible(q.is_some()); }
        *self.needs.borrow_mut() = q.clone(); self.mood(self.base.get()); self.place();
        if let Some(q) = q { let me = self.clone(); glib::timeout_add_local_once(SETTLE, move || if me.needs.borrow().as_ref() == Some(&q) { for b in &me.bubbles { b.ready(true); } }); }
    }
    fn place(&self) { self.asks.set_default_size(-1, -1); self.asks.set_visible(self.needs.borrow().is_some() && !self.panel.is_visible()); self.panel.set_default_size(-1, -1); }
    fn decide(self: &Rc<Self>, allow: bool) {
        let Some(q) = self.needs.borrow().clone() else { return }; for b in &self.bubbles { b.ready(false); }
        let (sent, me) = (answers::answer(q.id.clone(), allow), self.clone());
        glib::timeout_add_local(Duration::from_millis(30), move || { let ok = match sent.try_recv() { Ok(ok) => ok, Err(std::sync::mpsc::TryRecvError::Empty) => return glib::ControlFlow::Continue, Err(_) => false };
            // Sent: the server says there is no question any more, and the bubble goes. Not sent: it stays, and says so.
            if !ok && me.needs.borrow().as_ref() == Some(&q) { for b in &me.bubbles { b.who.set_text("That didn't get through. Try again"); b.ready(true); } } glib::ControlFlow::Break });
    }
    fn tell(&self) { signal::say(self.art.borrow().mood, self.panel.is_visible()); }
    fn forget(&self) { self.turns.borrow_mut().clear(); self.say(""); self.seen(); }
    fn open(self: &Rc<Self>) {
        if self.panel.is_visible() { return; }
        // The conversation is still there for a few minutes; later it starts afresh. What goes along with a question is what the panel says.
        if !self.unread.replace(false) && self.asked.borrow().is_none() && self.closed.get().elapsed() > LASTS { self.forget(); }
        *self.picked.borrow_mut() = None; self.on.set(false); self.eager.set(false); self.seen(); self.look();
        if self.asked.borrow().is_none() { self.mood(Mood::Idle); }
        self.orb.set_visible(false); self.sheet(); if gtk4_layer_shell::is_supported() { self.panel.set_keyboard_mode(KeyboardMode::Exclusive); } self.panel.present(); self.entry.grab_focus_without_selecting(); self.place(); self.tell();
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
        let sel = WidgetExt::display(&self.panel).primary_clipboard(); if sel.is_local() { return self.own(); }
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
        let t = t.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()).map(|t| { let mut n = 0; Picked { all: t.chars().count(), text: t.chars().take_while(|c| { n += c.len_utf16(); n <= MOST }).collect() } });
        // A selection outlives the moment it was made: one already asked about, or switched off, isn't taken along by itself again.
        self.on.set(t.as_ref().is_some_and(|t| t.text != *self.done_with.borrow())); *self.picked.borrow_mut() = t; self.seen();
        if self.eager.replace(false) { self.send(); }
    }
    fn seen(&self) {
        let p = self.picked.borrow(); let on = self.on.get() && p.is_some();
        self.sees.set_label(&match (&*p, on) { (Some(t), true) => match t.text.chars().count() { n if n == t.all => format!("Sees: the text you selected ({n} characters)"), n => format!("Sees: the first {n} of the {} characters you selected", t.all) }, (Some(_), false) => "Sees: nothing. Click to include what you selected".into(), _ => "Sees: nothing. Select text anywhere to ask about it".into() });
        if on { self.sees.add_css_class("on") } else { self.sees.remove_css_class("on") } self.sees.set_can_target(p.is_some());
        self.quote.set_text(&p.as_ref().filter(|_| on).map(|t| format!("“{}”", t.text.chars().take(200).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))).unwrap_or_default()); self.quote.set_visible(on);
        let n = self.turns.borrow().len(); self.keeps.set_visible(n > 0); self.keeps.set_label(&if n == 1 { "and your last question  ✕".into() } else { format!("and your last {n} questions  ✕") });
        self.entry.set_placeholder_text(Some(if on { "Ask about it, or press Enter to have it explained" } else { "Ask anything" }));
    }
    fn send(self: &Rc<Self>) {
        let typed = self.entry.text().trim().to_owned(); if typed.is_empty() && self.looking.get() { self.eager.set(true); return; }
        let about = self.picked.borrow().clone().filter(|_| self.on.get()).map(|p| p.text);
        let q = if !typed.is_empty() { typed } else if about.is_some() { EXPLAIN.into() } else { return };
        self.entry.set_text(""); if let Some(t) = &about { *self.done_with.borrow_mut() = t.clone(); }
        *self.asked.borrow_mut() = Some(answers::ask(&q, about.as_deref(), &self.turns.borrow())); *self.question.borrow_mut() = q; self.text.borrow_mut().clear();
        self.say("<i>Thinking…</i>"); self.mood(Mood::Working);
        let me = self.clone();
        glib::timeout_add_local(Duration::from_millis(30), move || me.hear());
    }
    fn hear(&self) -> glib::ControlFlow {
        let mut asked = self.asked.borrow_mut(); let Some(a) = asked.as_ref() else { return glib::ControlFlow::Break };
        let mut over = false; let mut text = self.text.borrow_mut(); let mut fresh = false; let mut wrong = None;
        while let Ok(p) = a.parts.try_recv() { match p {
            Part::Text(t) => { text.push_str(&t); fresh = true; }
            Part::Status(t) => if text.is_empty() { self.say(&format!("<i>{}</i>", glib::markup_escape_text(&t))); },
            Part::Error(e) => wrong = Some(e), Part::End => over = true,
        } }
        if fresh { self.say(&answers::markup(&text)); }
        if !over { return glib::ControlFlow::Continue; }
        if text.is_empty() || wrong.is_some() { self.say(&format!("{}\n<i>{}</i>", answers::markup(&text), glib::markup_escape_text(&wrong.unwrap_or("No answer came.".into())))); }
        else { let mut t = self.turns.borrow_mut(); t.push((self.question.borrow().clone(), text.clone())); let n = t.len(); if n > 6 { t.drain(..n - 6); } }
        self.seen();
        *asked = None; drop(asked); let away = !self.panel.is_visible(); self.unread.set(away); self.mood(if away { Mood::Done } else { Mood::Idle });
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
    line.append(&sees); line.append(&keeps); line.append(&quote);
    let all = gtk::Box::new(gtk::Orientation::Vertical, 6); all.add_css_class("panel"); all.set_width_request(640); let bubbles = [Bubble::new(), Bubble::new()]; all.append(&bubbles[1].all); all.append(&scroll); all.append(&line); all.append(&entry); panel.set_child(Some(&all));
    let asks = floating(app, KeyboardMode::None); if gtk4_layer_shell::is_supported() { asks.set_margin(Edge::Bottom, BOTTOM + ORB + 12); } else { asks.set_title(Some(ASKS)); }
    let shell = gtk::Box::new(gtk::Orientation::Vertical, 0); shell.add_css_class("panel"); shell.append(&bubbles[0].all); asks.set_child(Some(&shell)); for b in &bubbles { b.all.set_visible(false); }
    let ui = Rc::new(Ui { asks, bubbles, needs: None.into(), look: Look::Ring.into(), base: Mood::Idle.into(), orb, art, panel, entry, answer, scroll, sees, keeps, quote, picked: None.into(), on: false.into(), done_with: String::new().into(), asked: None.into(), question: String::new().into(), text: String::new().into(), turns: vec![].into(), unread: false.into(), looking: false.into(), eager: false.into(), closed: Instant::now().into(), away: vec![].into() });

    let u = ui.clone(); ui.entry.connect_activate(move |_| u.send());
    let u = ui.clone(); ui.sees.connect_clicked(move |_| { if u.on.get() { *u.done_with.borrow_mut() = u.picked.borrow().clone().map(|p| p.text).unwrap_or_default(); } u.on.set(!u.on.get()); u.seen(); u.entry.grab_focus_without_selecting(); });
    let u = ui.clone(); ui.panel.connect_is_active_notify(move |p| if gtk4_layer_shell::is_supported() {
        // Exclusive to get the keyboard at once, then less than that: Hyprland gives an exclusive panel every click, also those beside it. The sheet keeps the windows below from taking the keyboard meanwhile.
        if p.is_active() { p.set_keyboard_mode(KeyboardMode::OnDemand); }
    } else if p.is_active() { u.look(); } else { u.close(); });
    let u = ui.clone(); ui.keeps.connect_clicked(move |_| { u.forget(); u.entry.grab_focus_without_selecting(); });
    let u = ui.clone(); WidgetExt::display(&ui.panel).primary_clipboard().connect_changed(move |c| if u.panel.is_visible() && c.is_local() { u.own(); });
    for b in &ui.bubbles { let u = ui.clone(); let a = b.armed.clone(); b.yes.connect_clicked(move |_| if a.replace(false) { u.decide(true) }); let u = ui.clone(); let a = b.armed.clone(); b.no.connect_clicked(move |_| if a.replace(false) { u.decide(false) }); }
    let click = gtk::GestureClick::new(); let u = ui.clone(); click.connect_pressed(move |_, _, _, _| { u.art.borrow_mut().press(); u.open(); }); ui.orb.add_controller(click);
    let over = gtk::EventControllerMotion::new(); let (a, b) = (ui.art.clone(), ui.art.clone());
    over.connect_enter(move |_, _, _| a.borrow_mut().hovered = true); over.connect_leave(move |_| b.borrow_mut().hovered = false); ui.orb.add_controller(over);
    let keys = gtk::EventControllerKey::new(); keys.set_propagation_phase(gtk::PropagationPhase::Capture); let u = ui.clone();
    keys.connect_key_pressed(move |_, k, _, held| {
        if k == gdk::Key::Escape { u.close(); return glib::Propagation::Stop; }
        // The keyboard is the question's field's, but Ctrl+C with a part of the answer selected means that part.
        if held.contains(gdk::ModifierType::CONTROL_MASK) && matches!(k, gdk::Key::c | gdk::Key::C) && u.entry.selection_bounds().is_none() { if let Some((a, b)) = u.answer.selection_bounds() {
            WidgetExt::display(&u.panel).clipboard().set_text(&u.answer.text().chars().skip(a as usize).take((b - a) as usize).collect::<String>()); return glib::Propagation::Stop; } }
        glib::Propagation::Proceed
    }); ui.panel.add_controller(keys);

    if let Err(e) = answers::start() { eprintln!("orbit: {e}"); }
    // A logout or a plain kill ends it as `quit` does: the state file and the server go too.
    for s in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] { let app = app.clone(); glib_unix::unix_signal_add_local(s, move || { app.quit(); glib::ControlFlow::Break }); }
    if std::env::var("ORBIT_CHAT").is_ok_and(|v| v == "1") {
        let (hear, u) = (answers::questions(), ui.clone()); glib::timeout_add_local(Duration::from_millis(100), move || { while let Ok(q) = hear.try_recv() { u.needed(q); } glib::ControlFlow::Continue });
    }
    ui.orb.present(); ui.tell(); ui
}

/// The three ways to say "I need you", side by side, larger than life size below them: for choosing one. A click puts them away.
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

/// `orbit` shows the orb. While it runs: `orbit toggle` opens or closes the panel (for a keyboard shortcut), `orbit looks` shows the
/// three "I need you" orbs, `orbit look 1|2|3|off` puts one on the orb itself, and `orbit quit` ends it.
pub fn run(args: Vec<String>) -> i32 {
    let app = gtk::Application::new(Some("io.github.userken_arch.Orbit"), gio::ApplicationFlags::HANDLES_COMMAND_LINE);
    let ui: Rc<RefCell<Option<Rc<Ui>>>> = Default::default();
    app.connect_command_line(move |app, line| {
        let a: Vec<String> = line.arguments().iter().skip(1).map(|a| a.to_string_lossy().into_owned()).collect(); let what: Vec<&str> = a.iter().map(String::as_str).collect();
        if what == ["quit"] { app.quit(); return glib::ExitCode::SUCCESS; }
        if !gtk4_layer_shell::is_supported() && !gnome() { eprintln!("orbit: this desktop has no layer-shell and isn't GNOME; not done yet"); return glib::ExitCode::FAILURE; }
        if !matches!(what[..], [] | ["toggle"] | ["looks"] | ["look", "1" | "2" | "3" | "working" | "off"]) { eprintln!("orbit: there is toggle, looks, look 1|2|3|working|off and quit"); return glib::ExitCode::FAILURE; }
        let first = ui.borrow().is_none(); let u = ui.borrow_mut().get_or_insert_with(|| build(app)).clone();
        match what[..] {
            ["toggle"] => u.toggle(), [] => if !first { u.close() }, ["looks"] => looks(app),
            ["look", l] => u.mood(match l { "1" => { u.look.set(Look::Ember); Mood::NeedsYou(Look::Ember) } "3" => { u.look.set(Look::Lantern); Mood::NeedsYou(Look::Lantern) } "2" => { u.look.set(Look::Ring); Mood::NeedsYou(Look::Ring) } "working" => Mood::Working, _ => Mood::Idle }),
            _ => {}
        }
        glib::ExitCode::SUCCESS
    });
    app.connect_shutdown(move |_| { signal::gone(); answers::stop(); });
    i32::from(app.run_with_args(&args).get())
}
