//! The orb, drawn pixel by pixel (after orb.py): four soft lights drifting inside a dark sphere. No graphics library, so
//! it is the same picture on every desktop.
use crate::frame::Frame;

type Rgb = [f32; 3];
const LIGHTS: [Rgb; 4] = [[139., 123., 255.], [70., 217., 200.], [255., 134., 200.], [120., 160., 255.]];
const DRIFT: [(f32, f32, f32); 4] = [(1.0, 1.3, 0.0), (1.4, 0.9, 2.1), (0.8, 1.7, 4.2), (1.9, 1.1, 1.3)];

pub struct Orb { t: f32, energy: f32, swell: f32, pub hovered: bool }
impl Orb {
    pub fn new() -> Orb { Orb { t: 0., energy: 0.2, swell: 1., hovered: false } }
    pub fn step(&mut self, dt: f32) {
        let dt = dt.min(0.05); let near = |rate: f32| 1. - (-dt * rate).exp();
        self.energy += (if self.hovered { 0.35 } else { 0.2 } - self.energy) * near(3.);
        self.swell += (if self.hovered { 1.05 } else { 1. } - self.swell) * near(10.);
        self.t += dt * (0.35 + self.energy * 1.6);
    }
    pub fn press(&mut self) { self.swell = 0.92; }

    pub fn draw(&self, size: usize) -> Frame {
        let (mut f, c, t) = (Frame::new(size, size), size as f32 / 2., self.t);
        let r = c * 0.9 * self.swell * (1. + (t * 1.3).sin() * 0.018 * (1. + self.energy));
        let amp = r * (0.32 + self.energy * 0.22);
        let lights: Vec<_> = DRIFT.iter().enumerate().map(|(i, (fx, fy, p))| (c + (t * fx + p).sin() * amp, c + (t * fy + p * 1.3).cos() * amp,
            r * (0.75 + 0.12 * (t * 0.7 + i as f32).sin()), 1. - i as f32 * 0.06, LIGHTS[i])).collect();
        for y in 0..size { for x in 0..size {
            let (px, py) = (x as f32 + 0.5, y as f32 + 0.5); let d = (px - c).hypot(py - c);
            let glow = 0.28 * (1. - (d - r * 0.8) / (c - r * 0.8)).clamp(0., 1.);          // a bloom around it
            let inside = (r - d + 0.5).clamp(0., 1.);                                       // a soft edge, one pixel wide
            let deep = (d / r).min(1.);
            let mut col = [mix(58., 18., deep), mix(47., 15., deep), mix(143., 51., deep)];
            for (lx, ly, lr, top, rgb) in &lights {
                let q = (px - lx).hypot(py - ly) / lr;
                let a = if q < 0.5 { mix(*top, 0.38, q * 2.) } else { mix(0.38, 0., ((q - 0.5) * 2.).min(1.)) };
                for k in 0..3 { let s = rgb[k] * a / 255.; col[k] = 255. * (1. - (1. - col[k] / 255.) * (1. - s)); }     // light adds up ("screen")
            }
            let rim = 0.32 * ((d / r - 0.55) / 0.45).clamp(0., 1.);
            let shine = 0.5 * (1. - (px - (c - r * 0.38)).hypot(py - (c - r * 0.45)) / (r * 0.55)).clamp(0., 1.);
            let edge = 0.45 * ((d / r - 0.75) / 0.25).clamp(0., 1.);
            for k in 0..3 { col[k] = mix(col[k], [8., 9., 22.][k], rim); col[k] = mix(col[k], 255., shine); col[k] = mix(col[k], LIGHTS[1][k], edge * 0.6); }
            let a = inside + glow * (1. - inside); let i = (y * size + x) * 4;
            for k in 0..3 { f.rgba[i + k] = (col[k] * inside + LIGHTS[0][k] * glow * (1. - inside)).clamp(0., a * 255.) as u8; }
            f.rgba[i + 3] = (a * 255.) as u8;
        } }
        f
    }
}
fn mix(a: f32, b: f32, k: f32) -> f32 { a + (b - a) * k }

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn round_solid_in_the_middle_and_clear_in_the_corners() {
        let f = Orb::new().draw(64); let a = |x: usize, y: usize| f.rgba[(y * 64 + x) * 4 + 3];
        assert_eq!((a(32, 32), a(0, 0), a(63, 63)), (255, 0, 0));
        for p in f.rgba.chunks(4) { assert!(p[..3].iter().all(|c| *c <= p[3]), "premultiplied: no colour above its alpha"); }
        let runs = f.solid(); assert!(runs.len() > 50 && runs.iter().all(|r| r.2 < 64));
    }
}
