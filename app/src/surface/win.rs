//! Windows: the orb is a layered window that never becomes the active one; the panel is an ordinary small window that does.
//! Windows doesn't give the keyboard back by itself as layer-shell does, so the panel remembers who had it.
use crate::orb::Orb;
use std::{cell::{Cell, RefCell}, ptr::null_mut, time::Instant};
use windows::{core::*, Win32::{Foundation::*, Graphics::{Dwm::*, Gdi::*}, System::LibraryLoader::GetModuleHandleW,
    UI::{Controls::EM_SETCUEBANNER, HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*}}};

const ORB: PCWSTR = w!("OrbitBabyOrb");
const PANEL: PCWSTR = w!("OrbitBabyPanel");
const TOGGLE: u32 = WM_APP + 1;
const QUIT: u32 = WM_APP + 2;
const KEY: i32 = 1;               // Ctrl+Alt+O

struct Ui { orb: HWND, panel: HWND, edit: HWND, said: HWND }
thread_local! {
    static UI: Cell<Option<&'static Ui>> = const { Cell::new(None) };
    static ART: RefCell<Orb> = RefCell::new(Orb::new());
    static LAST: Cell<Option<Instant>> = const { Cell::new(None) };
    static HAD_KEYS: Cell<HWND> = const { Cell::new(HWND(null_mut())) };
    static EDIT: Cell<WNDPROC> = const { Cell::new(None) };
}
fn scale(n: i32, dpi: i32) -> i32 { n * dpi / 96 }

/// The screen the person works on: its area without the taskbar, and its scaling.
unsafe fn place() -> (RECT, i32) {
    let m = MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY);
    let mut i = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() }; let _ = GetMonitorInfoW(m, &mut i);
    let (mut x, mut y) = (96, 96); let _ = GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut x, &mut y); (i.rcWork, x as i32)
}

/// A frame and its place in one call, so a picture that moves never shows at the old spot. Clear pixels let clicks through.
unsafe fn put(h: HWND, f: &crate::frame::Frame, x: i32, y: i32) {
    let (w, t) = (f.w as i32, f.h as i32); let screen = GetDC(None); let dc = CreateCompatibleDC(Some(screen));
    let info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -t, biPlanes: 1, biBitCount: 32, ..Default::default() }, ..Default::default() };
    let mut bits = null_mut();
    if let Ok(b) = CreateDIBSection(Some(screen), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
        let out = std::slice::from_raw_parts_mut(bits as *mut u8, f.rgba.len());
        for (o, p) in out.chunks_exact_mut(4).zip(f.rgba.chunks_exact(4)) { o.copy_from_slice(&[p[2], p[1], p[0], p[3]]); }
        let old = SelectObject(dc, b.into()); let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8, ..Default::default() };
        let _ = UpdateLayeredWindow(h, None, Some(&POINT { x, y }), Some(&SIZE { cx: w, cy: t }), Some(dc), Some(&POINT::default()), COLORREF(0), Some(&blend), ULW_ALPHA);
        SelectObject(dc, old); let _ = DeleteObject(b.into());
    }
    let _ = DeleteDC(dc); ReleaseDC(None, screen);
}
unsafe fn draw(ui: &Ui) {
    let dt = LAST.replace(Some(Instant::now())).map_or(0., |t| t.elapsed().as_secs_f32());
    let (r, dpi) = place(); let size = scale(64, dpi);
    let f = ART.with_borrow_mut(|o| { o.step(dt); o.draw(size as usize) });
    put(ui.orb, &f, (r.left + r.right - size) / 2, r.bottom - scale(18, dpi) - size);
}

unsafe fn open(ui: &Ui) {
    let front = GetForegroundWindow(); if front != ui.panel { HAD_KEYS.set(front); }
    let (r, dpi) = place(); let (w, h) = (scale(640, dpi), scale(96, dpi));
    let _ = ShowWindow(ui.orb, SW_HIDE); let _ = KillTimer(Some(ui.orb), 1);
    let _ = SetWindowPos(ui.panel, Some(HWND_TOPMOST), (r.left + r.right - w) / 2, r.bottom - scale(18, dpi) - h, w, h, SWP_SHOWWINDOW);
    let font = CreateFontW(-scale(16, dpi), 0, 0, 0, 400, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, 0, w!("Segoe UI"));
    for (c, y) in [(ui.said, 14), (ui.edit, 50)] {
        let old = SendMessageW(c, WM_SETFONT, Some(WPARAM(font.0 as usize)), Some(LPARAM(1))); let _ = old;
        let _ = SetWindowPos(c, None, scale(22, dpi), scale(y, dpi), w - scale(44, dpi), scale(28, dpi), SWP_NOZORDER);
    }
    let _ = SetForegroundWindow(ui.panel); let _ = SetFocus(Some(ui.edit));
}
/// `back`: give the keyboard to the window that had it. Not when the person clicked another one: that is where they want to be.
unsafe fn close(ui: &Ui, back: bool) {
    if !IsWindowVisible(ui.panel).as_bool() { return; }
    let had = HAD_KEYS.get(); if back && IsWindow(Some(had)).as_bool() { let _ = SetForegroundWindow(had); }      // first, while we are still in front and may say who is next
    let _ = ShowWindow(ui.panel, SW_HIDE); LAST.set(None);
    draw(ui); let _ = ShowWindow(ui.orb, SW_SHOWNOACTIVATE); SetTimer(Some(ui.orb), 1, 33, None);
}

unsafe extern "system" fn orb_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let Some(ui) = UI.get() else { return DefWindowProcW(h, m, w, l) };
    match m {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_LBUTTONUP => { ART.with_borrow_mut(Orb::press); open(ui) }
        WM_MOUSEMOVE => { ART.with_borrow_mut(|o| o.hovered = true); let _ = TrackMouseEvent(&mut TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: h, dwHoverTime: 0 }); }
        0x02A3 /* WM_MOUSELEAVE */ => ART.with_borrow_mut(|o| o.hovered = false),
        WM_TIMER => draw(ui),
        WM_HOTKEY | TOGGLE => if IsWindowVisible(ui.panel).as_bool() { close(ui, true) } else { open(ui) },
        QUIT => PostQuitMessage(0),
        WM_CLOSE => {}
        _ => return DefWindowProcW(h, m, w, l),
    }
    LRESULT(0)
}
unsafe extern "system" fn panel_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let Some(ui) = UI.get() else { return DefWindowProcW(h, m, w, l) };
    match m {
        WM_ACTIVATE if w.0 & 0xffff == 0 => { close(ui, false); LRESULT(0) }        // clicked elsewhere
        WM_CLOSE => { close(ui, true); LRESULT(0) }
        WM_SETFOCUS => { let _ = SetFocus(Some(ui.edit)); LRESULT(0) }
        WM_CTLCOLOREDIT | WM_CTLCOLORSTATIC => { let dc = HDC(w.0 as *mut _); SetTextColor(dc, COLORREF(if l.0 == ui.edit.0 as isize { 0xffeaee } else { 0xc09c9a })); SetBkColor(dc, COLORREF(DARK)); LRESULT(brush().0 as isize) }
        _ => DefWindowProcW(h, m, w, l),
    }
}
const DARK: u32 = 0x20100e;       // 0e1020, as Windows writes it
fn brush() -> HBRUSH { thread_local! { static B: HBRUSH = unsafe { CreateSolidBrush(COLORREF(DARK)) }; } B.with(|b| *b) }
/// Enter and Esc, before the text field gets them.
unsafe extern "system" fn edit_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if let (Some(ui), WM_KEYDOWN | WM_CHAR, 13 | 27) = (UI.get(), m, w.0) {
        if m == WM_KEYDOWN && w.0 == 27 { close(ui, true); }
        if m == WM_KEYDOWN && w.0 == 13 {
            let mut t = [0u16; 500]; let n = GetWindowTextW(h, &mut t) as usize;
            if n > 0 { let _ = SetWindowTextW(ui.said, &HSTRING::from(format!("You typed: {}", String::from_utf16_lossy(&t[..n])))); let _ = SetWindowTextW(h, w!("")); }
        }
        return LRESULT(0);
    }
    CallWindowProcW(EDIT.get(), h, m, w, l)
}

/// `orbit` shows the orb. While it runs, `orbit toggle` or Ctrl+Alt+O opens or closes the panel, and `orbit quit` ends it.
pub fn run(args: Vec<String>) -> i32 { unsafe {
    let what = args.get(1).map(String::as_str).unwrap_or("");
    if let Ok(h) = FindWindowW(ORB, None) {
        let m = match what { "quit" => QUIT, "toggle" => TOGGLE, _ => return 0 };
        let mut pid = 0; GetWindowThreadProcessId(h, Some(&mut pid)); let _ = AllowSetForegroundWindow(pid);
        return PostMessageW(Some(h), m, WPARAM(0), LPARAM(0)).is_err() as i32;
    }
    if what == "quit" { return 0; }
    match start() { Ok(()) => 0, Err(e) => { let _ = MessageBoxW(None, &HSTRING::from(format!("Orbit can't start: {e}")), w!("Orbit"), MB_OK); 1 } }
} }
unsafe fn start() -> Result<()> {
    let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    let inst: HINSTANCE = GetModuleHandleW(None)?.into(); let arrow = LoadCursorW(None, IDC_ARROW)?;
    for (class, f, back) in [(ORB, orb_proc as unsafe extern "system" fn(_, _, _, _) -> _, HBRUSH::default()), (PANEL, panel_proc, brush())] {
        if RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(f), hInstance: inst, lpszClassName: class, hCursor: arrow, hbrBackground: back, ..Default::default() }) == 0 { return Err(Error::from_thread()); }
    }
    let orb = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED, ORB, w!("Orbit"), WS_POPUP, 0, 0, 1, 1, None, None, Some(inst), None)?;
    let panel = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, PANEL, w!("Orbit"), WS_POPUP, 0, 0, 1, 1, None, None, Some(inst), None)?;
    let _ = DwmSetWindowAttribute(panel, DWMWA_WINDOW_CORNER_PREFERENCE, (&DWMWCP_ROUND as *const DWM_WINDOW_CORNER_PREFERENCE).cast(), 4);      // Windows 11; square before
    let child = |class, id: isize| CreateWindowExW(WINDOW_EX_STYLE(0), class, w!(""), WS_CHILD | WS_VISIBLE | WINDOW_STYLE(ES_AUTOHSCROLL as u32), 0, 0, 1, 1, Some(panel), Some(HMENU(id as *mut _)), Some(inst), None);
    let (said, edit) = (child(w!("STATIC"), 1)?, child(w!("EDIT"), 2)?);
    SendMessageW(edit, EM_SETCUEBANNER, Some(WPARAM(1)), Some(LPARAM(w!("Type something (a prototype: it only repeats it)").0 as isize)));
    EDIT.set(std::mem::transmute::<isize, WNDPROC>(SetWindowLongPtrW(edit, GWLP_WNDPROC, edit_proc as *const () as isize)));
    let ui: &'static Ui = Box::leak(Box::new(Ui { orb, panel, edit, said })); UI.set(Some(ui));
    let _ = RegisterHotKey(Some(orb), KEY, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, u32::from(b'O'));       // taken by another program: the click still works
    draw(ui); let _ = ShowWindow(orb, SW_SHOWNOACTIVATE); SetTimer(Some(orb), 1, 33, None);
    let mut m = MSG::default();
    while GetMessageW(&mut m, None, 0, 0).0 > 0 { let _ = TranslateMessage(&m); DispatchMessageW(&m); }
    Ok(())
}
