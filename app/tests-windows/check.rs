//! Uses orbit.exe as a person would, on a real desktop: a window of its own has the keyboard, then it clicks the orb, types, presses
//! Esc and the shortcut, with real input events. Writes out.txt and pictures of Orbit's own rectangles beside itself.
#![cfg_attr(windows, windows_subsystem = "windows")]
#[cfg(not(windows))] fn main() {}
#[cfg(windows)] fn main() { win::main() }
#[cfg(windows)] mod win {
use std::{fmt::Write as _, fs, process::Command, thread::sleep, time::{Duration, Instant}};
use windows::{core::*, Win32::{Foundation::*, Graphics::Gdi::*, UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*}}};
fn ms(n: u64) { unsafe { let end = Instant::now() + Duration::from_millis(n); let mut m = MSG::default(); while Instant::now() < end { while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() { let _ = TranslateMessage(&m); DispatchMessageW(&m); } sleep(Duration::from_millis(5)); } } }
fn until(n: u64, f: impl Fn() -> bool) -> Option<u128> { let t = Instant::now(); while t.elapsed().as_millis() < n as u128 { if f() { return Some(t.elapsed().as_millis()); } ms(10); } None }
unsafe fn send(i: &[INPUT]) { SendInput(i, size_of::<INPUT>() as i32); ms(40); }
unsafe fn key(k: u16, up: bool) -> INPUT { INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(k), dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, ..Default::default() } } } }
unsafe fn typed(t: &str) { for c in t.encode_utf16() { for up in [false, true] { send(&[INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wScan: c, dwFlags: KEYEVENTF_UNICODE | if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, ..Default::default() } } }]); } } }
unsafe fn press(k: u16) { send(&[key(k, false), key(k, true)]); }
unsafe fn click(x: i32, y: i32) { let _ = SetCursorPos(x, y); ms(80); for f in [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP] { send(&[INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: f, ..Default::default() } } }]); } }
unsafe fn text(h: HWND) -> String { let mut t = [0u16; 500]; let n = SendMessageW(h, WM_GETTEXT, Some(WPARAM(500)), Some(LPARAM(t.as_mut_ptr() as isize))); String::from_utf16_lossy(&t[..n.0 as usize]) }
unsafe fn rect(h: HWND) -> RECT { let mut r = RECT::default(); let _ = GetWindowRect(h, &mut r); r }
unsafe fn picture(r: RECT, file: &str) {
    let (w, h) = (r.right - r.left, r.bottom - r.top); let s = GetDC(None); let dc = CreateCompatibleDC(Some(s)); let b = CreateCompatibleBitmap(s, w, h); let old = SelectObject(dc, b.into());
    let _ = BitBlt(dc, 0, 0, w, h, Some(s), r.left, r.top, SRCCOPY | CAPTUREBLT); SelectObject(dc, old);
    let mut i = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: 40, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..Default::default() }, ..Default::default() };
    let mut px = vec![0u8; (w * h * 4) as usize]; GetDIBits(dc, b, 0, h as u32, Some(px.as_mut_ptr().cast()), &mut i, DIB_RGB_COLORS);
    let mut o = b"BM".to_vec(); for v in [54 + px.len() as u32, 0, 54, 40, w as u32, (-h) as u32] { o.extend(v.to_le_bytes()); } o.extend([1, 0, 32, 0]); o.extend([0u8; 24]); o.extend(px); let _ = fs::write(file, o);
}
pub fn main() { unsafe {
    let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    let dir = std::env::current_exe().unwrap().parent().unwrap().to_path_buf(); let _ = std::env::set_current_dir(&dir); let exe = dir.join("orbit.exe");
    let mut out = String::new(); let mut check = |n: &str, ok: bool, more: String| { let _ = writeln!(out, "{} {n}{}", if ok { "PASS" } else { "FAIL" }, if more.is_empty() { more } else { format!("  [{more}]") }); let _ = fs::write("out.part", &out); };
    let mut was = POINT::default(); let _ = GetCursorPos(&mut was);
    let mine = CreateWindowExW(WINDOW_EX_STYLE(0), w!("EDIT"), w!(""), WS_OVERLAPPEDWINDOW | WS_VISIBLE, 200, 150, 500, 200, None, None, None, None).unwrap(); let _ = SetWindowTextW(mine, w!(""));
    let r = rect(mine); click(r.left + 200, r.top + 120); ms(200);
    let front = |h: HWND| GetForegroundWindow() == h; let _ = SetFocus(Some(mine));
    check("the test's own window has the keyboard", front(mine), String::new());
    let run = |a: &[&str]| Command::new(&exe).args(a).spawn(); let find = |c: PCWSTR| FindWindowW(c, None).ok().filter(|h| IsWindowVisible(*h).as_bool());
    let mut p = run(&[]).unwrap(); let up = until(5000, || find(w!("OrbitBabyOrb")).is_some());
    check("the orb shows", up.is_some(), format!("{up:?} ms"));
    if let Some(orb) = find(w!("OrbitBabyOrb")) {
        ms(700); check("the keyboard stays where it was", front(mine), String::new()); let o = rect(orb); picture(o, "orb.bmp");
        check("bottom centre, 64 at 100% scaling", (o.right - o.left) == 64 * GetDpiForWindow(orb) as i32 / 96, format!("{o:?} dpi {}", GetDpiForWindow(orb)));
        let c = POINT { x: (o.left + o.right) / 2, y: (o.top + o.bottom) / 2 };
        check("a click in the orb's corner goes to what is below", WindowFromPoint(POINT { x: o.left + 1, y: o.top + 1 }) != orb && WindowFromPoint(c) == orb, String::new());
        let panel = || find(w!("OrbitBabyPanel")); let field = |h: HWND, c: PCWSTR| FindWindowExW(Some(h), None, c, None).unwrap_or_default();
        click(c.x, c.y); let t = until(2000, || panel().is_some_and(|h| front(h))); check("a click on the orb opens the panel, with the keyboard", t.is_some() && find(w!("OrbitBabyOrb")).is_none(), format!("{t:?} ms"));
        if let Some(h) = panel() {
            typed("Hé Kivuli 🎧"); let got = text(field(h, w!("EDIT"))); check("typing lands in the panel", got == "Hé Kivuli 🎧", got); picture(rect(h), "panel.bmp");
            press(13); ms(100); let got = text(field(h, w!("STATIC"))); check("Enter repeats it", got == "You typed: Hé Kivuli 🎧", got); picture(rect(h), "panel2.bmp");
            press(27); ms(300); check("Esc closes it and gives the keyboard back", panel().is_none() && front(mine) && find(w!("OrbitBabyOrb")).is_some(), String::new());
            typed("ok"); check("…and typing lands in the first window again", text(mine) == "ok", text(mine));
        }
        let combo = || send(&[key(17, false), key(18, false), key(79, false), key(79, true), key(18, true), key(17, true)]);
        combo(); let t = until(1500, || panel().is_some_and(|h| front(h))); check("Ctrl+Alt+O opens it", t.is_some(), format!("{t:?} ms")); combo(); ms(300); check("…and closes it, keyboard back", panel().is_none() && front(mine), String::new());
        combo(); ms(300); click(r.left + 200, r.top + 120); ms(300); check("a click elsewhere closes it", panel().is_none() && front(mine), String::new());
        let _ = run(&["toggle"]).and_then(|mut c| c.wait()); ms(400); check("`orbit toggle` opens it", panel().is_some(), format!("in front: {}", panel().is_some_and(|h| front(h)))); let _ = run(&["toggle"]).and_then(|mut c| c.wait()); ms(300);
    }
    let _ = run(&["quit"]).and_then(|mut c| c.wait()); let gone = until(2000, || find(w!("OrbitBabyOrb")).is_none()); ms(200); let code = p.try_wait().ok().flatten();
    check("`orbit quit` ends it", gone.is_some() && code.is_some_and(|c| c.success()), format!("{code:?}")); if code.is_none() { let _ = p.kill(); }
    let _ = DestroyWindow(mine); let _ = SetCursorPos(was.x, was.y); let _ = writeln!(out, "END"); let _ = fs::write("out.txt", out);
} }
}
