//! What each desktop has to provide: a picture that floats over everything and takes clicks but never the keyboard,
//! and a panel that takes the keyboard while it is open and gives it back when it closes.
#[cfg(target_os = "linux")] mod layer;
#[cfg(target_os = "linux")] mod selection;
#[cfg(target_os = "linux")] pub use layer::run;
#[cfg(windows)] mod win;
#[cfg(windows)] pub use win::run;
#[cfg(not(any(windows, target_os = "linux")))] pub fn run(_: Vec<String>) -> i32 { eprintln!("orbit: this desktop isn't done yet"); 1 }
