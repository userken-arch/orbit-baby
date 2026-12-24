mod frame;
mod orb;
mod surface;
fn main() { std::process::exit(surface::run(std::env::args().collect())); }
