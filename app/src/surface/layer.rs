//! Hyprland, Sway, KDE: layer-shell surfaces, through GTK4. The panel is one too, not a window: the desktop then gives the
//! keyboard back to the window that had it, and there is no window rule or hidden workspace to look after.
use crate::{frame::Frame, orb::Orb};
use gtk4::{self as gtk, cairo, gdk, gio, glib, prelude::*};
use gtk4_layer_shell::{Edge, KeyboardMode, Layer, LayerShell};
use std::{cell::RefCell, rc::Rc, time::Instant};

const ORB: i32 = 64;
const BOTTOM: i32 = 18;
const FRAME_MS: u128 = 33;
const CSS: &str = "
window.orbit, window.orbit.background { background: transparent; }
.panel { background: rgba(14, 16, 32, .95); border-radius: 32px; padding: 12px 22px; border: 1px solid rgba(255,255,255,.08); }
.panel entry { background: transparent; border: none; box-shadow: none; outline: none; color: #eeeaff; font-size: 16px; }
.panel .said { color: #9a9cc0; font-size: 13px; padding: 0 8px; }";

/// The surfaces' name in the desktop's layer list. Kivuli keeps clear of it, so it stays the same.
const NAME: &str = "orbit-baby";

fn floating(app: &gtk::Application, keys: KeyboardMode) -> gtk::Window {
    let w = gtk::Window::builder().application(app).title(NAME).decorated(false).css_classes(["orbit"]).build();
    w.init_layer_shell(); w.set_namespace(Some(NAME)); w.set_layer(Layer::Overlay); w.set_keyboard_mode(keys);
    w.set_exclusive_zone(-1); w.set_anchor(Edge::Bottom, true); w.set_margin(Edge::Bottom, BOTTOM); w
}
fn show(pic: &gtk::Picture, f: Frame) {
    let (w, h) = (f.w as i32, f.h as i32);
    pic.set_paintable(Some(&gdk::MemoryTexture::new(w, h, gdk::MemoryFormat::R8g8b8a8Premultiplied, &glib::Bytes::from_owned(f.rgba), w as usize * 4)));
}
/// Clicks land on the solid part only; `scale`: picture pixels to a screen unit.
fn clickable(w: &gtk::Window, f: &Frame, scale: i32) {
    let Some(s) = w.surface() else { return }; let r = cairo::Region::create();
    for (x, y, n) in f.solid() { let (x, y, n) = (x as i32, y as i32, n as i32); let _ = r.union_rectangle(&cairo::RectangleInt::new(x / scale, y / scale, (n / scale).max(1), 1)); }
    s.set_input_region(Some(&r));
}

struct Ui { orb: gtk::Window, panel: gtk::Window, entry: gtk::Entry }
impl Ui {
    fn open(&self) { self.orb.set_visible(false); self.panel.present(); self.entry.grab_focus(); }
    fn close(&self) { self.panel.set_visible(false); self.orb.set_visible(true); }
    fn toggle(&self) { if self.panel.is_visible() { self.close() } else { self.open() } }
}

fn build(app: &gtk::Application) -> Rc<Ui> {
    let css = gtk::CssProvider::new(); css.load_from_data(CSS);
    gtk::style_context_add_provider_for_display(&gdk::Display::default().expect("a display"), &css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);

    let orb = floating(app, KeyboardMode::None);
    let pic = gtk::Picture::builder().width_request(ORB).height_request(ORB).can_shrink(true).build(); orb.set_child(Some(&pic));
    let panel = floating(app, KeyboardMode::Exclusive);
    let entry = gtk::Entry::builder().placeholder_text("Type something (a prototype: it only repeats it)").hexpand(true).build();
    let said = gtk::Label::builder().css_classes(["said"]).xalign(0.).wrap(true).visible(false).build();
    let all = gtk::Box::new(gtk::Orientation::Vertical, 6); all.add_css_class("panel"); all.set_width_request(640); all.append(&said); all.append(&entry); panel.set_child(Some(&all));
    entry.connect_activate(move |e| { if !e.text().is_empty() { said.set_text(&format!("You typed: {}", e.text())); said.set_visible(true); e.set_text(""); } });
    let ui = Rc::new(Ui { orb, panel, entry });

    let art = Rc::new(RefCell::new(Orb::new()));
    let click = gtk::GestureClick::new(); let (u, a) = (ui.clone(), art.clone()); click.connect_pressed(move |_, _, _, _| { a.borrow_mut().press(); u.open(); }); ui.orb.add_controller(click);
    let over = gtk::EventControllerMotion::new(); let (a, b) = (art.clone(), art.clone());
    over.connect_enter(move |_, _, _| a.borrow_mut().hovered = true); over.connect_leave(move |_| b.borrow_mut().hovered = false); ui.orb.add_controller(over);
    let keys = gtk::EventControllerKey::new(); keys.set_propagation_phase(gtk::PropagationPhase::Capture); let u = ui.clone();
    keys.connect_key_pressed(move |_, k, _, _| if k == gdk::Key::Escape { u.close(); glib::Propagation::Stop } else { glib::Propagation::Proceed }); ui.panel.add_controller(keys);

    // GTK calls this only while the orb is on the screen: hidden, it costs nothing.
    let win = ui.orb.clone(); let when = RefCell::new(Instant::now());
    let last_region = RefCell::new((0i32, 0u8));       // (scale, times set): the surface may not be there at the first frames
    pic.add_tick_callback(move |pic, _| {
        let dt = when.borrow().elapsed(); if dt.as_millis() < FRAME_MS { return glib::ControlFlow::Continue; }
        *when.borrow_mut() = Instant::now(); let scale = pic.scale_factor();
        let mut o = art.borrow_mut(); o.step(dt.as_secs_f32()); let f = o.draw((ORB * scale) as usize);
        let mut n = last_region.borrow_mut(); if n.0 != scale || n.1 < 3 { clickable(&win, &f, scale); *n = (scale, if n.0 == scale { n.1 + 1 } else { 0 }); }
        show(pic, f); glib::ControlFlow::Continue
    });
    ui.orb.present(); ui
}

/// `orbit` shows the orb. While it runs, `orbit toggle` opens or closes the panel (for a keyboard shortcut) and `orbit quit` ends it.
pub fn run(args: Vec<String>) -> i32 {
    let app = gtk::Application::new(Some("io.github.userken_arch.Orbit"), gio::ApplicationFlags::HANDLES_COMMAND_LINE);
    let ui: RefCell<Option<Rc<Ui>>> = RefCell::new(None);
    app.connect_command_line(move |app, line| {
        let what = line.arguments().get(1).and_then(|a| a.to_str().map(str::to_owned)).unwrap_or_default();
        if what == "quit" { app.quit(); return glib::ExitCode::SUCCESS; }
        if !gtk4_layer_shell::is_supported() { eprintln!("orbit: this desktop has no layer-shell (GNOME and X11 don't); not done yet"); return glib::ExitCode::FAILURE; }
        let mut ui = ui.borrow_mut(); let first = ui.is_none(); let u = ui.get_or_insert_with(|| build(app));
        match what.as_str() { "toggle" => u.toggle(), "" => if !first { u.close() }, o => { eprintln!("orbit: no command {o}; there is toggle and quit"); return glib::ExitCode::FAILURE; } }
        glib::ExitCode::SUCCESS
    });
    i32::from(app.run_with_args(&args).get())
}
