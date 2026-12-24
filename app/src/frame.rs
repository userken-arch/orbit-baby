//! A picture to float on the screen: RGBA, premultiplied, 8 bits. All a character has to produce, whatever draws it.
pub struct Frame { pub w: usize, pub h: usize, pub rgba: Vec<u8> }

impl Frame {
    pub fn new(w: usize, h: usize) -> Frame { Frame { w, h, rgba: vec![0; w * h * 4] } }
    /// Where a click counts: per row, the runs (x, y, length) at least half solid. Everywhere else goes to the window below.
    #[cfg_attr(windows, allow(dead_code))]      // Windows lets clicks through clear pixels by itself
    pub fn solid(&self) -> Vec<(usize, usize, usize)> {
        let mut runs = vec![];
        for y in 0..self.h {
            let mut from = None;
            for x in 0..=self.w {
                let on = x < self.w && self.rgba[(y * self.w + x) * 4 + 3] >= 128;
                match (on, from) { (true, None) => from = Some(x), (false, Some(f)) => { runs.push((f, y, x - f)); from = None; } _ => {} }
            }
        }
        runs
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn clicks_count_only_where_it_is_solid() {
        let mut f = Frame::new(4, 2);
        for (x, y, a) in [(1, 0, 255), (2, 0, 128), (3, 0, 90), (0, 1, 255), (3, 1, 200)] { f.rgba[(y * 4 + x) * 4 + 3] = a; }
        assert_eq!(f.solid(), [(1, 0, 2), (0, 1, 1), (3, 1, 1)]);
    }
}
