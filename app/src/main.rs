#![cfg_attr(windows, windows_subsystem = "windows")]      // a console window of our own would take the keyboard
#[cfg(target_os = "linux")] mod answers;
mod frame;
mod orb;
#[cfg(target_os = "linux")] mod signal;
mod surface;
fn main() {
    #[cfg(target_os = "linux")]
    if std::env::args().nth(1).as_deref() == Some("telegram") {
        if let Err(e) = orbit_core::telegram::setup(&std::env::args().nth(2).unwrap_or_default()) {
            eprintln!("{e}");
            std::process::exit(1);
        }
        return;
    }
    #[cfg(target_os = "linux")]
    if matches!(std::env::args().nth(1).as_deref(), Some("--orbit-server" | "--orbit-bridge")) {
        return orbit_core::server::run();
    }
    std::process::exit(surface::run(std::env::args().collect()));
}
