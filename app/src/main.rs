#![cfg_attr(windows, windows_subsystem = "windows")]      // a console window of our own would take the keyboard
#[cfg(target_os = "linux")] mod answers;
mod frame;
mod orb;
#[cfg(target_os = "linux")] mod signal;
mod surface;
fn main() { std::process::exit(surface::run(std::env::args().collect())); }
