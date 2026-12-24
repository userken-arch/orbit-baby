//! The orb, drawn pixel by pixel (after orb.py): four soft lights drifting inside a dark sphere. No graphics library, so
//! it is the same picture on every desktop.
use crate::frame::Frame;

type Rgb = [f32; 3];
const LIGHTS: [Rgb; 4] = [[139., 123., 255.], [70., 217., 200.], [255., 134., 200.], [120., 160., 255.]];
const DRIFT: [(f32, f32, f32); 4] = [(1.0, 1.3, 0.0), (1.4, 0.9, 2.1), (0.8, 1.7, 4.2), (1.9, 1.1, 1.3)];

#[derive(Clone, Copy, PartialEq, Debug)]
#[cfg_attr(windows, allow(dead_code))]
pub enum Mood { Idle, Working, Done, NeedsYou(Look) }
/// Three ways to say "I need you". Ken chose Lantern (24 December 2026).
#[derive(Clone, Copy, PartialEq, Debug)]
#[cfg_attr(windows, allow(dead_code))]
pub enum Look { Ember, Ring, Lantern }
const AMBER: Rgb = [255., 176., 46.];

pub struct Orb { t: f32, energy: f32, swell: f32, pub hovered: bool, pub mood: Mood, warm: f32, work: f32, beat: f32 }
impl Orb {
    pub fn new() -> Orb { Orb { t: 0., energy: 0.2, swell: 1., hovered: false, mood: Mood::Idle, warm: 0., work: 0., beat: 0. } }
    pub fn step(&mut self, dt: f32) {
        let dt = dt.min(0.1); let near = |rate: f32| 1. - (-dt * rate).exp();
        let asks = matches!(self.mood, Mood::NeedsYou(_)); let busy = self.mood == Mood::Working;
        self.energy += (if busy { 0.7 } else if self.hovered { 0.35 } else { 0.2 } - self.energy) * near(3.);
        self.warm += (asks as u8 as f32 - self.warm) * near(6.); self.work += (busy as u8 as f32 - self.work) * near(4.); self.beat += dt;
        self.swell += (if self.hovered { 1.05 } else { 1. } - self.swell) * near(10.);
        self.t += dt * (0.35 + self.energy * 1.6);
    }
    /// Nothing is happening: it only drifts, which half as many pictures show as well.
    #[cfg_attr(windows, allow(dead_code))]
    pub fn calm(&self) -> bool { matches!(self.mood, Mood::Idle | Mood::Done) && !self.hovered && (self.swell - 1.).abs() < 0.01 && self.work < 0.01 && self.warm < 0.01 }
    pub fn press(&mut self) { self.swell = 0.92; }

    pub fn draw(&self, size: usize) -> Frame {
        let (mut f, c, t) = (Frame::new(size, size), size as f32 / 2., self.t);
        let look = if let Mood::NeedsYou(l) = self.mood { Some(l) } else { None };
        let slow = 0.5 - 0.5 * (self.beat * std::f32::consts::TAU / 1.6).cos();                 // 0..1 and back, every 1.6 s
        let small = if look == Some(Look::Ring) { 0.76 } else if look == Some(Look::Ember) { 0.90 + 0.06 * slow } else { 0.9 };
        let warm = if look == Some(Look::Ring) { 0. } else { self.warm };
        let r = c * small * self.swell * (1. + (t * 1.3).sin() * 0.018 * (1. + self.energy));
        let amp = r * (0.32 + self.energy * 0.22);
        let lights: Vec<_> = DRIFT.iter().enumerate().map(|(i, (fx, fy, p))| (c + (t * fx + p).sin() * amp, c + (t * fy + p * 1.3).cos() * amp,
            r * (0.75 + 0.12 * (t * 0.7 + i as f32).sin()), 1. - i as f32 * 0.06, LIGHTS[i])).collect();
        for y in 0..size { for x in 0..size {
            let (px, py) = (x as f32 + 0.5, y as f32 + 0.5); let d = (px - c).hypot(py - c);
            let glow = 0.28 * (1. - (d - r * 0.8) / (c - r * 0.8)).clamp(0., 1.);          // a bloom around it
            let glow = if warm > 0. { glow * (1. + warm * slow) } else { glow };
            let inside = (r - d + 0.5).clamp(0., 1.);                                       // a soft edge, one pixel wide
            let deep = (d / r).min(1.);
            let ember = if look == Some(Look::Ember) { warm } else { 0. };
            let mut col = [mix(mix(58., 18., deep), mix(200., 120., deep), ember), mix(mix(47., 15., deep), mix(84., 36., deep), ember), mix(mix(143., 51., deep), mix(10., 6., deep), ember)];
            for (lx, ly, lr, top, rgb) in &lights {
                let q = (px - lx).hypot(py - ly) / lr;
                let a = if q < 0.5 { mix(*top, 0.38, q * 2.) } else { mix(0.38, 0., ((q - 0.5) * 2.).min(1.)) };
                let rgb = [mix(rgb[0], AMBER[0], warm), mix(rgb[1], AMBER[1] * (0.6 + 0.4 * top), warm), mix(rgb[2], AMBER[2], warm)];
                let a = if look == Some(Look::Lantern) { a * (1. - 0.85 * warm) } else { a };
                for k in 0..3 { let s = rgb[k] * a / 255.; col[k] = 255. * (1. - (1. - col[k] / 255.) * (1. - s)); }     // light adds up ("screen")
            }
            let rim = 0.32 * ((d / r - 0.55) / 0.45).clamp(0., 1.);
            let shine = 0.5 * (1. - (px - (c - r * 0.38)).hypot(py - (c - r * 0.45)) / (r * 0.55)).clamp(0., 1.);
            let edge = 0.45 * ((d / r - 0.75) / 0.25).clamp(0., 1.);
            for k in 0..3 { col[k] = mix(col[k], [8., 9., 22.][k], rim); col[k] = mix(col[k], 255., shine); col[k] = mix(col[k], mix(LIGHTS[1][k], AMBER[k], warm), edge * 0.6); }
            if look == Some(Look::Lantern) {                                             // a dark orb with one warm light in it
                let l = (1. - d / (r * (0.62 + 0.18 * slow))).max(0.).powf(1.3) * self.warm;
                for k in 0..3 { col[k] = mix(mix(col[k], [20., 14., 30.][k], 0.5 * self.warm), if l > 0.75 { mix(AMBER[k], 255., (l - 0.75) * 3.) } else { AMBER[k] }, (l * 1.5).min(1.)); }
            }
            if self.work > 0.01 {                                                         // working: a small moon goes round
                let (mx, my) = (c + (t * 2.4).cos() * r * 0.72, c + (t * 2.4).sin() * r * 0.72);
                let m = (r * 0.09 + 0.5 - (px - mx).hypot(py - my)).clamp(0., 1.) * self.work; for k in 0..3 { col[k] = mix(col[k], 255., m); }
            }
            let edge_of = LIGHTS[0]; let halo = [mix(edge_of[0], AMBER[0], warm), mix(edge_of[1], AMBER[1], warm), mix(edge_of[2], AMBER[2], warm)];
            let a = inside + glow * (1. - inside); let i = (y * size + x) * 4;
            for k in 0..3 { f.rgba[i + k] = (col[k] * inside + halo[k] * glow * (1. - inside)).clamp(0., a * 255.) as u8; }
            f.rgba[i + 3] = (a * 255.) as u8;
            if look == Some(Look::Ring) {                                                 // the usual orb inside an amber ring that beats
                let ring = ((c * (0.055 + 0.03 * slow)) - (d - c * 0.91).abs() + 0.5).clamp(0., 1.) * self.warm * (0.6 + 0.4 * slow);
                for k in 0..3 { let under = f.rgba[i + k] as f32; f.rgba[i + k] = (AMBER[k] * ring + under * (1. - ring)) as u8; }
                let under = f.rgba[i + 3] as f32; f.rgba[i + 3] = (255. * ring + under * (1. - ring)).ceil().min(255.) as u8;
            }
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
        for mood in [Mood::Working, Mood::Done, Mood::NeedsYou(Look::Ember), Mood::NeedsYou(Look::Ring), Mood::NeedsYou(Look::Lantern)] {
            let mut o = Orb::new(); o.mood = mood; for _ in 0..90 { o.step(0.033); }
            for p in o.draw(64).rgba.chunks(4) { assert!(p[..3].iter().all(|c| *c <= p[3]), "{mood:?}: no colour above its alpha"); }
        }
        for p in f.rgba.chunks(4) { assert!(p[..3].iter().all(|c| *c <= p[3]), "premultiplied: no colour above its alpha"); }
        let runs = f.solid(); assert!(runs.len() > 50 && runs.iter().all(|r| r.2 < 64));
    }
}
