//! The text selected in any app, read the moment the panel opens. Hyprland hands a selection only to the window under the pointer, so
//! a panel opened by a shortcut would miss it; the data-control protocols (Hyprland, KDE, Sway) let us ask instead. Asked once
//! per opening, never watched.
use std::{collections::HashMap, io::Read, os::fd::{AsFd, FromRawFd, OwnedFd}, sync::mpsc::{channel, Receiver}, thread, time::{Duration, Instant}};
use wayland_client::{backend::ObjectId, event_created_child, protocol::{wl_registry, wl_seat::WlSeat}, Connection, Dispatch, Proxy, QueueHandle};
use wayland_protocols::ext::data_control::v1::client as ext;
use wayland_protocols_wlr::data_control::v1::client as wlr;

const MOST: usize = 4 << 20;
/// `Err`: this desktop has no such protocol (GNOME), or it didn't answer. `Ok(None)`: nothing is selected.
pub fn primary() -> Receiver<Result<Option<String>, ()>> {
    let (say, hear) = channel(); thread::spawn(move || { let _ = say.send(read().ok_or(())); }); hear
}

#[derive(Default)]
struct Found { seat: Option<WlSeat>, new: Option<ext::ext_data_control_manager_v1::ExtDataControlManagerV1>, old: Option<wlr::zwlr_data_control_manager_v1::ZwlrDataControlManagerV1>, kinds: HashMap<ObjectId, Vec<String>>, picked: Option<Offer> }
enum Offer { New(ext::ext_data_control_offer_v1::ExtDataControlOfferV1), Old(wlr::zwlr_data_control_offer_v1::ZwlrDataControlOfferV1) }

fn read() -> Option<Option<String>> {
    let c = Connection::connect_to_env().ok()?; let mut q = c.new_event_queue(); let h = q.handle(); let mut f = Found::default();
    c.display().get_registry(&h, ()); q.roundtrip(&mut f).ok()?; let seat = f.seat.clone()?;
    if let Some(m) = &f.new { m.get_data_device(&seat, &h, ()); } else if let Some(m) = &f.old { m.get_data_device(&seat, &h, ()); } else { return None }
    q.roundtrip(&mut f).ok()?;
    let Some(offer) = f.picked.take() else { return Some(None) };
    let id = match &offer { Offer::New(o) => o.id(), Offer::Old(o) => o.id() }; let kinds = f.kinds.remove(&id).unwrap_or_default();
    let Some(kind) = ["text/plain;charset=utf-8", "UTF8_STRING", "text/plain", "STRING"].iter().find(|k| kinds.iter().any(|x| x == *k)) else { return Some(None) };
    let mut ends = [0; 2]; if unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } != 0 { return None }
    let (from, to) = unsafe { (OwnedFd::from_raw_fd(ends[0]), OwnedFd::from_raw_fd(ends[1])) };
    match &offer { Offer::New(o) => o.receive(kind.to_string(), to.as_fd()), Offer::Old(o) => o.receive(kind.to_string(), to.as_fd()) }
    c.flush().ok()?; drop(to);
    // The other app writes at its own pace, and one that hangs must not hang us.
    let (mut from, mut all, mut part, end) = (std::fs::File::from(from), vec![], [0u8; 65536], Instant::now() + Duration::from_millis(1500));
    loop {
        let left = end.saturating_duration_since(Instant::now()).as_millis() as i32; let mut p = libc::pollfd { fd: std::os::fd::AsRawFd::as_raw_fd(&from), events: libc::POLLIN, revents: 0 };
        if left == 0 || unsafe { libc::poll(&mut p, 1, left) } <= 0 { break }
        match from.read(&mut part) { Ok(0) | Err(_) => break, Ok(n) => all.extend_from_slice(&part[..n]) } if all.len() >= MOST { break }
    }
    Some(Some(String::from_utf8_lossy(&all).into_owned()))
}

impl Dispatch<wl_registry::WlRegistry, ()> for Found {
    fn event(f: &mut Self, r: &wl_registry::WlRegistry, e: wl_registry::Event, _: &(), _: &Connection, h: &QueueHandle<Self>) {
        let wl_registry::Event::Global { name, interface, version } = e else { return };
        match interface.as_str() {
            "wl_seat" if f.seat.is_none() => f.seat = Some(r.bind(name, 1, h, ())), "ext_data_control_manager_v1" => f.new = Some(r.bind(name, 1, h, ())),
            "zwlr_data_control_manager_v1" if version >= 2 => f.old = Some(r.bind(name, 2, h, ())), _ => {}       // 2: the first that knows the selection, not only the clipboard
        }
    }
}
macro_rules! quiet { ($($t:ty),*) => { $(impl Dispatch<$t, ()> for Found { fn event(_: &mut Self, _: &$t, _: <$t as Proxy>::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {} })* } }
quiet!(WlSeat, ext::ext_data_control_manager_v1::ExtDataControlManagerV1, wlr::zwlr_data_control_manager_v1::ZwlrDataControlManagerV1);
macro_rules! control { ($kind:ident, $dev:ty, $de:path, $offer:ty, $oe:path) => {
    impl Dispatch<$dev, ()> for Found {
        fn event(f: &mut Self, _: &$dev, e: <$dev as Proxy>::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) { use $de as E; if let E::PrimarySelection { id } = e { f.picked = id.map(Offer::$kind); } }
        event_created_child!(Found, $dev, [0 => ($offer, ())]);
    }
    impl Dispatch<$offer, ()> for Found { fn event(f: &mut Self, o: &$offer, e: <$offer as Proxy>::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) { use $oe as E; if let E::Offer { mime_type } = e { f.kinds.entry(o.id()).or_default().push(mime_type); } } }
} }
control!(New, ext::ext_data_control_device_v1::ExtDataControlDeviceV1, ext::ext_data_control_device_v1::Event, ext::ext_data_control_offer_v1::ExtDataControlOfferV1, ext::ext_data_control_offer_v1::Event);
control!(Old, wlr::zwlr_data_control_device_v1::ZwlrDataControlDeviceV1, wlr::zwlr_data_control_device_v1::Event, wlr::zwlr_data_control_offer_v1::ZwlrDataControlOfferV1, wlr::zwlr_data_control_offer_v1::Event);
