#![cfg_attr(windows, windows_subsystem = "windows")]      // a console window of our own would take the keyboard
mod frame;
mod orb;
mod surface;
fn main() { std::process::exit(surface::run(std::env::args().collect())); }
